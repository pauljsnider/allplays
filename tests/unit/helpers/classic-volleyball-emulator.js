import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { expect } from 'vitest';
import * as root from 'firebase/firestore';
import * as apps from '../../../js/vendor/firebase-app.js';
import * as sdk from '../../../js/vendor/firebase-firestore.js';
import * as volleyball from '../../../js/live-scorekeeping-volleyball.js';
import { buildTrackLiveResetUpdate, runTrackLiveResetPersistence } from '../../../js/track-live-state.js';

const xhr = 'XMLHttpRequest';
const appNames = () => apps.getApps().map(app => app.name).sort();

function localEndpoint(testEnv, endpoint, projectId) {
    // The rules test environment can discover its endpoint through the emulator hub.
    const configured = testEnv.emulators?.firestore;
    const match = /^(127\.0\.0\.1|localhost|\[::1\]):([1-9]\d{0,4})$/.exec(endpoint ?? '');
    if (!match || Number(match[2]) > 65535 || endpoint !== process.env.FIRESTORE_EMULATOR_HOST
        || match[1].replace(/^\[|\]$/g, '') !== configured?.host || Number(match[2]) !== configured?.port
        || !/^allplays-public-boundary-\d+$/.test(projectId) || projectId !== testEnv.projectId) {
        throw new Error('Expected the isolated loopback Firestore rules suite endpoint and project');
    }
    return configured;
}

async function owned(run, cleanup) {
    let failed = false;
    try {
        return await run();
    } catch (error) {
        failed = true;
        throw error;
    } finally {
        try {
            await cleanup();
        } catch (error) {
            if (!failed) throw error;
        }
    }
}

export async function withClassicEmulator(testEnv, options, run) {
    const { endpoint = process.env.FIRESTORE_EMULATOR_HOST, projectId = testEnv.projectId } = options;
    const { host, port } = localEndpoint(testEnv, endpoint, projectId);
    const prior = Object.getOwnPropertyDescriptor(globalThis, xhr);
    const baseline = appNames();
    const dom = new JSDOM('', { url: `http://${endpoint}` });
    const clients = new Set();
    await owned(async () => {
        Object.defineProperty(globalThis, xhr, { configurable: true, value: dom.window.XMLHttpRequest });
        await run({
            appNames,
            activeClients: () => clients.size,
            async withClient({ name, uid, claims }, callback) {
                if (appNames().includes(name ?? '[DEFAULT]')) throw new Error('Firebase app already exists');
                let app, db;
                const disposers = new Set();
                await owned(async () => {
                    app = apps.initializeApp({ projectId }, name);
                    clients.add(app);
                    db = sdk.initializeFirestore(app, { experimentalForceLongPolling: true });
                    sdk.connectFirestoreEmulator(db, host, port, { mockUserToken: { ...claims, sub: uid } });
                    await callback({
                        sdk, app, db,
                        watch(target, next, error, onStop) {
                            const unsubscribe = sdk.onSnapshot(target, { includeMetadataChanges: true }, next, error);
                            function stop() {
                                if (!disposers.delete(stop)) return;
                                unsubscribe();
                                onStop?.();
                            }
                            disposers.add(stop);
                            return stop;
                        },
                        activeWatches: () => disposers.size
                    });
                }, async () => {
                    try {
                        for (const stop of disposers) stop();
                        if (db) await sdk.terminate(db);
                    } finally {
                        if (app) {
                            await apps.deleteApp(app);
                            clients.delete(app);
                        }
                    }
                });
            }
        });
    }, () => {
        try {
            dom.window.close();
        } finally {
            if (prior) Object.defineProperty(globalThis, xhr, prior);
            else delete globalThis[xhr];
        }
        expect(clients.size).toBe(0);
        expect(appNames()).toEqual(baseline);
    });
}

const confirmed = snapshot => snapshot && snapshot.metadata.fromCache === false
    && snapshot.metadata.hasPendingWrites === false && (snapshot.docs ?? []).every(confirmed);
const documents = snapshot => snapshot.docs ?? [snapshot];
export const stored = snapshot => documents(snapshot).map(entry => [entry.ref.path, entry.data()]);
export const ids = snapshot => snapshot.docs.map(entry => entry.id);

