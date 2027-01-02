import { useStandardLivePlays } from '../lib/useStandardLivePlays';
import { STANDARD_LIVE_PLAYS_ENABLED } from '../lib/standardLivePlaysFlag';
import { isLivePlaysCandidate } from '../lib/adapters/livePlaysEligibility';
import { projectVolleyballView } from '../lib/adapters/liveVolleyballView';
import { LivePlaysPanel } from '../components/LivePlaysPanel';
import { useCallback, useId, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ChevronLeft, RotateCcw, User } from 'lucide-react';
import {
  loadHomeScoringPlayers,
  loadOpponentScoringPlayers,
  loadOpponentStatsForGame,
  loadParentScheduleEventDetail,
  loadScorekeeperStatTrackerConfigsForApp,
  adjustGameScore,
  resolveLiveGameClockSnapshot,
  type ScheduleHomeScoringPlayer,
  type ScheduleOpponentStatsRow,
  type ScheduleStatTrackerConfigOption
} from '../lib/scheduleService';
import { STANDARD_BASEBALL_LIVE_ENABLED } from '../lib/launchFeatures';
import { countStatEvents, eligibleStandardBaseballGame, observeStandardBaseballSituation } from '../lib/adapters/legacyStatTrackingDb';
import { getLiveClockViewModel, type ParentScheduleEvent } from '../lib/scheduleLogic';
import { createDefaultStatTrackingService, type TrackerLogEntry, type TrackerScoreState } from '../lib/statTrackingService';
import {
  applyStandardTrackerTallyDelta,
  buildStandardTrackerOpponentStatsEntry,
  buildStandardTrackerTallies,
  buildStandardTrackerViewModel,
  statValue,
  type StandardTrackerCell,
  type StandardTrackerColumn,
  type StandardTrackerPlayer,
  type StandardTrackerRosterPlayerInput,
  type StandardTrackerTallies
} from '../lib/standardTrackerViewModel';
import { readStandardTrackerSession, writeStandardTrackerSession } from '../lib/standardTrackerSession';
import { AvatarImage } from '../components/AvatarImage';
import { EventDetailPageSkeleton } from '../components/PageSkeletons';
import { WORKFLOW_TIMING, startWorkflowTimer } from '../lib/workflowTiming';
import type { AuthState } from '../lib/types';
import { isFinalGame } from '../lib/liveScoreEligibility';
import { isLegacyTrackingEngine } from '../lib/trackingEngine';
import { saveApprovedMobileVoiceNote, type MobileVoiceNoteAudience } from '../lib/gameWrapupService';

type TrackerStatus = {
  tone: 'success' | 'error' | 'info';
  message: string;
};

type TrackerService = ReturnType<typeof createDefaultStatTrackingService>;
type NoteDraftPhase = 'closed' | 'editing' | 'recording' | 'reviewing';

function normalizeScoreValue(value: unknown) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}

function getSavedScore(event: ParentScheduleEvent | null): TrackerScoreState {
  return {
    homeScore: normalizeScoreValue(event?.homeScore),
    awayScore: normalizeScoreValue(event?.awayScore)
  };
}

function scoresMatch(first: TrackerScoreState, second: TrackerScoreState) {
  return normalizeScoreValue(first.homeScore) === normalizeScoreValue(second.homeScore)
    && normalizeScoreValue(first.awayScore) === normalizeScoreValue(second.awayScore);
}

function getTrackerPeriod(event: ParentScheduleEvent | null) {
  return String(event?.liveClockPeriod || (event as Record<string, unknown> | null)?.period || 'Q1');
}

function getPlayerLabel(player: { name: string; number?: string | null }) {
  return `${player.number ? `#${player.number} ` : ''}${player.name}`;
}

function TrackerPlayerAvatar({ src }: { src?: string }) {
  const photoUrl = src?.trim() || '';
  return (
    <span aria-hidden="true" className="flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-full bg-gray-100 text-gray-500">
      <AvatarImage
        key={photoUrl}
        src={photoUrl}
        alt=""
        loading="lazy"
        decoding="async"
        className="h-full w-full object-cover"
        fallback={<User aria-hidden="true" className="h-4 w-4" />}
      />
    </span>
  );
}

function getOpponentName(event: ParentScheduleEvent | null) {
  return String(event?.opponentTeamName || event?.opponent || 'Opponent').trim() || 'Opponent';
}

function getTeamScoreSide(event: ParentScheduleEvent | null): 'home' | 'away' {
  return event?.isHome === false ? 'away' : 'home';
}

function getOpponentScoreSide(event: ParentScheduleEvent | null): 'home' | 'away' {
  return event?.isHome === false ? 'home' : 'away';
}

