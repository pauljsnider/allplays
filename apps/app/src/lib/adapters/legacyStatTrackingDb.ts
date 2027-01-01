import * as sdk from '@legacy/vendor/firebase-firestore.js';
import { onAuthStateChanged } from '@legacy/vendor/firebase-auth.js';
import { auth as legacyAuth } from '@legacy/firebase.js';
import { assertPacketSession, capturePacketSession } from '../authService';
import { getLiveScoreBlockReason } from '../liveScoreEligibility';
import { isLegacyTrackingEngine } from '../trackingEngine';
import { isSharedScheduleTarget } from '../scheduleLogic';
import { compareBaseballEvidence, evaluateBaseballSituation, findBaseballEvidenceCandidate, type BaseballEvidenceRow, type BaseballSituationEvidence } from '../sportScoring/baseballScorekeepingService';
import { collection, getCountFromServer, query, where, runTransaction as legacyRunTransaction, db as legacyDb, deleteDoc as legacyDeleteDoc, doc as legacyDoc, increment as legacyIncrement, setDoc as legacySetDoc } from '@legacy/firebase.js';
import { splitPlayerStatsByVisibility as legacySplitPlayerStatsByVisibility } from '@legacy/stat-leaderboards.js';

/**
 * Typed adapter boundary for the legacy js/ Firestore primitives + stat helper
 * used by statTrackingService (#2066). The Firestore SDK shapes stay loose; the
 * service injects these via its dependencies object.
 */
export const db: unknown = legacyDb;
export const doc = legacyDoc as (db: unknown, ...segments: string[]) => unknown;
export const setDoc = legacySetDoc as (ref: unknown, data: Record<string, unknown>, options?: { merge?: boolean }) => Promise<unknown>;
export const deleteDoc = legacyDeleteDoc as (ref: unknown) => Promise<unknown>;
export const increment = legacyIncrement as (delta: number) => unknown;

export const splitPlayerStatsByVisibility = legacySplitPlayerStatsByVisibility as (
  statConfig: Record<string, unknown>,
  stats: Record<string, unknown>
) => { publicStats: Record<string, unknown>; privateStats: Record<string, unknown> };

export const runTransaction = legacyRunTransaction as (db: unknown, callback: (transaction: any) => Promise<unknown>) => Promise<unknown>;

export async function countStatEvents(teamId: string, gameId: string): Promise<number> {
  const events = collection(legacyDb, 'teams', teamId, 'games', gameId, 'events');
  const snapshot = await getCountFromServer(query(events, where('type', '==', 'stat')));
  return snapshot.data().count;
}

type Raw = Record<string, unknown>;
type Scope = { uid: string; teamId: string; gameId: string; configId: string; sport: unknown };
type Preview = BaseballSituationEvidence | { kind: 'checking' | 'refused' };
const CAP = 20;
const DEADLINE = 15_000;
const safeId = (value: unknown): value is string => typeof value === 'string' &&
  /^[\x21-\x7e]{1,1500}$/.test(value) && !value.includes('/') && value !== '.' && value !== '..';
const clean = (meta: { fromCache: boolean; hasPendingWrites: boolean }) => meta.fromCache === false && meta.hasPendingWrites === false;
const insist = (ok: unknown) => { if (!ok) throw Error('Unconfirmed live situation evidence'); };
type Ref = ReturnType<typeof sdk.doc>;
type Source = ReturnType<typeof sdk.query>;
type Doc = Awaited<ReturnType<typeof sdk.getDocFromServer>>;
type Page = Awaited<ReturnType<typeof sdk.getDocsFromServer>>;

export function eligibleStandardBaseballGame(id: string, game: Raw, ...sports: unknown[]) {
  const sport = [game.sport, ...sports].filter(value => value != null && value !== '');
  const date = game.date instanceof sdk.Timestamp ? (game.date as { toDate(): Date }).toDate() : game.date instanceof Date ? game.date
    : typeof game.date === 'number' || (typeof game.date === 'string' && /(?:Z|[+-]\d\d:\d\d)$/.test(game.date))
      ? new Date(game.date) : null;
  return sport.length > 0 && sport.every(value => typeof value === 'string' && value.trim().toLowerCase() === 'baseball') &&
    safeId(id) && !/^ics-|__\d{4}-\d\d-\d\d$/.test(id) && !isSharedScheduleTarget(id, key => game[key]) &&
    game.isDbGame !== false && (game.type == null || game.type === 'game') &&
    game.sourceType !== 'calendar' && game.sourceType !== 'practice-session' &&
    !['hasReplayShareMarker', 'badgeScoreControl', 'isPublicProjection', 'isCancelled', 'deleted', 'isDeleted']
      .some(key => game[key] === true) && isLegacyTrackingEngine(game.trackingEngine) &&
    ![game.status, game.liveStatus].some(value => /^(cancelled|canceled|deleted)$/i.test(String(value ?? '').trim())) &&
    !!date && Number.isFinite(date.getTime()) && !getLiveScoreBlockReason({ ...game, date });
}