export function watchClassicGame(client, { userPath, teamPath, configPath, gamePath }) {
    const { db } = client;
    const events = sdk.collection(db, gamePath, 'liveEvents');
    const page = () => sdk.query(events, sdk.orderBy('createdAt', 'desc'), sdk.orderBy(sdk.documentId(), 'desc'), sdk.limit(20));
    const membership = () => sdk.query(events, sdk.orderBy(sdk.documentId()), sdk.limit(20));
    const targets = { user: sdk.doc(db, userPath), team: sdk.doc(db, teamPath),
        config: sdk.doc(db, configPath), game: sdk.doc(db, gamePath), page: page(), membership: membership() };
    expect(sdk.queryEqual(targets.page, page())).toBe(true);
    expect(sdk.queryEqual(targets.membership, membership())).toBe(true);
    return watchTargets(client, targets);
}

export function watchTargets(client, targets) {
    const latest = {}, pending = new Set();
    let failure, deliveries = 0;
    const notify = () => pending.forEach(check => check());
    const cancel = () => { failure ??= new Error('Classic watches disposed'); notify(); };
    const stops = Object.entries(targets).map(([key, target]) => client.watch(target, snapshot => {
        deliveries++;
        if (confirmed(snapshot)) latest[key] = snapshot;
        else delete latest[key];
        notify();
    }, error => { failure = error; notify(); }, cancel));

    return {
        targets,
        deliveries: () => deliveries,
        dispose: () => stops.forEach(stop => stop()),
        async sample(predicate = () => true) {
            let check, timer;
            try {
                return await new Promise((resolve, reject) => {
                    const compare = async () => {
                        const watched = { ...latest };
                        const results = await Promise.all(Object.entries(targets).map(async ([key, target]) => {
                            const read = target.type === 'document' ? sdk.getDocFromServer : sdk.getDocsFromServer;
                            return [key, await read(target)];
                        }));
                        for (const [key, fresh] of results) {
                            expect(confirmed(fresh), key).toBe(true);
                            const docs = documents(watched[key]);
                            expect(documents(fresh), key).toHaveLength(docs.length);
                            docs.forEach((entry, i) => expect(sdk.snapshotEqual(entry, documents(fresh)[i]), key).toBe(true));
                        }
                        return watched;
                    };
                    let reading = false;
                    check = () => {
                        try {
                            if (failure) reject(failure);
                            else if (!reading && Object.keys(latest).length === Object.keys(targets).length && predicate(latest)) {
                                reading = true;
                                compare().then(resolve, reject);
                            }
                        } catch (error) {
                            reject(error);
                        }
                    };
                    pending.add(check);
                    timer = setTimeout(() => reject(new Error('Classic server snapshot checkpoint timed out')), 10_000);
                    check();
                });
            } finally {
                clearTimeout(timer);
                pending.delete(check);
            }
        }
    };
}

const classic = readFileSync(new URL('../../../track-live.html', import.meta.url), 'utf8');
const dbSource = readFileSync(new URL('../../../js/db.js', import.meta.url), 'utf8');

function block(source, start, end, closing) {
    const first = source.indexOf(start);
    const last = source.indexOf(end, first + start.length);
    const body = source.slice(first, last).trimEnd();
    if (first < 0 || last < 0 || source.indexOf(start, first + 1) !== -1 || !body.endsWith(closing)) {
        throw new Error(`Classic fixture source boundary not found: ${start}`);
    }
    return body;
}

export function classicBroadcast(db, trace = []) {
    const operation = (kind, sdkCall) => async (...args) => {
        const entry = { kind, path: args[0].path };
        trace.push(entry);
        try {
            return entry.result = await sdkCall(...args);
        } catch (error) {
            entry.error = error;
            throw error;
        }
    };
    // Only the reference resolver is specialized to the ordinary non-shared game.
    return new Function('getGameSubcollectionRef', 'serverTimestamp', 'doc', 'addDoc', 'setDoc', 'getDoc',
        block(dbSource, 'export async function broadcastLiveEvent(', '\n/**\n * Subscribe to live events', '\n}')
            .replace(/^export /, '') + '\nreturn broadcastLiveEvent;')(
        (teamId, gameId, name) => root.collection(db, `teams/${teamId}/games/${gameId}/${name}`),
        root.serverTimestamp, root.doc, operation('add', root.addDoc),
        operation('set', root.setDoc), operation('get', root.getDoc));
}