function VoiceNoteDraftPanel({ teamId, gameId, userId }: { teamId: string; gameId: string; userId: string }) {
  const [phase, setPhase] = useState<NoteDraftPhase>('closed');
  const [text, setText] = useState('');
  const [audience, setAudience] = useState<MobileVoiceNoteAudience>('private');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  if (phase === 'closed') {
    return (
      <section className="app-card p-3" aria-labelledby="voice-note-draft-title">
        <div id="voice-note-draft-title" className="text-sm font-black text-gray-950">Voice-note draft</div>
        <p className="mt-1 text-xs font-semibold text-gray-500">Capture a typed, unsaved thought without changing the game record.</p>
        <button
          type="button"
          className="secondary-button mt-3 min-h-11 w-full justify-center px-4 text-sm"
          onClick={() => setPhase('editing')}
        >
          Open note draft
        </button>
      </section>
    );
  }

  const isReviewing = phase === 'reviewing';
  const isRecording = phase === 'recording';

  const discard = () => {
    setText('');
    setPhase('closed');
    setSaveError(null);
  };

  const save = () => {
    if (saving || !text.trim()) return;
    setSaving(true); setSaveError(null);
    try { saveApprovedMobileVoiceNote({ teamId, gameId, userId, text, audience }); setText(''); setPhase('closed'); }
    catch (error: any) { setSaveError(error?.message || 'Unable to save the note. Your draft is still here; try again.'); }
    finally { setSaving(false); }
  };

  return (
    <section className="app-card border-amber-200 p-3" aria-labelledby="voice-note-draft-title">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div id="voice-note-draft-title" className="text-sm font-black text-gray-950">Voice-note draft</div>
          <div className="mt-1 inline-flex rounded-full bg-amber-100 px-2 py-1 text-[11px] font-black uppercase tracking-[0.04em] text-amber-900">
            Unsaved note draft
          </div>
        </div>
      </div>
      <p className="mt-2 text-xs font-semibold text-gray-600">This draft exists only on this screen and will be lost when you leave.</p>
      <div className="mt-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-bold text-amber-900" role="status" aria-live="polite">
        {isRecording
          ? 'Voice draft active. Microphone capture is not connected yet; keep typing your note.'
          : isReviewing
            ? 'Voice draft stopped. Review the typed note or edit it again.'
            : 'Type a fallback note, or start the voice-draft workflow when you are ready.'}
      </div>
      <label className="mt-3 block text-xs font-black uppercase tracking-[0.04em] text-gray-600" htmlFor="standard-tracker-note-draft">
        Typed note draft
      </label>
      <textarea
        id="standard-tracker-note-draft"
        className="auth-input mt-1 min-h-28 resize-y"
        value={text}
        onChange={(event) => setText(event.target.value)}
        readOnly={isReviewing}
        placeholder="Add a coaching observation..."
      />
      {isReviewing ? <fieldset className="mt-3 rounded-xl border border-gray-200 bg-white px-3 py-2" disabled={saving}><legend className="px-1 text-xs font-black uppercase tracking-[0.04em] text-gray-600">Note audience</legend><label className="mr-4 inline-flex items-center gap-2 text-sm font-semibold text-gray-800"><input type="radio" name="voice-note-audience" checked={audience === 'private'} onChange={() => setAudience('private')} />Private · coach only</label><label className="inline-flex items-center gap-2 text-sm font-semibold text-gray-800"><input type="radio" name="voice-note-audience" checked={audience === 'shared'} onChange={() => setAudience('shared')} />Shared · team summary</label></fieldset> : null}
      {saveError ? <div className="mt-2 text-xs font-bold text-rose-700" role="alert">{saveError}</div> : null}
      <div className="mt-3 grid grid-cols-2 gap-2">
        {isRecording ? (
          <>
            <button type="button" className="primary-button min-h-11 justify-center px-3 text-sm" onClick={() => setPhase('reviewing')}>
              Stop voice draft
            </button>
            <button type="button" className="secondary-button min-h-11 justify-center px-3 text-sm" onClick={() => setPhase('editing')}>
              Cancel voice draft
            </button>
          </>
        ) : (
          <>
            {isReviewing ? (
              <><button type="button" className="secondary-button min-h-11 justify-center px-3 text-sm" onClick={() => setPhase('editing')} disabled={saving}>Edit note draft</button><button type="button" className="primary-button min-h-11 justify-center px-3 text-sm" onClick={save} disabled={saving || !text.trim()}>{saving ? 'Saving note' : 'Save note'}</button></>
            ) : null}
            <button type="button" className="primary-button min-h-11 justify-center px-3 text-sm" onClick={() => setPhase('recording')}>
              Start voice draft
            </button>
          </>
        )}
        <button type="button" className="secondary-button col-span-2 min-h-11 justify-center border-rose-200 px-3 text-sm text-rose-700" onClick={discard}>
          Discard draft
        </button>
      </div>
    </section>
  );
}

type VisitSide = 'Team' | 'Opponent';
type VisitPlay = {
  sequence: number;
  side: VisitSide;
  rowId: string;
  label: string;
  period: string;
  clock: string;
  timestamp: number;
  text: string;
} & ({ kind: 'note' } | { kind: 'stat'; eventId: string });

function visitTime(event: ParentScheduleEvent, timestamp: number) {
  const tappedAt = new Date(timestamp);
  const clock = event.liveClockMs === 0 && event.liveClockRunning !== true ? '00:00'
    : getLiveClockViewModel(event, tappedAt)?.clock;
  return {
    timestamp,
    period: getTrackerPeriod(event),
    clock: clock || `Clock unavailable · logged at ${tappedAt.toLocaleTimeString()}`
  };
}

function visitRowLabel(player: StandardTrackerPlayer, index: number, side: VisitSide) {
  return `${side} ${getPlayerLabel(player)} (row ${index + 1})`;
}

