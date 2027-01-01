// Import-only simulator. d1-input is a protected, synthetic observation, not a
// writer contract. No inferred membership, policy history or operational target.
import { Firestore, FieldPath, Timestamp } from 'firebase-admin/firestore';
import { Timestamp as WebTimestamp } from 'firebase/firestore';
import { hash } from 'node:crypto';
import { isDeepStrictEqual as same } from 'node:util';
import { getLiveStatsEpoch, liveStatsMatchEpoch } from '../js/live-aggregate-stats.js';
import { resolveGameReplayPlaybackSource } from '../js/game-replay-video.js';
import { createOverlayState, filterOverlayReplayStreams, formatOverlayClock, normalizeOverlayEvent, reconcileOverlayLiveEvents } from '../js/live-game-overlay-model.js';
import { normalizeLiveEventScores } from '../js/live-event-score-orientation.js';
import { buildReplaySessionState } from '../js/live-game-replay.js';
import * as stateTools from '../js/live-game-state.js';
import { playerActions } from '../js/player-replay.js';
import { loadReplayActionSource } from '../js/replay-action-source.js';
import { isTrackedReplayScore } from '../js/live-game-overlay-actions.js';
import { getSportPeriodLabels } from '../js/live-sport-config.js';
import { buildFinishEventDocumentId } from '../js/track-finish.js';
import { getTeamScorePair } from '../functions/score-orientation-core.cjs';
import { resolveStandardStatPolicy, classifyStandardStat } from '../functions/standard-stat-visibility.cjs';
import { projectStandardEvent, projectStandardTotals, projectStandardOpponents,
    projectStandardReplay } from '../functions/standard-stat-projector.cjs';

const check = ok => { if (!ok) throw new Error('Incomplete observation'); };
const id = s => typeof s === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(s) &&
    !['constructor', 'prototype', '__proto__'].includes(s) && !/^__.*__$/.test(s);
const record = v => v != null && Object.getPrototypeOf(v) === Object.prototype;
const digest = v => hash('sha256', JSON.stringify(v, (_, x) => record(x)
    ? Object.fromEntries(Object.keys(x).sort().map(k => [k, x[k]])) : x));
const time = t => ({ seconds: t.seconds, nanoseconds: t.nanoseconds });
const version = d => ({ path: d.ref.path, createTime: time(d.createTime), updateTime: time(d.updateTime) });
const before = (a, b) => a.seconds < b.seconds || (a.seconds === b.seconds && a.nanoseconds < b.nanoseconds);
const recaps = ['summary', 'publicSummary', 'gameSummary', 'aiRecap', 'gameRecap', 'recap'];
const metadata = new Set(('id name number photoUrl playerId playerName playerNumber stats createdAt updatedAt ' +
    'liveStatsVersion liveStatsEpoch participated participationStatus participationSource didNotPlay finishId').split(' '));

function metrics(raw) {
    check(!Object.hasOwn(raw, 'stats') || record(raw.stats));
    return [...Object.entries(raw).filter(([key]) => !metadata.has(key)), ...Object.entries(raw.stats || {})];
}

// Admin Timestamp.toMillis truncates fractions; the web reader does not.
function webEventTimes(row) {
    const event = { ...row };
    for (const key of ['createdAt', 'clientCreatedAt', 'timestamp', 'liveResetAt']) {
        const value = event[key];
        if (Number.isInteger(value?.seconds) && Number.isInteger(value.nanoseconds) &&
            typeof value.toMillis === 'function') {
            event[key] = new WebTimestamp(value.seconds, value.nanoseconds);
        }
    }
    return event;
}

// Only certify reset evidence that both persisted-data readers interpret alike.
function verifyResetScope(game, resetEpoch) {
    const { liveResetEventId, liveResetAt } = game;
    check(liveResetEventId == null || (typeof liveResetEventId === 'string' && liveResetEventId.trim() !== ''));
    if (liveResetAt != null) {
        check(typeof liveResetAt === 'number' || typeof liveResetAt === 'string' ||
            liveResetAt instanceof Date || liveResetAt instanceof Timestamp || liveResetAt instanceof WebTimestamp);
        // Validate an explicitly supplied timestamp even when the ID takes precedence.
        check(getLiveStatsEpoch({ liveResetAt }) !== '');
    }
    check(resetEpoch === getLiveStatsEpoch(game) && resetEpoch === getLiveStatsEpoch(webEventTimes(game)));
}