export async function withClassicProducer({ db, teamId, gameId, uid, game }, run) {
    const gameRef = root.doc(db, `teams/${teamId}/games/${gameId}`);
    let timer, scoreWrite, held;
    const render = () => {};
    const localWindow = {};
    const bindings = {
        ...volleyball, currentGame: game, currentTeam: null, currentConfig: null,
        currentTeamId: teamId, currentGameId: gameId, currentUser: { uid }, window: localWindow,
        gameState: { servingTeam: game.servingTeam, currentPeriod: game.period, elapsed: 1000, isRunning: true, gameLog: [] },
        liveState: { isLive: true },
        liveSync: { lastSyncedHome: game.homeScore, lastSyncedAway: game.awayScore, lastSyncedServingTeam: game.servingTeam },
        updateScoreDisplay: render, renderGameLog: render,
        alert: message => { throw new Error(message); },
        setTimeout(callback, delay) {
            expect(delay).toBe(500);
            expect(timer).toBeUndefined();
            timer = callback;
            return 1;
        },
        updateGame(team, id, patch) {
            expect([team, id]).toEqual([teamId, gameId]);
            scoreWrite = { patch, done: root.updateDoc(gameRef, patch) };
            return scoreWrite.done;
        },
        broadcastLiveEvent(...args) {
            expect(held).toBeUndefined();
            let release;
            const done = new Promise(resolve => { release = resolve; }).then(publish => publish?.(...args));
            held = { release, done };
            return done;
        }
    };
    const fn = (name, next) => block(classic, `        function ${name}(`, `\n        function ${next}(`, '\n        }');
    const record = new Function(...Object.keys(bindings), `
        let { homeScore, awayScore } = currentGame;
        let revision = 0; const guard = { write: send => send() };
        ${fn('isVolleyballGame', 'getTeamServingLabel')}
        ${fn('usesAwayBaseballScoreOrder', 'scheduleScoreSync')}
        ${fn('scheduleScoreSync', 'buildOpponentStatsSnapshot')}
        ${fn('scheduleLiveHasData', 'clearLiveSyncTimeouts')}
        ${block(classic, '        function getGameTime(', '\n        function renderGameLog(', '\n        }')}
        ${block(classic, '        async function recordVolleyballOutcome(', '\n        document.querySelectorAll(', '\n        }')}
        ${block(classic, '        window.undoLogEntry = function (', '\n        function toMillis(', '\n        };')}
        return recordVolleyballOutcome;
    `)(...Object.values(bindings));

    await owned(() => run({
        async prepare(action, outcome = 'away_point') {
            expect(held).toBeUndefined();
            if (action === 'undo') localWindow.undoLogEntry(0);
            else await record(outcome);
            expect(held).toBeDefined();
            return {
                async flushScore() {
                    expect(timer).toBeTypeOf('function');
                    const flush = timer;
                    timer = scoreWrite = undefined;
                    await flush();
                    expect(scoreWrite).toBeDefined();
                    await scoreWrite.done;
                    return scoreWrite.patch;
                },
                async release(publish) {
                    const work = held;
                    expect(work).toBeDefined();
                    work.release(publish);
                    try { return await work.done; }
                    finally { held = undefined; }
                }
            };
        }
    }), async () => {
        held?.release();
        await held?.done;
    });
}

export async function resetClassicGame(ref, game, publish, marker) {
    const fail = (_message, error) => { throw error; };
    await runTrackLiveResetPersistence({
        createResetEventId: () => marker.eventId,
        publishResetEvent: ({ resetEventId }) => publish({ ...marker, eventId: resetEventId }),
        updateResetState: ({ resetEventId }) => root.updateDoc(ref, buildTrackLiveResetUpdate({
            currentGame: game, liveResetEventId: resetEventId, liveResetAt: root.serverTimestamp()
        })),
        logWarn: fail, logError: fail
    });
}
