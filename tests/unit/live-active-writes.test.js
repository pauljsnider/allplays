import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { Timestamp, serverTimestamp } from 'firebase/firestore';
import { createLiveActiveWrites } from '../../js/live-active-writes.js';
import { createBaseballLiveState } from '../../js/live-scorekeeping-baseball.js';
import { getLiveLineup } from '../../js/live-tracker-field-status.js';
import { buildTrackLiveResetUpdate } from '../../js/track-live-state.js';
vi.mock('../../js/vendor/firebase-firestore.js', async () => import('firebase/firestore'));

const score = { homeScore: 0, awayScore: 4, scoreOrientation: 'team-opponent' };
const page = readFileSync('track-live.html', 'utf8');
const lineup = { onCourt: [], bench: ['p'] };
function reset(cancel = false) {
    const spread = page.match(/\.\.\.buildTrackLiveResetUpdate\([\s\S]*?\n                        \}\);/g)[Number(cancel)];
    return Function('buildTrackLiveResetUpdate', 'getLiveLineup', 'createFootballLiveState',
        `const currentGame={opponentTeamId:'old'}, currentConfig={}, resetEventId='new',
        gameState={currentPeriod:'Q1', opponentStats:{row:{name:'',number:'',pts:0}}},
        players=[], liveLineup={onCourt:[],bench:['p']}, isFootballTrackingConfig=()=>false;
        return ({${spread}`)(buildTrackLiveResetUpdate, getLiveLineup);
}

function setup(hooks = {}) {
    const db = {};
    const gameRef = (team, id) => ({ firestore: db, path: 'teams/' + team + '/games/' + id });
    const current = { uid: 'u', generation: 1, path: gameRef('a','g').path };
    const context = { ...current, teamId: 'a', gameId: 'g', expectedEpoch: '', current: () => current };
    const games = ['a','b'].map((team, i) => ({
        sharedScheduleId: 'pair', opponentTeamId: i ? 'a' : 'b', sharedScheduleOpponentTeamId: i ? 'a' : 'b',
        sharedScheduleOpponentGameId: 'g', ...(i && { sharedScheduleSourceTeamId: 'a' }),
        notes: team, homeScore: i, awayScore: 0
    }));
    const staged = [];
    let reads = 0, runs = 0;
    const get = async ref => {
        const data = games[Number(ref.path === gameRef('b','g').path)];
        // Hold preflight responses after the server has already produced the snapshot.
        const captured = runs === 0 && data ? { ...data } : data;
        await hooks.read?.(++reads, current, games);
        return { ref, exists: () => !!data, data: () => ({ ...captured }) };
    };
    const runTransaction = async (_, fn) => {
        const run = ++runs;
        let commit;
        const tx = { get, update(ref, patch) {
            staged.push(ref.path);
            commit = () => Object.assign(games[Number(ref.path !== context.path)], patch,
                patch.liveResetAt ? { liveResetAt: Timestamp.now() } : {});
        }};
        let result = await fn(tx);
        if (hooks.retry?.(run, games, current)) {
            commit = null;
            result = await fn(tx);
        }
        hooks.before?.(run, games);
        commit?.();
        hooks.after?.(run, games, current);
        return result;
    };
    const api = createLiveActiveWrites({ db, gameRef, Timestamp, serverTimestamp, getDocFromServer: get, runTransaction });
    return { ...api, games, context, staged, save: () => api.savePatch(context, score) };
}

it.each([{ status:'completed' }, { liveStatus:'completed' }, { status:'completed',liveStatus:'completed' },
    { liveResetAt: 123 }, { liveResetEventId:'r' }])('blocks a competing result on SDK retry %j', delta => {
    const s = setup({ retry: (_, games) => Object.assign(games[0], delta) });
    return expect(s.save()).rejects.toThrow().then(() => expect(s.games[0].awayScore).toBe(0));
});