// Compare the source as read, not a second projection of the candidate.
function replayFields(row, live, game) {
    const event = live ? normalizeOverlayEvent(webEventTimes(row)) : row;
    const clock = event.gameTime || event.clock ||
        (Number.isFinite(event.gameClockMs) ? formatOverlayClock(event.gameClockMs) : '');
    const scores = live ? normalizeLiveEventScores(game, event) : event;
    return [event.period || '', String(clock).replace(/^0+(?=\d)/, ''), event.gameClockMs,
        scores.homeScore, scores.awayScore, event.manualScoreSide,
        ...(live ? [event.createdAtMs, event.serverCreatedAtMs] : [])];
}

// The adapter supplies complete physical rows in reader order. Its protected
// manifest has one versioned decision per source, including obsolete tails.
export function projectHistory({ rows, manifest: m, policy, config }) {
    const { teamId, gameId, instanceId, resetEpoch, generation, finish } = m;
    const game = rows[0].raw, scope = { teamId, gameId, instanceId, resetEpoch, complete: true };
    check(m.complete === true && [teamId, gameId, instanceId, generation].every(id) &&
        teamId === policy.teamId && gameId === policy.gameId && policy.status !== 'unavailable' &&
        same(m.configVersion, policy.configVersion ?? null) && same(rows[0].version, policy.gameVersion));
    verifyResetScope(game, resetEpoch);
    for (const key of ['standardInstanceId', 'instanceId']) {
        if (Object.hasOwn(game, key)) check(game[key] === instanceId);
    }
    if (Object.hasOwn(game, 'finishManifest')) check(same(game.finishManifest, finish));
    if (finish) {
        check(record(finish) && finish.committed === true && id(finish.id));
        if (Object.hasOwn(finish, 'instanceId')) check(finish.instanceId === instanceId);
        for (const [key, field] of [['resetId', 'liveResetEventId'], ['resetAt', 'liveResetAt']]) {
            // Even if the ID matches, explicit reset time evidence must agree.
            if (Object.hasOwn(finish, key)) check(same(finish[key], game[field] ?? null));
        }
    }
    check(policy.status === 'configured' ? record(config?.raw) && same(config.version, policy.configVersion) : !config);
    const trackerConfig = config?.raw;
    const label = v => typeof v === 'string' && v.trim().length > 0;
    const periodList = v => v == null || (Array.isArray(v) &&
        v.every(p => label(p) || (record(p) && label(p.label))));
    check((trackerConfig?.scoringColumn == null || typeof trackerConfig.scoringColumn === 'string') &&
        periodList(trackerConfig?.periods) && periodList(game.periods));
    const periods = getSportPeriodLabels({ game, config: trackerConfig });
    const playback = m.replay || game.replayAlignment ? resolveGameReplayPlaybackSource(game) : null;
    for (const sourceKind of ['finalized', 'live']) {
        const media = m.replay?.[sourceKind];
        if (game.replayAlignment?.sourceKind === sourceKind) {
            check(media && same(media.proof?.alignment, game.replayAlignment));
        }
        if (media) check(playback.state === 'playable' && playback.provider === 'youtube' &&
            playback.videoId === media.recording?.videoId);
    }
    const proof = new Map(m.sources.map(s => [s.version.path, s]));
    check(rows.length === proof.size && proof.size === m.sources.length);
    const views = new Map(), approved = { plays: [], live: [] }, patch = {}, privateStats = new Map(), events = { finalized: [], live: [] };
    let ambiguous = 0, skipped = 0, opponents, legacy, tagged = 0;
    const issue = () => { ambiguous++; };
    check(new Set(rows.map(r => r.version.path)).size === rows.length);
    const current = rows.filter(({ kind, rowId, version, raw }) => {
        const s = proof.get(version.path);
        const path = policy.gameVersion.path + (kind === 'game' ? '' : '/' + kind + '/' + rowId);
        check(id(rowId) && same(s?.version, version) && path === version.path && record(raw));
        if (['obsolete', 'deleted'].includes(s.membership) && kind !== 'game') {
            skipped++;
            return false;
        }
        check((s.membership === 'current' || (s.membership === 'void' && ['events', 'liveEvents'].includes(kind))) &&
            !before(version.createTime, policy.gameVersion.createTime));
        if (kind !== 'game' && raw.instanceId !== undefined) check(raw.instanceId === instanceId);
        if (raw.finishId !== undefined || (kind === 'events' && finish && rowId.startsWith('finish-log-'))) {
            check(finish?.committed === true && id(finish.id) && raw.finishId === finish.id);
            if (kind === 'events') {
                check(rowId === buildFinishEventDocumentId(Number(rowId.slice(11)) - 1) &&
                    Number(rowId.slice(11)) <= finish.count && Number(rowId.slice(11)) > 0);
                tagged++;
            }
        }
        if (s.membership === 'void') {
            skipped++;
            return false;
        }
        if (['aggregatedStats', 'privatePlayerStats', 'teamStats', 'trackerStaff'].includes(kind)) check(liveStatsMatchEpoch(raw, game));
        if (kind === 'privatePlayerStats' || kind === 'teamStats') {
            const values = metrics(raw);
            check(values.every(([, v]) => Number.isFinite(v)));
            const stats = Object.fromEntries(values);
            check(values.every(([key, value]) => stats[key] === value));
            if (kind === 'teamStats') check(rowId === 'team');
            else privateStats.set(rowId, stats);
            return false;
        }
        return true;
    });
    if (m.roster != null) check(Array.isArray(m.roster) && m.roster.every(id));
    if (finish) check(finish.count === tagged);
    for (const { raw, version, kind, rowId } of current) {
        const s = proof.get(version.path), bindings = new Map();
        const context = { ...scope, policy, kind, rowId, version, membership: 'current', bindings,
            roster: new Set(m.roster || []), producer: s.producer, periods, scoringKeys: [] };
        const sourceKind = kind === 'liveEvents' ? 'live' : 'finalized';
        const teamScore = event => isTrackedReplayScore(event, teamId, trackerConfig, { sourceKind });
        // Tracker capture applies to either side. Replay source selection is team-only.
        const captureScore = event => teamScore({ ...event, isOpponent: false });
        function inspect(playerId, side, entries) {
            const map = new Map(), seen = new Map();
            bindings.set(playerId, map);
            for (const [key, value] of entries) {
                const matches = s.bindings.filter(b => b.key === key && b.identity.playerId === playerId);
                const b = matches[0], identity = { teamId, gameId, instanceId, resetEpoch, playerId, side,
                    kind, rowId, metricId: b?.metricId };
                if (!id(playerId) || !Number.isFinite(value) || matches.length !== 1 || !id(b.metricId) ||
                    !same(identity, b.identity) || !same(version, b.version) || b.status !== 'historical-complete') {
                    issue();
                    continue;
                }
                const stats = side === 'team' && privateStats.get(playerId);
                const companion = stats ? { identity, stats } : null;
                check(!b.privatePlayerStats || same(b.privatePlayerStats, companion));
                const source = { ...b, privatePlayerStats: companion };
                const result = classifyStandardStat(policy, source, key);
                if (result.decision === 'unknown' || (result.key && seen.has(result.key) && seen.get(result.key) !== value)) issue();
                if (result.key) {
                    seen.set(result.key, value);
                    // Reader scoring uses the physical key, while the projector
                    // checks the approved canonical key. Do not promote aliases
                    // the reader treats as non-scoring.
                    if (raw.type === 'stat' && captureScore(raw)) context.scoringKeys.push(result.key);
                }
                map.set(key, source);
            }
        }
        if (kind === 'game' || kind === 'trackerStaff') {
            if (kind === 'game' && !Object.hasOwn(raw, 'opponentStats')) continue;
            if (kind === 'trackerStaff') check(rowId === 'opponents' && m.opponentSource === 'staff');
            check(record(raw.opponentStats));
            for (const [p, value] of Object.entries(raw.opponentStats)) {
                check(id(p) && record(value));
                inspect(p, 'opponent', metrics(value));
            }
            const result = projectStandardOpponents(raw, context);
            check(result.status === 'row');
            if (kind === 'game') legacy = result.data;
            if (kind === 'trackerStaff' || !opponents) opponents = result.data;
        } else if (kind === 'aggregatedStats') {
            inspect(rowId, 'team', metrics(raw));
            const result = projectStandardTotals(raw, context);
            check(result.status === 'row');
            if (['participated', 'didNotPlay', 'participationStatus'].some(k => k in raw) &&
                result.data.participated === undefined) issue();
            views.set('totals/' + rowId, result.data);
        } else {
            check(kind === 'events' || kind === 'liveEvents');
            const live = kind === 'liveEvents', stat = ['stat', 'goal'].includes(raw.type);
            const clean = { ...raw, text: undefined, description: undefined, correctionKind: s.correctionKind };
            if (stat && ![raw.void, raw.voided].includes(true) && raw.status !== 'void') inspect(raw.playerId, raw.isOpponent ? 'opponent' : 'team', [[raw.statKey, raw.value]]);
            const result = projectStandardEvent(clean, context);
            check(result.status !== 'incomplete');
            if (result.data) {
                const candidate = result.data;
                if (!same(replayFields({ id: rowId, ...raw }, live, game),
                    replayFields({ id: rowId, ...candidate }, live, game)) ||
                    teamScore(raw) !== teamScore(candidate)) issue();
                if (raw.type === 'stat' && raw.videoTimestampCaptureActive === true &&
                    Number.isFinite(raw.streamRelativeTimestampMs) && raw.streamRelativeTimestampMs >= 0 &&
                    captureScore(raw) && (!captureScore(candidate) || candidate.videoTimestampCaptureActive !== true ||
                        candidate.streamRelativeTimestampMs !== raw.streamRelativeTimestampMs)) issue();
                check((live ? candidate.createdAt : candidate.timestamp) !== undefined);
                const collection = live ? 'live' : 'plays';
                if (Object.hasOwn(raw, 'id') && raw.id !== rowId) issue();
                views.set(collection + '/' + rowId, candidate);
                approved[collection].push({ ...raw, id: rowId });
            } else {
                skipped++;
                if (raw.void !== true && raw.voided !== true && raw.status !== 'void' &&
                    !['note', 'undo', 'log_remove', 'void'].includes(raw.type) &&
                    !result.evidence?.some(e => e.decision === 'private')) issue();
            }
            events[live ? 'live' : 'finalized'].push({ raw: clean, context });
        }
    }
    if (m.opponentSource === 'removed') opponents = {};
    else if (m.opponentSource === 'staff') check(current.some(r => r.kind === 'trackerStaff'));
    else if (opponents) check(m.opponentSource === 'legacy');
    if (opponents) views.set('opponents/opponents', opponents);
    // Cleanup may retain an approved legacy value, never add a staff-only
    // correction to the legacy field or undo a confirmed removal.
    if (legacy) {
        const retained = Object.fromEntries(Object.entries(legacy).map(([p, stats]) => [p,
            Object.fromEntries(Object.entries(stats).filter(([key, value]) => opponents[p]?.[key] === value))
        ]).filter(([, stats]) => Object.keys(stats).length));
        if (!same(game.opponentStats, retained)) patch.opponentStats = retained;
    }
    for (const key of recaps) {
        if (game[key] == null || game[key] === '') continue;
        const origin = m.recaps?.[key];
        if (origin === 'personal' && typeof game[key] === 'string') continue;
        const { teamScore, opponentScore } = getTeamScorePair(game);
        if (origin !== 'generated' || typeof game[key] !== 'string' ||
            ![teamScore, opponentScore].every(Number.isFinite)) issue();
        else if (game[key] !== teamScore + '-' + opponentScore) patch[key] = teamScore + '-' + opponentScore;
    }
    for (const [sourceKind, list] of Object.entries(events)) {
        const media = m.replay?.[sourceKind];
        const context = { ...media?.recording, ...scope, game, sourceKind };
        const { events: actions, actionRev, alignment } = projectStandardReplay(list, context, media?.proof);
        const capped = sourceKind === 'finalized' && rows.filter(r => r.kind === 'events').length >= 200;
        if (capped || (media && !alignment)) issue();
        if (capped) continue;
        if (actionRev) views.set('replay/' + sourceKind, { ids: actions.map(a => a.id), actionRev, alignment });
    }
    if (game.replayAlignment && !Object.hasOwn(events, game.replayAlignment.sourceKind)) issue();
    return { views, approved, patch, ambiguous, skipped };
}