function exactDoc(snapshot: Doc, ref: Ref) {
  insist(snapshot instanceof sdk.DocumentSnapshot && snapshot.ref.firestore === legacyDb &&
    sdk.refEqual(snapshot.ref, ref) && snapshot.id === ref.id && snapshot.exists() && clean(snapshot.metadata));
  return snapshot.data() as Raw;
}

function exactPage(page: Page, source: Source, path: string, cap = CAP): Doc[] {
  insist(page instanceof sdk.QuerySnapshot && page.query.firestore === legacyDb &&
    sdk.queryEqual(page.query, source) && clean(page.metadata) && page.docs.length === page.size && page.size <= cap &&
    new Set(page.docs.map((d: Doc) => d.id)).size === page.size);
  for (const d of page.docs) {
    insist(safeId(d.id));
    exactDoc(d, sdk.doc(legacyDb, path, d.id));
  }
  return page.docs;
}

async function exactCount(source: Source) {
  const snapshot = await sdk.getCountFromServer(source);
  insist(snapshot.query.firestore === legacyDb && sdk.queryEqual(snapshot.query, source));
  return snapshot.data().count as unknown;
}

function evidenceRow(snapshot: Doc): BaseballEvidenceRow {
  const data = snapshot.data() as Raw;
  insist(data.createdAt instanceof sdk.Timestamp);
  return { id: snapshot.id, time: data.createdAt as BaseballEvidenceRow['time'], data };
}