it('runs page timers through the adapter with away ordering and captures nested values immediately', async () => {
    const s = setup();
    const patches = [], pending = [];
    const updateGame = (_, __, patch) => {
        patches.push(structuredClone(patch));
        pending.push(s.savePatch(s.context, patch));
        if (patch.liveLineup) patch.liveLineup.bench.length = 0;
        if (patch.opponentStats) patch.opponentStats.row.pts++;
        if (patch.liveBaseballState) patch.liveBaseballState.bases.first = true;
    };
    const producers = ['mapTrackerScores','scheduleScoreSync','scheduleOpponentStatsSync','buildOpponentStatsSnapshot',
        'scheduleBaseballStateSync','scheduleFootballStateSync','createFootballLiveState','scheduleLiveHasData',
        'syncClockToGameDoc','syncLiveLineup'].map(name => {
        const start = page.indexOf('function ' + name + '(');
        return page.slice(page.lastIndexOf('\n', start), page.indexOf('\n        }', start) + 10);
    }).join('\n');
    vi.useFakeTimers();
    try {
        Function('updateGame','createBaseballLiveState','getLiveLineup', producers + `
            const currentTeamId='a', currentGameId='g', currentGame={}, liveSync={}, homeScore=4, awayScore=0,
                currentConfig={columns:['PTS']}, opponentPlayers=[{id:'row'}], liveState={isLive:true},
                players=[{id:'p'}], persistThenPublishLiveLineup=opts=>opts.persistLineup(),
                usesAwayBaseballScoreOrder=()=>true, isVolleyballGame=()=>true, isFootballTrackingConfig=()=>true,
                gameState={isRunning:true, elapsed:0, currentPeriod:'Q1', servingTeam:'away', playerFieldStatus:{},
                    isBaseballScorekeeping:true, baseballState:createBaseballLiveState(),
                    footballState:createFootballLiveState(), opponentStats:{}};
            scheduleScoreSync(); scheduleOpponentStatsSync(); scheduleBaseballStateSync();
            scheduleFootballStateSync(); scheduleLiveHasData(); syncClockToGameDoc(); syncLiveLineup();
        `)(updateGame, createBaseballLiveState, getLiveLineup);
        await vi.runAllTimersAsync();
        expect(patches).toHaveLength(7);
        await Promise.all(pending);
        expect(s.games[0]).toMatchObject(Object.assign({}, ...patches));
        expect(s.games[0]).toMatchObject({ ...score, liveLineup:lineup, servingTeam:'away' });
        expect(s.games[1]).toMatchObject({ homeScore:4, awayScore:0, scoreOrientation:'team-opponent' });
        expect(s.staged.filter(path => path !== s.context.path)).toHaveLength(1);
    } finally { vi.useRealTimers(); }
});

it.each([{}, { ...score, summary:'' }, { ...score, status:'completed' }, { ...score, completedBy:'u' },
    { ...score, 'a.b':1 }, { ...score, servingTeam:'team' }, { homeScore:1 }, { ...score, awayScore:NaN },
    { ...score, homeScore:-1 }, { ...score, homeScore:2**53 }, { ...score, scoreOrientation:'venue' },
    { opponentStats:{ a:{ name:'', number:'', 't.o.':-1 } } },
    { opponentStats:{ a:{ name:'', number:'', pts:Infinity } } }, { liveLineup:{ ...lineup, bench:[{}] } },
    { liveHasData:false }, { liveClockMs:0 }, { liveBaseballState:null, period:'T1' },
    { liveBaseballState:{ ...createBaseballLiveState(), balls:4 }, period:'T1' },
    { liveFootballState:{ possession:'home', down:'5', distance:'10', yardLine:'' }, period:'Q1' }
])('refuses malformed family %j', async patch => {
    const s = setup();
    await expect(s.savePatch(s.context, patch)).rejects.toThrow();
    expect(s.staged).toEqual([]);
});

it.each([{ expectedEpoch:undefined }, { finish:{} }, { uid:'' }, { generation:-1 }, { path:'teams/a/games/x' },
    { gameId:'shared_org' }, { gameId:'shared::tournament' }, { teamId:'../a' }])('requires physical context %j', async ctx => {
    const s = setup();
    Object.assign(s.context,ctx);
    await expect(s.save()).rejects.toThrow();
    expect(s.staged).toEqual([]);
});

it.each([null,{status:null},{liveStatus:''},{status:'cancelled'},{liveResetEventId:' '},{liveResetEventId:42},
    ...[null,0,'0','2024-02-31',{}, {seconds:2,nanoseconds:0}].map(liveResetAt => ({liveResetAt}))
])('guards both records %j', async invalid => {
    for (const i of [0,1]) {
        const s = setup();
        s.games[i] = invalid && { ...s.games[i], ...invalid };
        if (i) expect((await s.save()).mirror).toBe('skipped');
        else await expect(s.save()).rejects.toThrow();
        expect(s.staged).toHaveLength(i);
    }
});