const replayOrders = { plays: ['timestamp', 'desc'], live: ['createdAt', 'asc'] };

function overlayTimeline(rows, game, teamId, gameId) {
    const epoch = filterOverlayReplayStreams({ replayEvents: rows, fallbackResetAt: game.liveResetAt });
    const session = buildReplaySessionState({ teamId, gameId, game, replayEvents: epoch.replayEvents });
    const state = createOverlayState({ team: {}, game: { ...game, liveResetAt: null } });
    reconcileOverlayLiveEvents(state, session.replayEvents, stateTools);
    return [...state.events].reverse();
}

// Run the same readers over approved originals and actual staged reads. Raw
// private prose is not an equality target; effects on action selection are.
async function verifyReplayReadback({ original, staged, views, game, teamId, gameId, config, roster }) {
    game = { ...webEventTimes(game), id: gameId };
    const configs = config ? [{ ...config, id: game.statTrackerConfigId }] : [];
    const readerConfig = stateTools.resolveLiveStatConfig({ configs, game }) || game.statConfig;
    const readers = [original, staged].map(rows => {
        const live = rows.live.map(webEventTimes), plays = rows.plays.map(webEventTimes);
        return {
            plays,
            liveEvents: overlayTimeline(live, game, teamId, gameId),
            database: { getGameEvents: async () => plays, getLiveEvents: async () => live }
        };
    });
    for (const kind of Object.keys(replayOrders)) {
        check(same(staged[kind].map(row => row.id), original[kind].map(row => row.id)));
        // Force both branches so the normal team-score fallback cannot hide a
        // difference in either. Compare exact reader times, not projected times.
        const sourceKind = kind === 'live' ? 'live' : 'finalized';
        const [before, after] = await Promise.all(readers.map(({ liveEvents, database }) => loadReplayActionSource({
            teamId, gameId, config: readerConfig, liveEvents: kind === 'live' ? liveEvents : [], database,
            game: { ...game, replayAlignment: { sourceKind } }
        })));
        const expected = views.get('replay/' + sourceKind);
        if (expected) check(after.sourceKind === sourceKind && after.actionRev === expected.actionRev &&
            same(after.events.map(row => row.id), expected.ids));
        else check(!after.events.length);
        // Keep recorded timing independent of present-day score selection.
        const recordedOffset = e => e.videoTimestampCaptureActive === true &&
            Number.isFinite(e.streamRelativeTimestampMs) && e.streamRelativeTimestampMs >= 0
            ? e.streamRelativeTimestampMs : null;
        const semantics = ({ sourceKind, truncated, events, scores }) => [sourceKind, truncated,
            events.map(e => [e.id, e.type, e.createdAtMs, e.serverCreatedAtMs, e.gameClockMs, e.period,
                e.homeScore, e.awayScore, e.manualScoreSide, recordedOffset(e)]),
            scores.map(e => e.id)];
        if (!same(semantics(before), semantics(after))) return false;
        if (game.replayAlignment?.sourceKind === sourceKind &&
            (before.actionRev !== game.replayAlignment.eventListRevision || before.actionRev !== after.actionRev)) return false;
    }

    // Run combined reconciliation, including its natural source selection
    // and one-to-one matching of Finish copies, at each approved player.
    const playerIds = new Set([...roster, ...original.live.map(e => e.playerId), ...original.plays.map(e => e.playerId)].filter(id));
    for (const playerId of playerIds) {
        const actions = async ({ plays, database }) => (await playerActions(
            { teamId, game, configs, playerId, finalized: plays },
            { database, authorize: async () => ({ hasVideo: false }) }
        )).map(e => [e.id, e.highlightRole, e.period || '', String(e.gameTime).replace(/^0+(?=\d)/, '')]);
        const [before, after] = await Promise.all(readers.map(actions));
        if (!same(before, after)) return false;
    }
    return true;
}