/** Independent observations only: never used to grant a write or delay an ordinary stat. */
export function observeStandardBaseballSituation(scope: Scope, deliver: (value: Preview) => void) {
  let stopped = false, admitted = false, presented = false, generation = 0, queued: ReturnType<typeof setTimeout>, expiry: ReturnType<typeof setTimeout>;
  let off: (() => void)[] = [];
  const detach = () => { off.forEach(stop => stop()); off = []; };
  const stop = () => {
    stopped = true;
    detach();
    clearTimeout(queued);
    clearTimeout(expiry);
    window.removeEventListener('online', refresh);
    window.removeEventListener('offline', refresh);
    document.removeEventListener('visibilitychange', refresh);
    sessionCleanup.forEach(close => close());
  };
  const sessionCleanup: (() => void)[] = [];
  const refuse = () => { if (!stopped) { stop(); deliver({ kind: 'refused' }); } };
  let session: ReturnType<typeof capturePacketSession>;
  try {
    insist([scope.teamId, scope.gameId, scope.configId].every(safeId));
    session = capturePacketSession(scope.uid);
    assertPacketSession(session, true, true);
    insist(legacyAuth.currentUser === session.sdk && legacyAuth.app === legacyDb.app);
  } catch { refuse(); return { stop, retire: stop }; }

  const team = 'teams/' + scope.teamId, gamePath = team + '/games/' + scope.gameId, path = gamePath + '/liveEvents';
  const gameRef = sdk.doc(legacyDb, gamePath), configRef = sdk.doc(legacyDb, team + '/statTrackerConfigs/' + scope.configId);
  const live = sdk.collection(legacyDb, path);
  const order = [sdk.orderBy('createdAt', 'desc'), sdk.orderBy(sdk.documentId(), 'desc')];
  const head = sdk.query(live, ...order, sdk.limit(CAP));
  const membership = sdk.query(live, sdk.orderBy(sdk.documentId()), sdk.limit(CAP));
  const resets = sdk.query(live, sdk.where('type', '==', 'reset'), sdk.limit(CAP));
  const statsPath = gamePath + '/teamStats';
  const authority = sdk.query(sdk.collection(legacyDb, statsPath), sdk.orderBy(sdk.documentId()), sdk.limit(1));
  let gameWatch: Doc | undefined, configWatch: Doc | undefined, headWatch: Page | undefined;
  let resetWatch: Page | undefined, memberWatch: Page | undefined, tailWatch: Page | undefined, authorityWatch: Page | undefined;
  let last: Extract<Preview, { kind: 'confirmed' }> | undefined;
  let retired: { epoch: string; row: BaseballEvidenceRow } | undefined;
  let retireUnseen = false;
  let verifiedNoCandidate: { head: Page; members: Page } | undefined;
  function refresh() {
    if (stopped) return;
    const version = ++generation;
    clearTimeout(queued);
    if (presented) deliver({ kind: 'unknown-epoch' });
    queued = setTimeout(() => { void sample(version); }, 0);
  }
  function watchError(error: { code?: string }) {
    if (error.code === 'permission-denied' || error.code === 'unauthenticated') refuse();
    else {
      detach();
      generation++;
      clearTimeout(queued);
      watchErrorCode(error);
    }
  }
  let tail: Source | undefined;
  function listen() {
    const metadata = { includeMetadataChanges: true };
    gameWatch = configWatch = headWatch = resetWatch = memberWatch = tailWatch = authorityWatch = undefined;
    let stopTail: (() => void) | undefined;
    function watchMembers(value: Page) {
      if (stopped) return;
      memberWatch = value;
      stopTail?.();
      tailWatch = tail = undefined;
      if (value.size === CAP) {
        const source = sdk.query(membership, sdk.startAfter(value.docs[CAP - 2]));
        tail = source;
        stopTail = sdk.onSnapshot(source, metadata, (page: Page) => {
          if (tail === source) { tailWatch = page; refresh(); }
        }, (error: { code?: string }) => { if (tail === source) watchError(error); });
      }
      refresh();
    }
    off.push(() => { tail = undefined; stopTail?.(); }, sdk.onSnapshot(gameRef, metadata, (value: Doc) => { gameWatch = value; refresh(); }, watchError),
      sdk.onSnapshot(configRef, metadata, (value: Doc) => { configWatch = value; refresh(); }, watchError),
      sdk.onSnapshot(authority, metadata, (value: Page) => { authorityWatch = value; refresh(); }, watchError),
      sdk.onSnapshot(head, metadata, (value: Page) => { headWatch = value; refresh(); }, watchError),
      sdk.onSnapshot(membership, metadata, watchMembers, watchError),
      sdk.onSnapshot(resets, metadata, (value: Page) => { resetWatch = value; refresh(); }, watchError));
  }
  async function sample(version: number) {
    const current = () => !stopped && version === generation;
    function check() {
      insist(current());
      try {
        assertPacketSession(session, true, true);
        insist(legacyAuth.currentUser === session.sdk);
      } catch (error) { refuse(); throw error; }
      insist(navigator.onLine !== false);
    }
    const step = async <T,>(start: () => Promise<T>) => {
      check();
      const result = await start();
      check();
      return result;
    };
    try {
      const [gameSnap, configSnap] = await step(() => Promise.all([
        sdk.getDocFromServer(gameRef), sdk.getDocFromServer(configRef)
      ]));
      if ((clean(gameSnap.metadata) && !gameSnap.exists()) || (clean(configSnap.metadata) && !configSnap.exists())) return refuse();
      const game = exactDoc(gameSnap, gameRef), config = exactDoc(configSnap, configRef);
      if (game.statTrackerConfigId !== scope.configId || !eligibleStandardBaseballGame(scope.gameId, game, scope.sport, config.baseType) ||
        (game.teamId != null && game.teamId !== scope.teamId) || (game.id != null && game.id !== scope.gameId) ||
        (config.id != null && config.id !== scope.configId) || (config.teamId != null && config.teamId !== scope.teamId)) return refuse();
      const grant = await step(() => exactCount(authority));
      if (grant !== 0 && grant !== 1) return refuse();
      if (!off.length) {
        if (!admitted) { admitted = true; deliver({ kind: 'checking' }); }
        listen();
        return;
      }
      if (!gameWatch || !configWatch || !headWatch || !resetWatch || !memberWatch || !authorityWatch) return;
      exactDoc(gameWatch, gameRef);
      exactDoc(configWatch, configRef);
      insist(sdk.snapshotEqual(gameSnap, gameWatch) && sdk.snapshotEqual(configSnap, configWatch));
      insist(exactPage(authorityWatch, authority, statsPath, 1).length === grant);
      const [headSnap, memberSnap, resetSnap] = await step(() => Promise.all([
        sdk.getDocsFromServer(head), sdk.getDocsFromServer(membership), sdk.getDocsFromServer(resets)
      ]));
      const reconcile = (server: Page, watch: Page, source: Source) => {
        const docs = exactPage(server, source, path), watched = exactPage(watch, source, path);
        // QuerySnapshot equality includes the SDK's delivery history. Compare
        // the ordered documents, not the listener's change set against a get.
        insist(docs.length === watched.length && docs.every((d, i) => sdk.snapshotEqual(d, watched[i])));
        return docs;
      };
      const docs = reconcile(headSnap, headWatch, head), members = reconcile(memberSnap, memberWatch, membership);
      const markers = reconcile(resetSnap, resetWatch, resets).map(evidenceRow);
      const rows = docs.map(evidenceRow);
      insist(rows.every((row, i) => i === 0 || compareBaseballEvidence(rows[i - 1], row) > 0));
      insist(markers.length < CAP);
      if (rows.length < CAP) {
        insist(rows.length === members.length && docs.every(d => members.some(m => sdk.snapshotEqual(d, m))));
      } else {
        // createdAt ordering omits sparse rows. Prove complete ID coverage with two
        // bounded ranges; neither count may saturate, even under a local delete.
        insist(members.length === CAP);
        const pivot = members[CAP - 2];
        const left = sdk.query(membership, sdk.endAt(pivot));
        if (!tail || !tailWatch) return;
        const right = tail;
        const [tailSnap, before, after] = await step(() => Promise.all([
          sdk.getDocsFromServer(right), exactCount(left), exactCount(right)
        ]));
        const end = reconcile(tailSnap, tailWatch, right);
        insist(before === CAP - 1 && end.length < CAP && after === end.length);
        const all = [...members.slice(0, CAP - 1), ...end];
        insist(all.every(d => d.data()?.createdAt instanceof sdk.Timestamp));
        insist([...members, ...docs].every(d => all.some(m => m.id === d.id && m.data()?.createdAt.isEqual(d.data()?.createdAt))));
      }
      const counts = await step(() => Promise.all([exactCount(membership), exactCount(resets)]));
      insist(counts[0] === members.length && counts[1] === markers.length);
      if (game.liveResetAt != null && typeof game.liveResetAt !== 'number') insist(game.liveResetAt instanceof sdk.Timestamp);
      if (game.liveResetEventId != null && game.liveResetEventId !== '') {
        insist(safeId(game.liveResetEventId));
        const ref = sdk.doc(legacyDb, path, game.liveResetEventId as string);
        const snap = await step(() => sdk.getDocFromServer(ref));
        exactDoc(snap, ref);
        insist(resetSnap.docs.some((d: Doc) => sdk.snapshotEqual(d, snap)));
      }
      const preview = evaluateBaseballSituation(game, rows, markers);
      if (preview.kind === 'confirmed') {
        const length = rows.indexOf(preview.row) + 1;
        insist(length < CAP);
        const prefix = sdk.query(live, ...order, sdk.endAt(docs[length - 1]), sdk.limit(CAP));
        insist(await step(() => exactCount(prefix)) === length);
        if (retireUnseen) { retired = preview; retireUnseen = false; }
        if (retired?.epoch === preview.epoch && compareBaseballEvidence(preview.row, retired.row) <= 0) return;
        last = preview;
      }
      // Grants may change without modifying any document in the live feed.
      const stillGranted = await step(() => exactCount(authority));
      if (stillGranted !== 0 && stillGranted !== 1) return refuse();
      // Only a complete, reconciled page can prove there was no play to retire.
      verifiedNoCandidate = preview.kind === 'unavailable' && rows.length < CAP && !findBaseballEvidenceCandidate(rows)
        ? { head: headWatch, members: memberWatch } : undefined;
      if (verifiedNoCandidate) retireUnseen = false;
      presented = true;
      deliver(preview);
    } catch (error) {
      if (current()) watchErrorCode(error);
    }
  }
  function watchErrorCode(error: unknown) {
    const code = (error as { code?: string })?.code;
    if (code === 'permission-denied' || code === 'unauthenticated') refuse();
    else if (!stopped && admitted) { presented = true; deliver({ kind: 'unknown-epoch' }); }
  }
  function deadline() {
    if (admitted) presented = true;
    refresh();
    expiry = setTimeout(deadline, DEADLINE);
  }
  sessionCleanup.push(onAuthStateChanged(legacyAuth, (user: unknown) => { if (user !== session.sdk) refuse(); }));
  window.addEventListener('online', refresh);
  window.addEventListener('offline', refresh);
  document.addEventListener('visibilitychange', refresh);
  queued = setTimeout(() => { void sample(generation); }, 0);
  expiry = setTimeout(deadline, DEADLINE);
  return { stop, retire() {
    retired = last;
    // Also retire the newest relevant evidence already delivered by the SDK
    // if its server cross-check was still pending at the tap.
    if (headWatch && gameWatch && resetWatch) {
      try {
        const game = exactDoc(gameWatch, gameRef);
        const rows = exactPage(headWatch, head, path).map(evidenceRow);
        const observed = evaluateBaseballSituation(game, rows, exactPage(resetWatch, resets, path).map(evidenceRow));
        const row = findBaseballEvidenceCandidate(rows);
        if (row && observed.kind !== 'unknown-epoch' &&
            (!retired || retired.epoch !== observed.epoch || compareBaseballEvidence(row, retired.row) > 0)) {
          retired = { epoch: observed.epoch, row };
        }
      } catch { /* A dirty local snapshot is not an admissible baseline. */ }
    }
    const noCandidate = verifiedNoCandidate && verifiedNoCandidate.head === headWatch &&
      verifiedNoCandidate.members === memberWatch;
    retireUnseen = !retired && !noCandidate;
    refresh();
  } };
}