function PlayerNotes({ label, plays, busy, onLog }: {
  label: string;
  plays: VisitPlay[];
  busy: boolean;
  onLog: (text: string, previous: number | null) => number | null;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const lastLogged = useRef<number | null>(null);
  const [loggedSequence, setLoggedSequence] = useState<number | null>(null);
  const [text, setText] = useState('');
  const duplicate = plays.some((play) => play.sequence === loggedSequence);
  return (
    <div className="mt-3 flex flex-wrap items-end gap-2">
      <label htmlFor={id} className="min-w-0 flex-1 basis-40 text-xs font-semibold text-gray-700">
        Notes <span className="text-gray-500">· This visit only</span>
        <input id={id} ref={input} aria-label={`Notes for ${label}`} type="text" maxLength={240}
          className="auth-input mt-1 min-h-11" value={text} onChange={(event) => {
            lastLogged.current = null;
            setLoggedSequence(null);
            setText(event.target.value);
          }} />
      </label>
      <button type="button" aria-label={`Log note for ${label}`} className="secondary-button !min-h-11 px-4 text-sm"
        disabled={busy || !text.trim() || duplicate} onClick={() => {
          const sequence = onLog(text, lastLogged.current);
          if (sequence !== null) {
            lastLogged.current = sequence;
            setLoggedSequence(sequence);
            input.current?.focus();
          }
        }}>Log</button>
    </div>
  );
}

function buildOpponentStatsLookup(opponentStats: Record<string, ScheduleOpponentStatsRow>) {
  const lookup = new Map<string, { entryId: string; stats: Record<string, number> }>();

  Object.entries(opponentStats || {}).forEach(([lookupId, { entryId, stats: entry }]) => {
    const stats = Object.entries(entry || {}).reduce<Record<string, number>>((acc, [key, value]) => {
      if (['name', 'number', 'playerId', 'photoUrl'].includes(key)) return acc;
      acc[String(key).trim().toLowerCase()] = statValue(value);
      return acc;
    }, {});
    const playerId = String(entry?.playerId || '').trim();
    lookup.set(lookupId, { entryId, stats });
    if (playerId) lookup.set(playerId, { entryId, stats });
  });

  return lookup;
}

function buildOpponentPlayers(
  event: ParentScheduleEvent | null,
  linkedRoster: ScheduleHomeScoringPlayer[],
  opponentStats: Record<string, ScheduleOpponentStatsRow>
): StandardTrackerRosterPlayerInput[] {
  const statsLookup = buildOpponentStatsLookup(opponentStats);
  if (linkedRoster.length > 0) {
    return linkedRoster.map((player) => {
      const saved = statsLookup.get(player.id);
      return {
        ...player,
        playerId: player.id,
        photoUrl: player.photoUrl || '',
        points: undefined,
        fouls: undefined,
        opponentStatsEntryId: saved?.entryId,
        stats: saved?.stats || {}
      };
    });
  }
  const saved = statsLookup.get('opponent');
  return [{
    id: 'opponent',
    playerId: null,
    name: getOpponentName(event),
    number: '',
    photoUrl: String(event?.opponentTeamPhoto || ''),
    opponentStatsEntryId: saved?.entryId,
    stats: saved?.stats || {}
  }];
}

function opponentRowIdentities(players: StandardTrackerRosterPlayerInput[]) {
  return Object.fromEntries(players.map(player => [
    player.id, JSON.stringify([player.playerId || null, player.opponentStatsEntryId || player.id])
  ]));
}

function getLogEntryLabel(entry: TrackerLogEntry | null | undefined) {
  if (!entry) return 'Last stat';
  const statKey = String(entry.aggregateStatKey || entry.event?.statKey || 'stat').toUpperCase();
  const value = Number(entry.aggregateDelta || entry.event?.value || 0);
  const playerLabel = getPlayerLabel({ name: entry.playerName || 'Player', number: entry.playerNumber });
  return `${playerLabel} ${statKey} ${value > 0 ? `+${value}` : value}`;
}

export function StandardTracker({ auth }: { auth: AuthState }) {
  const { teamId = '', eventId = '' } = useParams();
  const decodedTeamId = decodeURIComponent(teamId);
  const decodedEventId = decodeURIComponent(eventId);
  const scope = JSON.stringify([auth.user?.uid, decodedTeamId, decodedEventId]);
  return <StandardTrackerGame key={scope} auth={auth} decodedTeamId={decodedTeamId} decodedEventId={decodedEventId} />;
}

function StandardTrackerGame({ auth, decodedTeamId, decodedEventId }: {
  auth: AuthState;
  decodedTeamId: string;
  decodedEventId: string;
}) {
  const [event, setEvent] = useState<ParentScheduleEvent | null>(null);
  const [config, setConfig] = useState<ScheduleStatTrackerConfigOption | null>(null);
  const [players, setPlayers] = useState<StandardTrackerRosterPlayerInput[]>([]);
  const [opponentPlayers, setOpponentPlayers] = useState<StandardTrackerRosterPlayerInput[]>([]);
  const [score, setScore] = useState<TrackerScoreState>({ homeScore: 0, awayScore: 0 });
  const [tallies, setTallies] = useState<StandardTrackerTallies>({});
  const [opponentTallies, setOpponentTallies] = useState<StandardTrackerTallies>({});
  const [opponentRead, setOpponentRead] = useState<'ready' | 'unavailable' | 'retrying'>('unavailable');
  const [eventLog, setEventLog] = useState<TrackerLogEntry[]>([]);
  const [status, setStatus] = useState<TrackerStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [savingCellId, setSavingCellId] = useState<string | null>(null);
  const [undoing, setUndoing] = useState(false);
  const [accessDenied, setAccessDenied] = useState(false);
  const [eventCount, setEventCount] = useState<number | 'unavailable' | null>(null);
  const [visitReady, setVisitReady] = useState(false);
  const [partialDetail, setPartialDetail] = useState(false);
  const [plays, setPlays] = useState<VisitPlay[]>([]);
  const [announcement, setAnnouncement] = useState({ sequence: 0, text: '' });
  const sequence = useRef(0);
  const logHeading = useRef<HTMLHeadingElement>(null);
  const live = useStandardLivePlays();
  const { back: clearLivePlays, discard: discardLivePlays } = live;
  const heading = useRef<HTMLHeadingElement>(null);
  const launcher = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);
  const [returnedFromLive, setReturnedFromLive] = useState(false);
  useLayoutEffect(() => {
    if (live.lost) heading.current?.focus();
    else if (!live.showing && returnFocus.current) {
      returnFocus.current = false;
      launcher.current?.focus();
    }
  }, [live.lost, live.showing]);
  const trackerRef = useRef<{
    service: TrackerService; refreshCount: () => Promise<void>; busy: boolean;
    config: ScheduleStatTrackerConfigOption; preview: boolean; visitReady: boolean; noteIds: Set<number>;
    opponentReady: boolean; retryOpponent: () => Promise<void>;
  } | null>(null);

  const preview = STANDARD_LIVE_PLAYS_ENABLED && event?.livePlaysManagerHint === true &&
    !!config && isLivePlaysCandidate(event.livePlaysSportHint, config);

  const [liveSituation, setLiveSituation] = useState<string | null>(null);
  const liveReader = useRef<ReturnType<typeof observeStandardBaseballSituation> | null>(null);
  useLayoutEffect(() => {
    if (!STANDARD_BASEBALL_LIVE_ENABLED) return;
    setLiveSituation(null);
    if (preview || loading || partialDetail || accessDenied || !visitReady || !event || !config || !auth.user ||
        !event.canUpdateScore || event.statTrackerConfigId !== config.id ||
        !eligibleStandardBaseballGame(decodedEventId, event, config.baseType)) return;
    const reader = observeStandardBaseballSituation({
      uid: auth.user.uid, teamId: decodedTeamId, gameId: decodedEventId, configId: config.id, sport: event.sport
    }, preview => {
      if (preview.kind === 'refused') return setLiveSituation(null);
      if (preview.kind === 'checking') return setLiveSituation('Checking live situation…');
      if (preview.kind !== 'confirmed') return setLiveSituation('Live situation unavailable');
      const { half, inning, balls, strikes, outs, bases } = preview.state;
      const occupied = [bases.first, bases.second, bases.third].flatMap((on, index) => on ? [index + 1] : []);
      const count = (n: number, label: string) => n + ' ' + label + (n === 1 ? '' : 's');
      setLiveSituation(`${half === 'top' ? 'Top' : 'Bottom'} ${inning} · ${count(balls, 'ball')} · ${count(strikes, 'strike')} · ${count(outs, 'out')} · ${occupied.length ? 'Bases: ' + occupied.join(', ') : 'Bases empty'}`);
    });
    liveReader.current = reader;
    return () => { liveReader.current = null; reader.stop(); };
  }, [accessDenied, auth.user, config, decodedEventId, decodedTeamId, event, loading, partialDetail, preview, visitReady]);

  const showing = preview && live.showing;
  const evidence = showing && live.state?.kind === 'evidence' ? live.state.evidence : null;
  const [, tickLiveClock] = useReducer((tick: number) => tick + 1, 0);
  const liveView = evidence ? projectVolleyballView(evidence, resolveLiveGameClockSnapshot) : null;
  const running = evidence?.game.liveClockRunning;
  const tickClock = liveView !== 'empty' && liveView?.elapsed !== undefined && running?.kind === 'value' && running.value;
  useLayoutEffect(() => {
    if (!tickClock) return;
    // Render from the saved clock anchor. The reader still owns expiry and invalidation.
    const timer = setInterval(tickLiveClock, 1000);
    return () => clearInterval(timer);
  }, [tickClock]);
  const openLive = () => {
    const tracker = trackerRef.current;
    if (!preview || !tracker?.preview || tracker.config !== config || !auth.user || !config) return;
    if (tracker.busy) {
      setStatus({ tone: 'info', message: 'Finish saving before switching.' });
      return;
    }
    live.open({ uid: auth.user.uid, teamId: decodedTeamId, gameId: decodedEventId, configId: config.id });
  };

  const backTarget = `/schedule/${encodeURIComponent(decodedTeamId)}/${encodeURIComponent(decodedEventId)}?section=game`;

  const persistSession = useCallback((
    nextScore: TrackerScoreState,
    nextTallies: StandardTrackerTallies,
    nextOpponentTallies: StandardTrackerTallies,
    nextLog: TrackerLogEntry[]
  ) => {
    // Home scoring can continue during a failed read; do not replace the last
    // known opponent cache with placeholders for unverified rows.
    const previous = opponentRead !== 'ready'
      ? readStandardTrackerSession(decodedTeamId, decodedEventId, config?.id || event?.statTrackerConfigId || null)
      : null;
    const matching = previous && scoresMatch(previous.score, score) ? previous : null;
    writeStandardTrackerSession({
      teamId: decodedTeamId,
      gameId: decodedEventId,
      statTrackerConfigId: config?.id || event?.statTrackerConfigId || null,
      score: nextScore,
      tallies: nextTallies,
      opponentTallies: opponentRead === 'ready' ? nextOpponentTallies : matching?.opponentTallies || {},
      opponentRowIdentities: opponentRead === 'ready' ? opponentRowIdentities(opponentPlayers) : matching?.opponentRowIdentities,
      eventLog: nextLog
    });
  }, [config?.id, decodedEventId, decodedTeamId, event?.statTrackerConfigId, opponentPlayers, opponentRead, score]);

  // Invalidate the previous load at commit, before any late save can publish or recount.
  useLayoutEffect(() => {
    let cancelled = false;
    let latestCountRequest = 0;
    setConfig(null);
    if (STANDARD_LIVE_PLAYS_ENABLED) setReturnedFromLive(false);
    setVisitReady(false);
    setPartialDetail(false);
    setPlays([]);
    setAnnouncement({ sequence: 0, text: '' });
    setEventCount(null);
    setSavingCellId(null);
    setUndoing(false);

    async function refreshCount() {
      if (cancelled) return;
      const request = ++latestCountRequest;
      let result: number | 'unavailable';
      try {
        result = await countStatEvents(decodedTeamId, decodedEventId);
      } catch {
        result = 'unavailable';
      }
      if (!cancelled && request === latestCountRequest) setEventCount(result);
    }

    async function loadTracker() {
      const signedInUser = auth.user;
      if (!signedInUser) {
        setLoading(false);
        setAccessDenied(true);
        return;
      }

      setLoading(true);
      setStatus(null);
      setAccessDenied(false);
      const timer = startWorkflowTimer(WORKFLOW_TIMING.standardTrackerLoad, {
        route: 'standard-tracker'
      });

      try {
        const detail = await loadParentScheduleEventDetail(signedInUser, { teamId: decodedTeamId, eventId: decodedEventId });
        if (cancelled) {
          timer.end({ cancelled: true });
          return;
        }
        const loadedEvent = detail.events.find((candidate) => candidate.teamId === decodedTeamId && candidate.id === decodedEventId) || null;
        // Only the established legacy aliases may use this mutable tracker.
        // Diamond and unknown future engines fail closed before state loads.
        const canTrack = loadedEvent
          && loadedEvent.type === 'game'
          && loadedEvent.isDbGame
          && !loadedEvent.isCancelled
          && loadedEvent.canUpdateScore
          && isLegacyTrackingEngine(loadedEvent.trackingEngine);
        if (!canTrack) {
          setEvent(loadedEvent);
          setConfig(null);
          setPlayers([]);
          setOpponentPlayers([]);
          setTallies({});
          setOpponentTallies({});
          setEventLog([]);
          setAccessDenied(true);
          timer.end({ canTrack: false, eventRows: detail.events.length });
          return;
        }

        const [configs, roster, linkedOpponentRoster, opponentStats] = await Promise.all([
          loadScorekeeperStatTrackerConfigsForApp(decodedTeamId, signedInUser, loadedEvent),
          loadHomeScoringPlayers(decodedTeamId, decodedEventId, { signedStats: true }),
          loadedEvent.opponentTeamId
            ? loadOpponentScoringPlayers(loadedEvent.opponentTeamId).catch(() => [])
            : Promise.resolve([]),
          loadOpponentStatsForGame(decodedTeamId, decodedEventId).catch(() => null)
        ]);
        if (cancelled) {
          timer.end({ cancelled: true });
          return;
        }

        const trackerConfig = configs.find((candidate) => candidate.id === loadedEvent.statTrackerConfigId) || null;
        const baseScore = getSavedScore(loadedEvent);
        const session = readStandardTrackerSession(decodedTeamId, decodedEventId, trackerConfig?.id || loadedEvent.statTrackerConfigId || null);
        const canRestoreSession = Boolean(session && scoresMatch(session.score, baseScore));
        // Only aggregate values are authoritative here; the Hub projection has default zeroes.
        const loadedPlayers = roster.map((player) => ({ ...player, points: undefined, fouls: undefined }));
        const loadedViewModel = buildStandardTrackerViewModel({ config: trackerConfig || {}, roster: loadedPlayers });
        const restoredScore = canRestoreSession ? session?.score || baseScore : baseScore;
        const restoredTallies = buildStandardTrackerTallies(
          loadedViewModel.rows.map((row) => row.player), loadedViewModel.columns, canRestoreSession ? session?.tallies : undefined
        );
        const hydrateOpponent = (stats: Record<string, ScheduleOpponentStatsRow> | null) => {
          const rows = buildOpponentPlayers(loadedEvent, linkedOpponentRoster, stats || {});
          const view = buildStandardTrackerViewModel({ config: trackerConfig || {}, roster: rows });
          const identities = opponentRowIdentities(rows);
          const cache = stats && canRestoreSession ? session?.opponentTallies : undefined;
          const matchingTallies = Object.fromEntries(Object.entries(cache || {}).filter(([id]) =>
            !session?.opponentRowIdentities || session.opponentRowIdentities[id] === identities[id]
          ));
          setOpponentPlayers(rows);
          setOpponentTallies(buildStandardTrackerTallies(
            view.rows.map((row) => row.player), view.columns, matchingTallies
          ));
          return rows.length;
        };
        const opponentPlayerCount = hydrateOpponent(opponentStats);
        setOpponentRead(opponentStats === null ? 'unavailable' : 'ready');
        const restoredLog = canRestoreSession ? session?.eventLog || [] : [];

        const service = createDefaultStatTrackingService({
          statConfig: trackerConfig || {},
          initialScore: restoredScore,
          initialEventLog: restoredLog,
          isCurrent: () => !cancelled,
          adjustGameScore: (nextTeamId, nextGameId, nextScoreDelta, _user, assertCurrent) =>
            adjustGameScore(nextTeamId, nextGameId, nextScoreDelta, signedInUser, assertCurrent)
        });
        if (trackerConfig) {
          const ready = detail.isPartial !== true && !isFinalGame(loadedEvent);
          const preview = STANDARD_LIVE_PLAYS_ENABLED && loadedEvent.livePlaysManagerHint === true &&
            isLivePlaysCandidate(loadedEvent.livePlaysSportHint, trackerConfig);
          const tracker = {
            service, refreshCount, busy: false, config: trackerConfig, preview, visitReady: ready, noteIds: new Set<number>(),
            opponentReady: opponentStats !== null,
            async retryOpponent() {
              if (cancelled || tracker.busy || tracker.opponentReady) return;
              tracker.busy = true;
              setOpponentRead('retrying');
              try {
                const stats = await loadOpponentStatsForGame(decodedTeamId, decodedEventId);
                if (cancelled) return;
                hydrateOpponent(stats);
                tracker.opponentReady = true;
                setOpponentRead('ready');
              } catch {
                if (!cancelled) setOpponentRead('unavailable');
              } finally {
                tracker.busy = false;
              }
            }
          };
          trackerRef.current = tracker;
          setVisitReady(ready);
          setPartialDetail(detail.isPartial === true);
          void refreshCount();
        }
        setEvent(loadedEvent);
        setConfig(trackerConfig);
        setPlayers(loadedPlayers);
        setScore(restoredScore);
        setTallies(restoredTallies);
        setEventLog(restoredLog);
        timer.end({
          canTrack: true,
          playerCount: roster.length,
          opponentPlayerCount,
          configPresent: Boolean(trackerConfig),
          restoredSession: canRestoreSession
        });
      } catch (error: any) {
        if (!cancelled) {
          setStatus({ tone: 'error', message: error?.message || 'Unable to load tracker.' });
          setAccessDenied(false);
        }
        timer.end({ error });
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    if (STANDARD_LIVE_PLAYS_ENABLED) clearLivePlays();
    void loadTracker();
    return () => {
      cancelled = true;
      if (STANDARD_LIVE_PLAYS_ENABLED) discardLivePlays();
      trackerRef.current = null;
    };
  }, [auth.user, decodedEventId, decodedTeamId, clearLivePlays, discardLivePlays]);

  const viewModel = useMemo(() => buildStandardTrackerViewModel({
    config: config || {},
    roster: players,
    tallies
  }), [config, players, tallies]);

  const opponentViewModel = useMemo(() => buildStandardTrackerViewModel({
    config: config || {},
    roster: opponentPlayers,
    tallies: opponentTallies
  }), [config, opponentPlayers, opponentTallies]);

  const logNote = (side: VisitSide, rowId: string, draft: string, previous: number | null) => {
    const tracker = trackerRef.current;
    const text = draft.trim();
    if (!tracker?.visitReady || tracker.busy || !event || !text
      || (previous !== null && tracker.noteIds.has(previous))) return null;
    const rows = side === 'Team' ? viewModel.rows : opponentViewModel.rows;
    const index = rows.findIndex((row) => row.player.id === rowId);
    const row = rows[index];
    if (!row?.cells.length || (side === 'Opponent' && !row.player.playerId)) return null;
    const label = visitRowLabel(row.player, index, side);
    const id = ++sequence.current;
    const note: VisitPlay = { kind: 'note', sequence: id, side, rowId, label, text, ...visitTime(event, Date.now()) };
    tracker.noteIds.add(id);
    setPlays((current) => [note, ...current]);
    setAnnouncement({ sequence: id, text: `Note logged for ${label}.` });
    return id;
  };

  const removeNote = (id: number) => {
    const tracker = trackerRef.current;
    if (!tracker?.visitReady || tracker.busy || !tracker.noteIds.delete(id)) return;
    setPlays((current) => current.filter((play) => play.sequence !== id));
    setAnnouncement({ sequence: ++sequence.current, text: 'Note removed.' });
    logHeading.current?.focus();
  };

  const recordCell = async (cell: StandardTrackerCell, player: StandardTrackerPlayer, index: number, isOpponent = false) => {
    const tracker = trackerRef.current;
    if (!auth.user || !event || !tracker || tracker.busy || (STANDARD_LIVE_PLAYS_ENABLED && (preview || tracker.preview || tracker.config !== config))) return;
    if (isOpponent && !tracker.opponentReady) return;
    const timestamp = Date.now();
    const side: VisitSide = isOpponent ? 'Opponent' : 'Team';
    const visit = tracker.visitReady ? {
      ...visitTime(event, timestamp), sequence: ++sequence.current, side,
      rowId: player.id, label: visitRowLabel(player, index, side), text: `${cell.column.label} +1`
    } : null;
    const cellId = `${isOpponent ? 'opponent' : 'team'}:${cell.playerId}:${cell.column.key}`;
    if (STANDARD_BASEBALL_LIVE_ENABLED) liveReader.current?.retire();
    tracker.busy = true;
    setSavingCellId(cellId);
    setStatus(null);
    const timer = startWorkflowTimer(WORKFLOW_TIMING.standardTrackerRecordStat, {
      route: 'standard-tracker',
      side: isOpponent ? 'opponent' : 'team',
      statKey: cell.column.key
    });
    try {
      const playerLabel = getPlayerLabel({ name: cell.playerName, number: cell.playerNumber });
      const nextTallies = isOpponent
        ? tallies
        : applyStandardTrackerTallyDelta(tallies, cell.playerId, cell.column.key, 1);
      const nextOpponentTallies = isOpponent
        ? applyStandardTrackerTallyDelta(opponentTallies, cell.playerId, cell.column.key, 1)
        : opponentTallies;
      const opponentStatsEntryBefore = isOpponent && player
        ? buildStandardTrackerOpponentStatsEntry({
          player,
          columns: opponentViewModel.columns,
          tallies: opponentTallies
        })
        : undefined;
      const opponentStatsEntryAfter = isOpponent && player
        ? buildStandardTrackerOpponentStatsEntry({
          player,
          columns: opponentViewModel.columns,
          tallies: nextOpponentTallies
        })
        : undefined;
      const entry = await tracker.service.recordEvent(decodedTeamId, decodedEventId, {
        text: `${isOpponent ? 'Opponent ' : ''}${playerLabel} ${cell.column.label} +1`,
        period: getTrackerPeriod(event),
        timestamp,
        playerName: cell.playerName,
        playerNumber: cell.playerNumber,
        opponentPlayerName: isOpponent ? cell.playerName : undefined,
        opponentPlayerNumber: isOpponent ? cell.playerNumber : undefined,
        opponentPlayerPhoto: isOpponent ? player?.photoUrl || '' : undefined,
        opponentStatsEntryId: isOpponent ? player.opponentStatsEntryId || cell.playerId : undefined,
        opponentStatsEntryExists: isOpponent && Boolean(player.opponentStatsEntryId),
        opponentStatsEntryBefore,
        opponentStatsEntryAfter,
        teamSide: isOpponent ? getOpponentScoreSide(event) : getTeamScoreSide(event),
        undoData: {
          type: 'stat',
          playerId: cell.playerId,
          statKey: cell.column.key,
          value: 1,
          isOpponent
        }
      }, auth.user);
      if (tracker !== trackerRef.current) {
        timer.end({ cancelled: true });
        return;
      }
      if (visit) {
        const play: VisitPlay = { ...visit, kind: 'stat', eventId: entry.eventId };
        setPlays((current) => [play, ...current]);
      }
      const nextScore = entry.scoreAfter;
      const nextLog = tracker.service.getEventLog();
      setScore(nextScore);
      setTallies(nextTallies);
      setOpponentTallies(nextOpponentTallies);
      setEventLog(nextLog);
      persistSession(nextScore, nextTallies, nextOpponentTallies, nextLog);
      setStatus({ tone: 'success', message: `${isOpponent ? 'Opponent ' : ''}${playerLabel} ${cell.column.label} +1 recorded.` });
      timer.end({
        eventLogCount: nextLog.length,
        scoreChanged: nextScore.homeScore !== score.homeScore || nextScore.awayScore !== score.awayScore
      });
    } catch (error: any) {
      if (tracker === trackerRef.current) setStatus({ tone: 'error', message: error?.message || 'Unable to record stat.' });
      timer.end({ error });
    } finally {
      if (tracker === trackerRef.current) {
        tracker.busy = false;
        setSavingCellId(null);
        // A rejected save may still leave an event if compensation failed.
        void tracker.refreshCount();
      }
    }
  };

  const undoLast = async () => {
    const tracker = trackerRef.current;
    if (!auth.user || !tracker || tracker.busy || (STANDARD_LIVE_PLAYS_ENABLED && (preview || tracker.preview || tracker.config !== config))) return;
    if (!tracker.opponentReady) {
      const log = tracker.service.getEventLog();
      if (log[log.length - 1]?.isOpponent) return;
    }
    if (STANDARD_BASEBALL_LIVE_ENABLED) liveReader.current?.retire();
    tracker.busy = true;
    setUndoing(true);
    setStatus(null);
    const timer = startWorkflowTimer(WORKFLOW_TIMING.standardTrackerUndoStat, {
      route: 'standard-tracker'
    });
    try {
      const undone = await tracker.service.undoLastEvent(decodedTeamId, decodedEventId, auth.user);
      if (tracker !== trackerRef.current) {
        timer.end({ cancelled: true });
        return;
      }
      if (!undone) {
        setStatus({ tone: 'info', message: 'No tracker events to undo.' });
        timer.end({ undone: false });
        return;
      }
      setPlays((current) => current.filter((play) => play.kind !== 'stat' || play.eventId !== undone.eventId));
      const nextScore = undone.scoreBefore;
      const nextTallies = !undone.isOpponent && undone.aggregatePlayerId && undone.aggregateStatKey
        ? applyStandardTrackerTallyDelta(tallies, undone.aggregatePlayerId, undone.aggregateStatKey, -undone.aggregateDelta)
        : tallies;
      const undoneOpponentKey = undone.aggregateStatKey || undone.event.statKey;
      const undoneOpponent = opponentViewModel.rows.find(({ player }) =>
        player.id === undone.aggregatePlayerId && (player.opponentStatsEntryId || player.id) === undone.opponentStatsEntryId
      );
      const nextOpponentTallies = undone.isOpponent && undoneOpponent && undoneOpponentKey
        ? {
          ...opponentTallies,
          [undoneOpponent.player.id]: {
            ...opponentTallies[undoneOpponent.player.id],
            [undoneOpponentKey]: statValue(undone.opponentStatsEntryBefore?.[undoneOpponentKey])
          }
        }
        : opponentTallies;
      const nextLog = tracker.service.getEventLog();
      setScore(nextScore);
      setTallies(nextTallies);
      setOpponentTallies(nextOpponentTallies);
      setEventLog(nextLog);
      persistSession(nextScore, nextTallies, nextOpponentTallies, nextLog);
      setStatus({ tone: 'success', message: `Undid ${getLogEntryLabel(undone)}.` });
      timer.end({
        undone: true,
        eventLogCount: nextLog.length
      });
    } catch (error: any) {
      if (tracker === trackerRef.current) setStatus({ tone: 'error', message: error?.message || 'Unable to undo last stat.' });
      timer.end({ error });
    } finally {
      if (tracker === trackerRef.current) {
        tracker.busy = false;
        setUndoing(false);
        void tracker.refreshCount();
      }
    }
  };

  if (loading) {
    return <EventDetailPageSkeleton />;
  }

  const canShowRosterPhotos = event?.isTeamAdmin === true && auth.user?.emailVerified === true;

  return (
    <div className="space-y-3">
      <Link to={backTarget} className={showing ? "ghost-button !min-h-11 px-3 text-xs" : "ghost-button min-h-9 px-3 text-xs"}>
        <ChevronLeft className="h-4 w-4" aria-hidden="true" />
        Game hub
      </Link>

      {!showing ? <Link to={`${backTarget}&panel=wrapup`} className="secondary-button min-h-10 w-full justify-center px-4 text-sm" data-testid="standard-tracker-summary-launch">
        Review game summary
      </Link> : null}

      <section className="app-card p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="text-xs font-black uppercase tracking-[0.04em] text-primary-700">Standard tracker</div>
            <h1 ref={heading} tabIndex={STANDARD_LIVE_PLAYS_ENABLED ? -1 : undefined} className="mt-1 text-xl font-black text-gray-950">{event?.opponent ? `vs. ${event.opponent}` : 'Game tracker'}</h1>
            <div className="mt-1 text-sm font-semibold text-gray-500">{event?.teamName || decodedTeamId}</div>
          </div>
          {!preview ? <div className="rounded-2xl bg-gray-950 px-4 py-2 text-right text-white shadow-sm">
            <div className="text-[11px] font-black uppercase tracking-[0.04em] text-gray-300">Score</div>
            <div className="text-3xl font-black tabular-nums">{score.homeScore}-{score.awayScore}</div>
          </div> : !showing ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-bold">{returnedFromLive ? 'Stats snapshot' : 'Score'}</span>
              <button ref={launcher} type="button" className="secondary-button !min-h-11 px-3 focus-visible:outline"
                onClick={openLive} disabled={Boolean(savingCellId) || undoing}>Live plays</button>
            </div>
          ) : null}
        </div>
      </section>

      {showing ? <LivePlaysPanel view={liveView} lost={live.lost}
        unavailable={!!live.state && live.state.kind !== 'loading' && !liveView}
        reload={live.reload} back={() => { returnFocus.current = true; setReturnedFromLive(true); live.back(); }} /> : null}
      {preview && !showing ? <p role="status">Stats are read-only. Return to Game hub.</p> : null}

      {!showing && status ? <TrackerStatusPanel tone={status.tone} message={status.message} /> : null}

      {!status && accessDenied ? (
        <TrackerStatusPanel tone="error" message="Tracker access is limited to staff scorekeepers for scheduled games." />
      ) : null}

      {!status && !accessDenied && !config ? (
        <TrackerStatusPanel tone="error" message="This game does not have an assigned tracker config." />
      ) : null}

      {!accessDenied && config ? (
        <>
          <div hidden={showing} inert={showing} className="space-y-3">
          <VoiceNoteDraftPanel key={`${auth.user?.uid || 'anonymous'}:${decodedTeamId}:${decodedEventId}`} teamId={decodedTeamId} gameId={decodedEventId} userId={auth.user?.uid || ''} />
          <section className="app-card p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                <div className="text-xs font-black uppercase tracking-[0.04em] text-gray-500">{config.name}</div>
                <div role="status" className="mt-1 text-sm font-semibold text-gray-900">
                  {eventCount === null ? 'Counting events…' : eventCount === 'unavailable'
                    ? 'Event count unavailable' : `${eventCount} ${eventCount === 1 ? 'event' : 'events'}`}
                </div>
              </div>
              <span className="text-xs font-semibold text-gray-600">Stats only</span>
              <button
                type="button"
                className="secondary-button min-h-10 px-4 text-sm"
                onClick={() => void undoLast()}
                disabled={preview || undoing || Boolean(savingCellId) || opponentRead === 'retrying' || !eventLog.length
                  || (opponentRead !== 'ready' && eventLog[eventLog.length - 1]?.isOpponent)}
              >
                <RotateCcw className="h-4 w-4" aria-hidden="true" />
                {undoing ? 'Undoing' : 'Undo last'}
              </button>
            </div>
            {viewModel.totals.length ? (
              <div className="mt-3 grid gap-2" style={{ gridTemplateColumns: `repeat(${Math.min(3, viewModel.totals.length)}, minmax(0, 1fr))` }}>
                {viewModel.totals.map((total) => (
                  <div key={total.key} className="rounded-xl border border-gray-200 bg-gray-50 p-2 text-center">
                    <div className="break-words text-[11px] font-black uppercase tracking-[0.04em] text-gray-500">{total.label}</div>
                    <div className="mt-1 text-2xl font-black tabular-nums text-gray-950">{total.value}</div>
                  </div>
                ))}
              </div>
            ) : null}
          </section>

          {partialDetail ? <p className="app-card p-3 text-sm">Player notes unavailable. Reopen the tracker to try again.</p> : null}
          {visitReady ? (
            <section className="app-card p-3" aria-labelledby="standard-visit-log">
              <h2 id="standard-visit-log" ref={logHeading} tabIndex={-1} className="font-black">Game log · this visit</h2>
              <p className="mt-1 text-xs text-gray-600">Player notes stay on this screen. Leaving or reloading clears them. They aren’t shared.</p>
              <div role="status" className="sr-only"><span key={announcement.sequence}>{announcement.text}</span></div>
              {plays.length ? (
                <ol aria-label="Plays this visit" tabIndex={0} className="mt-2 max-h-72 space-y-2 overflow-y-auto rounded-lg [overflow-wrap:anywhere]">
                  {plays.map((play) => (
                    <li key={play.sequence} className="rounded-lg bg-gray-50 p-2 text-sm">
                      <div className="font-bold">{play.label}</div>
                      <div className="text-xs text-gray-600">{play.period} · {play.clock}</div>
                      <p>{play.text}</p>
                      {play.kind === 'note' ? (
                        <button type="button" className="secondary-button mt-1 !min-h-11 px-3 text-xs"
                          aria-label={`Remove note ${play.sequence} for ${play.label}`}
                          disabled={Boolean(savingCellId) || undoing} onClick={() => removeNote(play.sequence)}>Remove note</button>
                      ) : null}
                    </li>
                  ))}
                </ol>
              ) : <p className="mt-2 text-sm text-gray-600">No plays this visit.</p>}
            </section>
          ) : null}

          {STANDARD_BASEBALL_LIVE_ENABLED && liveSituation !== null ? (
            <p role="status" className="break-words rounded-xl bg-white p-3 text-sm text-gray-700">{liveSituation}</p>
          ) : null}

          {viewModel.columns.length && viewModel.rows.length ? (
            <section className="space-y-3" data-testid="standard-tracker-grid">
              {viewModel.rows.map((row, index) => (
                <div key={row.player.id} className="rounded-2xl border border-gray-200 bg-white p-3 shadow-sm" data-testid={`standard-tracker-row-${row.player.id}`}>
                  <div className="mb-3 flex items-center gap-3">
                    <TrackerPlayerAvatar src={canShowRosterPhotos ? row.player.photoUrl : undefined} />
                    <div className="min-w-0">
                      <div className="truncate text-base font-black text-gray-950">{getPlayerLabel(row.player)}</div>
                      <div className="text-xs font-semibold text-gray-500">{row.cells.reduce((sum, cell) => sum + cell.value, 0)} tracked stats</div>
                    </div>
                  </div>
                  <div className="grid gap-2" style={{ gridTemplateColumns: `repeat(${Math.min(3, row.cells.length)}, minmax(0, 1fr))` }}>
                    {row.cells.map((cell) => {
                      const cellId = `team:${cell.playerId}:${cell.column.key}`;
                      const busy = savingCellId === cellId;
                      return (
                        <button
                          key={cell.column.key}
                          type="button"
                          className="min-h-16 rounded-xl border border-gray-200 bg-gray-50 px-2 py-2 text-center transition hover:border-primary-300 hover:bg-primary-50 disabled:opacity-60"
                          onClick={() => void recordCell(cell, row.player, index)}
                          disabled={Boolean(savingCellId) || undoing || preview || opponentRead === 'retrying'}
                          aria-label={`${getPlayerLabel(row.player)} ${cell.column.label} add one`}
                        >
                          <span className="block break-words text-[11px] font-black uppercase tracking-[0.04em] text-gray-500">{cell.column.label}</span>
                          <span className="mt-1 block text-lg font-black tabular-nums text-gray-950">{busy ? '...' : `+1 / ${cell.value}`}</span>
                        </button>
                      );
                    })}
                  </div>
                  {visitReady ? (
                    <PlayerNotes label={visitRowLabel(row.player, index, 'Team')} plays={plays} busy={Boolean(savingCellId) || undoing}
                      onLog={(text, previous) => logNote('Team', row.player.id, text, previous)} />
                  ) : null}
                </div>
              ))}
            </section>
          ) : (
            <TrackerStatusPanel tone="info" message={viewModel.columns.length ? 'No active roster players found.' : 'No tracker columns found.'} />
          )}

          {opponentRead !== 'ready' ? (
            <div className="space-y-2">
              <TrackerStatusPanel tone="info" message="Opponent stats are unavailable. Retry before recording or undoing opponent stats." />
              <button type="button" className="secondary-button min-h-11"
                disabled={Boolean(savingCellId) || undoing || opponentRead === 'retrying'}
                onClick={() => void trackerRef.current?.retryOpponent()}>
                {opponentRead === 'retrying' ? 'Loading opponent stats…' : 'Retry opponent stats'}
              </button>
            </div>
          ) : null}
          {opponentViewModel.columns.length && opponentViewModel.rows.length ? (
            <section className="space-y-3" data-testid="standard-tracker-opponent-grid">
              <div className="flex items-center justify-between gap-3 px-1">
                <div>
                  <div className="text-xs font-black uppercase tracking-[0.04em] text-rose-700">Opponent</div>
                  <div className="text-sm font-semibold text-gray-500">{getOpponentName(event)}</div>
                </div>
                {opponentRead === 'ready' && opponentViewModel.totals.length ? (
                  <div className="text-right text-xs font-black uppercase tracking-[0.04em] text-gray-500">
                    {opponentViewModel.totals.map((total) => `${total.label} ${total.value}`).join(' / ')}
                  </div>
                ) : null}
              </div>
              {opponentViewModel.rows.map((row, index) => (
                <div key={row.player.id} className="rounded-2xl border border-rose-100 bg-white p-3 shadow-sm" data-testid={`standard-tracker-opponent-row-${row.player.id}`}>
                  <div className="mb-3 flex items-center gap-3">
                    {row.player.playerId ? <TrackerPlayerAvatar src={canShowRosterPhotos ? row.player.photoUrl : undefined} /> : null}
                    <div className="min-w-0">
                      <div className="truncate text-base font-black text-gray-950">{getPlayerLabel(row.player)}</div>
                      <div className="text-xs font-semibold text-gray-500">{opponentRead === 'ready' ? `${row.cells.reduce((sum, cell) => sum + cell.value, 0)} tracked stats` : 'Stats unavailable'}</div>
                    </div>
                  </div>
                  <div className="grid gap-2" style={{ gridTemplateColumns: `repeat(${Math.min(3, row.cells.length)}, minmax(0, 1fr))` }}>
                    {row.cells.map((cell) => {
                      const cellId = `opponent:${cell.playerId}:${cell.column.key}`;
                      const busy = savingCellId === cellId;
                      return (
                        <button
                          key={cell.column.key}
                          type="button"
                          className="min-h-16 rounded-xl border border-rose-100 bg-rose-50 px-2 py-2 text-center transition hover:border-rose-300 hover:bg-rose-100 disabled:opacity-60"
                          onClick={() => void recordCell(cell, row.player, index, true)}
                          disabled={Boolean(savingCellId) || undoing || preview || opponentRead !== 'ready'}
                          aria-label={`Opponent ${getPlayerLabel(row.player)} ${cell.column.label} add one`}
                        >
                          <span className="block break-words text-[11px] font-black uppercase tracking-[0.04em] text-rose-700">{cell.column.label}</span>
                          <span className="mt-1 block text-lg font-black tabular-nums text-gray-950">{busy ? '...' : opponentRead === 'ready' ? `+1 / ${cell.value}` : '—'}</span>
                        </button>
                      );
                    })}
                  </div>
                  {visitReady && row.player.playerId ? (
                    <PlayerNotes label={visitRowLabel(row.player, index, 'Opponent')} plays={plays} busy={Boolean(savingCellId) || undoing}
                      onLog={(text, previous) => logNote('Opponent', row.player.id, text, previous)} />
                  ) : null}
                </div>
              ))}
            </section>
          ) : null}
          </div>
        </>
      ) : null}
    </div>
  );
}

function TrackerStatusPanel({ tone, message }: TrackerStatus) {
  const className = tone === 'error'
    ? 'border-rose-200 bg-rose-50 text-rose-800'
    : tone === 'success'
      ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
      : 'border-gray-200 bg-gray-50 text-gray-700';
  return (
    <div role="status" aria-live="polite" className={`rounded-2xl border px-4 py-3 text-sm font-bold ${className}`}>
      {message}
    </div>
  );
}

export { getLogEntryLabel };
export type { TrackerStatus, StandardTrackerColumn };