// Reject lossy SDK decodes before creating or accepting an archive. Compare
// the wire types, not two decoded JS numbers. Unsupported SDKs fail closed.
function exact(value, wire) {
    if (record(value)) {
        const fields = wire.mapValue.fields;
        check(Object.keys(fields).length === Object.keys(value).length);
        for (const k of Object.keys(fields)) exact(value[k], fields[k]);
    } else if (Array.isArray(value)) {
        check(value.length === wire.arrayValue.values.length);
        value.forEach((v, i) => exact(v, wire.arrayValue.values[i]));
    } else if (typeof value === 'number') {
        check(Number.isFinite(value) && (Number.isSafeInteger(value) && !Object.is(value, -0)
            ? wire.integerValue === String(value) : Object.is(wire.doubleValue, value)));
    } else if (value === null) check(wire.nullValue === 'NULL_VALUE');
    else if (typeof value === 'string') check(wire.stringValue === value);
    else if (typeof value === 'boolean') check(wire.booleanValue === value);
    else check(String(value.seconds) === wire.timestampValue.seconds && value.nanoseconds === wire.timestampValue.nanos);
}
function data(d, fields) {
    if (!d.exists) return;
    const raw = d.data(), wire = d.toDocumentProto().fields;
    if (!fields) exact(raw, { mapValue: { fields: wire } });
    else for (const k of fields) if (Object.hasOwn(wire, k)) exact(raw[k], wire[k]);
    return raw;
}
const mutable = [...recaps, 'opponentStats'];
const gameFields = [...mutable, 'summaryUpdatedAt', 'summaryUpdatedBy', 'notes', 'createdAt', 'createdBy', 'completedAt', 'completedBy', 'updatedAt', 'updatedBy',
    'homeScore', 'awayScore', 'liveResetAt', 'liveResetEventId', 'replayAlignment', 'replayVideo',
    'standardInstanceId', 'instanceId', 'finishManifest'];