it.each([123,new Date(123),Timestamp.fromMillis(123),new Date(123).toISOString()])('accepts canonical time %s', async time => {
    const s = setup();
    s.games.forEach(row => row.liveResetAt = time);
    s.context.expectedEpoch = 'time:123';
    expect((await s.save()).mirror).toBe('saved');
    s.games[0].liveResetEventId = ' r ';
    s.context.expectedEpoch = 'id:r';
    await s.save();
});

it.each([1,2,3,4,5])('retires identity at read %i before any further staging', async held => {
    for (const delta of [{uid:null},{path:'teams/a/games/y'},{generation:3}]) {
        for (const offline of [true,false]) {
            const s = setup({ read(n, current) {
                if (n === held) {
                    Object.assign(current, delta);
                    if (offline) throw Error('offline');
                }
            }});
            await expect(s.save()).rejects.toThrow();
            expect(s.staged).toHaveLength(held > 3 ? 1 : 0);
        }
    }
});

it.each([{ sharedScheduleOpponentGameId:'gone' }, { sharedScheduleSourceTeamId:'x' }, { sharedScheduleId:'' },
    { sharedScheduleOpponentTeamId:'b' }, { opponentTeamId:'b' }, { homeScore:9 }, { scoreOrientation:'venue' },
    { isHome:false }, { liveResetAt:123 }, { liveResetEventId:'r' }, { status:'completed' }, { liveStatus:'completed' }
])('preserves a changed target through mirror reruns %j', async delta => {
    const s = setup({ retry: (n, games) => n === 2 && Object.assign(games[1], delta) });
    const before = { ...s.games[1] };
    expect((await s.save()).mirror).not.toBe('saved');
    expect(s.games[1]).toEqual({...before, ...delta});
    expect(s.games[0]).toMatchObject(score);
});

it('pins absence, source bindings and submitted values; ignores unrelated changes', async () => {
    for (const delta of [{sharedScheduleId:'new'}, {awayScore:9}, {servingTeam:'home'}, {notes:'edited'}]) {
        const s = setup({ after(n, games) { if (n === 1) Object.assign(games[0], delta); } });
        expect((await s.savePatch(s.context, {...score, servingTeam:'away'})).mirror).toBe(delta.notes ? 'saved':'skipped');
    }
    for (const id of [null,'shared_x','shared::x','x/y']) {
        const s = setup({ retry: (_,games) => games[0].sharedScheduleOpponentGameId = 'g' });
        s.games[0].sharedScheduleOpponentGameId = id;
        expect((await s.save()).mirror).toBe('skipped');
    }
    const s = setup({ retry: (_,games) => games[0].sharedScheduleId = 'changed' });
    expect((await s.save()).mirror).toBe('skipped');
});

it.each([false,true])('publishes actual Reset/Cancel once and fences old work: %s', async cancel => {
    const s = setup();
    const input = reset(cancel);
    const result = await s.publishReset(s.context,input);
    expect(result).toEqual({status:'committed', epoch:'id:new', mirror:'saved'});
    expect(s.games[0]).toMatchObject({ liveResetAt:expect.any(Timestamp), opponentTeamId:'b', liveStatus:'scheduled' });
    expect(s.games[1].homeScore).toBe(0);
    await expect(s.publishReset(s.context,input)).rejects.toThrow();
    await expect(s.save()).rejects.toThrow();
    s.context.expectedEpoch = result.epoch;
    await expect(s.publishReset(s.context,input)).rejects.toThrow();
    await s.save();
});

it('checks again read-only and settles a lost reply once against the original pins', async () => {
    const s = setup({
        after(n) { if (n === 1) throw Error('lost'); },
        read(n) { if (n === 4) throw Error('offline'); }
    });
    const result = await s.publishReset(s.context,reset());
    expect(result.status).toBe('unresolved');
    s.games[1].awayScore = 8;
    s.games[0].opponentStats = structuredClone(s.games[0].opponentStats);
    s.games[0].opponentStats.row.pts = 1;
    expect((await result.checkAgain()).status).toBe('unresolved');
    s.games[0].opponentStats.row.pts = 0;
    const both = await Promise.all([result.checkAgain(), result.checkAgain()]);
    expect(both.map(r => r.mirror)).toEqual(['skipped','skipped']);
    expect(s.staged).toEqual([s.context.path]);
});

it('keeps definite refusal separate from uncertain delivery and stale confirmation', async () => {
    const denied = setup({ before() { throw Object.assign(Error('denied'), { code:'permission-denied' }); } });
    await expect(denied.publishReset(denied.context,reset())).rejects.toThrow('denied');
    for (const delta of [{liveResetEventId:'other'}, {liveResetAt:123}, {liveStatus:'completed'}]) {
        const s = setup({ after(n,games) { if (n === 1) { Object.assign(games[0],delta); throw Error('lost'); } } });
        expect((await s.publishReset(s.context,reset())).status).toBe('unresolved');
        expect(s.staged).toHaveLength(1);
    }
});