const select = raw => Object.fromEntries(gameFields.filter(k => Object.hasOwn(raw, k)).map(k => [k, raw[k]]));
const counts = () => ({ scanned: 0, events: 0, liveEvents: 0, aggregatedStats: 0,
    privatePlayerStats: 0, teamStats: 0, trackerStaff: 0, opponentMaps: 0, recaps: 0,
    unconfigured: 0, resets: 0, prose: 0, undoData: 0, copied: 0, verified: 0, skipped: 0, ambiguous: 0,
    retry: 0, drift: 0, scrubbed: 0, blocked: 0, code: 0 });

// Each local phase fits ONE snapshot. The full scan is independent of the
// page cursor; reader-ordered queries must account for the very same versions.
async function scan(tx, options, phase, previous) {
    const { db, projectId, databaseId, runId, backupId, fenceId } = options;
    const result = counts(), writes = [], observed = [], name = 'd1-' + runId;
    let budget = 3000;
    async function get(query) {
        const snap = await tx.get(query);
        budget -= snap.size || 1;
        check(budget >= 0);
        return snap;
    }
    async function list(ref, order) {
        const docs = [], field = FieldPath.documentId();
        let query = ref.orderBy(field);
        for (;;) {
            const page = await get(query.limit(32));
            check(page.size === page.docs.length && docs.length + page.size <= 400);
            docs.push(...page.docs);
            if (page.size < 32) break;
            query = ref.orderBy(field).startAfter(docs.at(-1));
        }
        const other = (await get((order ? ref.orderBy(...order) : ref).limit(401))).docs;
        if (!order) check(same(docs.map(version), other.map(version)));
        const set = items => items.map(d => digest(version(d))).sort();
        check(same(set(docs), set(other)) && new Set(set(docs)).size === docs.length);
        return order ? other : docs;
    }
    const games = await list(db.collectionGroup('games'));
    const orphaned = new Set((await list(db.collectionGroup('trackerPolicy')))
        .filter(d => d.id === name).map(d => d.ref.parent.parent.path));
    for (const game of games) {
        const root = game.ref.path, [, teamId,, gameId] = root.split('/'), g = game.data();
        if (!/^teams\/[^/]+\/games\/[^/]+$/.test(root) || /^(shared_|sharedh_|shared::)/.test(gameId) ||
            g.trackingEngine === 'diamond-v2' || g.isSharedGame || g.sharedGamePath || g._sharedGamePath ||
            g.sharedGameId || g.isMirror || g.isPractice || g.type === 'practice' || g.isVirtual ||
            (g.sharedScheduleSourceTeamId != null && g.sharedScheduleSourceTeamId !== teamId)) continue;
        result.scanned++;
        orphaned.delete(root);
        const ref = suffix => db.doc(root + '/' + suffix);
        const cp = ref('trackerPolicy/' + name), dest = root + '/trackerViews/' + name + '/';
        const checkpoint = await get(cp), old = data(checkpoint);
        const input = await get(ref('trackerPolicy/d1-input'));
        const manifest = data(input), head = data(await get(ref('trackerView/current')));
        check(!head && (!old || (old.runId === runId && old.projectId === projectId &&
            old.databaseId === databaseId && old.teamId === teamId && old.gameId === gameId)));
        let config;
        const policy = await resolveStandardStatPolicy({ teamId, gameId, readDocument: async path => {
            if (path === root) return game;
            const snapshot = await get(db.doc(path));
            if (snapshot.exists) config = { raw: data(snapshot), version: version(snapshot) };
            return snapshot;
        } });
        const cleaned = old?.phase === 'scrubbed' && game.updateTime.isEqual(checkpoint.updateTime)
            && same(manifest?.sources?.find(s => s.version.path === root)?.version, old.original);
        const original = cleaned ? old.original : version(game);
        const rows = [{ kind: 'game', rowId: gameId, version: original, raw: data(game, gameFields) }];
        for (const kind of ['events', 'liveEvents', 'aggregatedStats', 'privatePlayerStats', 'teamStats', 'trackerStaff']) {
            const order = kind === 'events' ? ['timestamp', 'desc'] : kind === 'liveEvents' ? ['createdAt', 'asc'] : null;
            for (const d of await list(game.ref.collection(kind), order)) {
                rows.push({ kind, rowId: d.id, version: version(d), raw: data(d) });
            }
        }
        // Count the original containers even when no protected binding
        // exists or a later decision deliberately omits a row.
        if (policy.status === 'unconfigured') result.unconfigured++;
        if (getLiveStatsEpoch(g)) result.resets++;
        result.recaps += recaps.filter(k => Object.hasOwn(g, k)).length;
        for (const { kind, raw } of rows) {
            if (kind !== 'game') result[kind]++;
            if (Object.hasOwn(raw, 'opponentStats')) result.opponentMaps++;
            if (Object.hasOwn(raw, 'undoData')) result.undoData++;
            if ('text' in raw || 'description' in raw) result.prose++;
        }
        const archives = [], missing = [];
        for (const row of rows) {
            const doc = cp.collection('archives').doc(digest(row.version)), snapshot = await get(doc);
            const saved = data(snapshot);
            if (cleaned && row.kind === 'game') {
                check(same(select(g), { ...saved.source, ...old.patch }) && same(original.createTime, time(game.createTime)));
                row.raw = { ...g, ...saved.source };
                policy.gameVersion = original;
            }
            const source = row.kind === 'game' ? select(row.raw) : row.raw;
            const expected = { version: row.version, source };
            if (!saved) missing.push(() => tx.create(doc, expected));
            else {
                check(same(saved, expected));
                archives.push(version(snapshot));
            }
        }
        const revision = digest([original, policy.configVersion, rows.map(r => r.version), input.exists && version(input)]);
        observed.push(revision);
        let plan;
        try {
            plan = projectHistory({ rows, manifest, policy, config });
        } catch {
            result.ambiguous++;
            result.blocked++;
            continue;
        }
        const { views, approved, patch, ambiguous, skipped } = plan;
        result.ambiguous += ambiguous;
        result.skipped += skipped;
        if (ambiguous) result.blocked++;
        if (phase === 'inventory' || ambiguous) continue;
        if (phase === 'copy') {
            if (old?.revision === revision) check(!missing.length);
            writes.push(...missing);
            result.copied += missing.length;
        }
        const actual = new Map(), targets = [];
        for (const kind of ['plays', 'live', 'totals', 'opponents', 'replay']) {
            for (const d of await list(db.collection(dest + kind))) {
                actual.set(kind + '/' + d.id, data(d));
                targets.push(version(d));
            }
        }
        const fingerprint = map => digest(Object.fromEntries(map));
        const state = { projectId, databaseId, runId, teamId, gameId, instanceId: manifest.instanceId,
            generation: manifest.generation, resetEpoch: manifest.resetEpoch, revision };
        const base = { ...state, original, outputs: fingerprint(views) };
        const verified = { ...base, phase: 'verified', readback: digest(archives), targets: digest(targets) };
        // Only rows from our atomic copy may be replaced. A same-value
        // recreation still has a different update time.
        if (old?.phase === 'copied') {
            check(old.retained === digest(targets.filter(v => !same(v.updateTime, time(checkpoint.updateTime)))));
        } else if (old) {
            check(['verified', 'scrubbed'].includes(old.phase) && old.targets === verified.targets);
        }
        if (phase === 'copy' && old?.revision !== revision) {
            check(!cleaned);
            check(old ? old.outputs === fingerprint(actual) : !actual.size);
            const retained = targets.filter(v => {
                const key = v.path.slice(dest.length);
                return same(views.get(key), actual.get(key));
            });
            for (const [key, value] of views) {
                if (!same(value, actual.get(key))) writes.push(() => tx.set(db.doc(dest + key), value));
            }
            for (const key of actual.keys()) if (!views.has(key)) writes.push(() => tx.delete(db.doc(dest + key)));
            writes.push(() => tx.set(cp, { ...base, phase: 'copied', retained: digest(retained) }));
            continue;
        }
        check(!missing.length && same(views, actual));
        const staged = {};
        for (const [kind, order] of Object.entries(replayOrders)) {
            const snapshot = await get(db.collection(dest + kind).orderBy(...order).limit(401));
            staged[kind] = snapshot.docs.map(d => ({ ...data(d), id: d.id }));
        }
        if (!await verifyReplayReadback({ original: approved, staged, views, game: rows[0].raw,
            teamId, gameId, config: config?.raw, roster: manifest.roster ?? [] })) {
            result.ambiguous++;
            result.blocked++;
            continue;
        }
        if (['copy', 'verify'].includes(phase) && same(old, { ...base, phase: 'copied', retained: old?.retained })) {
            if (phase === 'verify') writes.push(() => tx.set(cp, verified));
            continue;
        }
        check(same(old, cleaned ? { ...verified, phase: 'scrubbed', patch } : verified));
        result.verified++;
        if (options.mode === 'cleanup') {
            for (const kind of ['backup', 'restore', 'release', 'authorization', 'fence']) {
                const proof = await get(cp.collection('receipts').doc(kind));
                const receipt = data(proof), expires = receipt?.expires;
                check(Number.isSafeInteger(expires) && expires > proof.readTime.seconds &&
                    (cleaned || !before(proof.createTime, checkpoint.updateTime)));
                check(same(receipt, { ...state, backupId, fenceId, kind, phase: 'cleanup', expires, verified: true }));
            }
            if (!cleaned && phase !== 'preflight' && Object.keys(patch).length) {
                check(phase === 'cleanup');
                writes.push(() => tx.update(game.ref, patch), () => tx.set(cp, { ...verified, phase: 'scrubbed', patch }));
                result.scrubbed++;
            }
        }
    }
    if (orphaned.size || (previous && !same(previous, observed))) {
        result.drift++;
        result.copied = result.scrubbed = result.verified = 0;
        result.blocked++;
        return { result, observed };
    }
    check(writes.length <= 450);
    if (!result.blocked || phase === 'copy') {
        for (const write of writes) write();
    } else result.scrubbed = 0;
    return { result, observed };
}

export async function runStandardHistory({ db, projectId, databaseId, mode = 'inventory', runId = 'inventory',
    backupId, fenceId } = {}) {
    const total = counts();
    try {
        check(db instanceof Firestore && projectId === 'demo-allplays' && databaseId === '(default)' &&
            db.projectId === projectId && db.databaseId === databaseId && id(runId) && runId !== 'input');
        // The emulator endpoint is captured by this Admin SDK at construction.
        // Require both that actual endpoint and the explicit emulator setting.
        const { servicePath, port, ssl } = db._settings;
        check(servicePath === '127.0.0.1' && ssl === false && Number(port) > 0 && Number(port) <= 65535 &&
            process.env.FIRESTORE_EMULATOR_HOST === servicePath + ':' + port);
        check(['inventory', 'shadow', 'cleanup'].includes(mode) && (mode === 'inventory' || runId !== 'inventory') &&
            (mode !== 'cleanup' || (id(backupId) && id(fenceId))));
        // Restart at page one rather than trusting a saved cursor. Every
        // phase compares the complete revision set before committing.
        const phases = mode === 'inventory' ? ['inventory', 'inventory'] :
            mode === 'shadow' ? ['copy', 'verify', 'audit', 'audit'] : ['preflight', 'preflight', 'cleanup', 'audit', 'audit'];
        let previous;
        for (const phase of phases) {
            let attempts = 0;
            const { result, observed } = await db.runTransaction(tx => {
                attempts++;
                return scan(tx, { db, projectId, databaseId, runId, backupId, fenceId, mode }, phase, previous);
            }, { maxAttempts: 3 });
            Object.assign(total, result, { copied: total.copied + result.copied, scrubbed: total.scrubbed + result.scrubbed,
                retry: total.retry + attempts - 1 });
            if (result.blocked) return { ...total, code: 1 };
            previous = observed;
        }
        return total;
    } catch {
        return { ...total, blocked: total.blocked + 1, code: 1 };
    }
}