it.each([1,2,3,4,5])('holds read %i until a competing Final or reset wins', async held => {
    for (const delta of [{ status:'completed' },{ liveStatus:'completed' },{ liveResetAt:123 },{ liveResetEventId:'new' }]) {
        const reached = Promise.withResolvers();
        const release = Promise.withResolvers();
        const s = setup({ async read(n) {
            if (n !== held) return;
            reached.resolve();
            await release.promise;
        } });
        const pending = s.save();
        await reached.promise;
        const target = held === 2 || held === 5;
        Object.assign(s.games[Number(target)],delta);
        release.resolve();
        if (held === 1 || held === 3) await expect(pending).rejects.toThrow();
        else expect((await pending).mirror).toBe('skipped');
        expect(s.games[1].homeScore).toBe(1);
        expect(s.staged).toHaveLength(held === 1 || held === 3 ? 0 : 1);
    }
});

it('awaits late target failure without reversing source or replaying it', async () => {
    const release = Promise.withResolvers();
    const reached = Promise.withResolvers();
    const s = setup({ async read(n) {
        if (n === 5) {
            reached.resolve();
            await release.promise;
        }
    }});
    let settled = false;
    const pending = s.save().finally(() => settled = true);
    await reached.promise;
    expect(settled).toBe(false);
    expect(s.games[0]).toMatchObject(score);
    release.reject(Error('offline'));
    expect((await pending).mirror).toBe('failed');
    expect(s.staged).toEqual([s.context.path]);
});

it('does not publish a malformed reset or Start', async () => {
    const s = setup();
    for (const delta of [{liveResetAt:123},{liveClockPeriod:'Q2'},{liveClockRunning:true},{status:'live'},
        {scoreOrientation:'venue'}, ...['',' a','a/b','x'.repeat(129)].map(liveResetEventId=>({liveResetEventId}))]) {
        await expect(s.publishReset(s.context,{...reset(),...delta})).rejects.toThrow();
    }
    await expect(s.setActiveStatus(s.context,'completed')).rejects.toThrow();
    expect(s.staged).toEqual([]);
});

it('shares one mirror after uncertain delivery and concurrent checks', async () => {
    const s = setup({
        after(n) { if (n === 1) throw Error('lost'); },
        read(n) { if (n === 4) throw Error('offline'); }
    });
    const result = await s.publishReset(s.context,reset());
    const both = await Promise.all([result.checkAgain(),result.checkAgain()]);
    expect(both.map(r=>r.mirror)).toEqual(['saved','saved']);
    expect(s.staged).toEqual([s.context.path,'teams/b/games/g']);
});

it('retires confirmation and never follows a committed source under a new generation', async () => {
    for (const atConfirmation of [true,false]) {
        const s = setup({
            after(n,_,current) {
                if (n !== 1) return;
                if (atConfirmation) throw Error('lost');
                current.generation++;
            },
            read(n,current) { if (n === 4) current.generation++; }
        });
        await expect(s.publishReset(s.context,reset())).rejects.toThrow();
        expect(s.games[0].liveResetEventId).toBe('new');
        expect(s.staged).toEqual([s.context.path]);
    }
});

it('accepts only established source marker combinations', async () => {
    const markers = [undefined, null, '', 'a', 'b', 'foreign'];
    for (const a of markers) for (const b of markers) {
        const s = setup();
        [a,b].forEach((marker,i) => {
            if (marker === undefined) delete s.games[i].sharedScheduleSourceTeamId;
            else s.games[i].sharedScheduleSourceTeamId = marker;
        });
        const valid = [[undefined,'a'], ['a','a'], ['b',undefined], ['b','b'], ['b','a']];
        const linked = valid.some(([left,right]) => a === left && b === right);
        expect((await s.save()).mirror, JSON.stringify({a,b})).toBe(linked ? 'saved' : 'skipped');
    }
});

it.each([0,1])('pins reciprocal marker %i even if the replacement pair is valid', async index => {
    const s = setup({ after(run,games) {
        if (run === 1) delete games[index].sharedScheduleSourceTeamId;
    } });
    s.games[0].sharedScheduleSourceTeamId = 'b';
    expect((await s.save()).mirror).toBe('skipped');
    expect(s.games[1].homeScore).toBe(1);
});
