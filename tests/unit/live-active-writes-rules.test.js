import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { FirestoreError, doc, getDocFromServer, runTransaction, serverTimestamp, setDoc, Timestamp } from 'firebase/firestore';
import { createLiveActiveWrites } from '../../js/live-active-writes.js';
import { buildTrackLiveResetUpdate } from '../../js/track-live-state.js';
import { createBaseballLiveState } from '../../js/live-scorekeeping-baseball.js';
import { buildMirroredGamePayload, buildSharedScheduleSourceUpdate } from '../../js/shared-schedule-sync.js';

const score = { homeScore:2, awayScore:0, scoreOrientation:'team-opponent' };
const stats = { opponentStats:{ row:{ name:'',number:'',pts:0 } } };
const restricted = [
    { ...score, servingTeam:'away' }, {liveHasData:true}, {liveLineup:{ onCourt:['p'],bench:[] }},
    { liveClockMs:0, liveClockRunning:true, liveClockPeriod:'Q1', liveClockUpdatedAt:123 },
    { liveBaseballState:createBaseballLiveState(), period:'T1' },
    { liveFootballState:{ possession:'away', down:'3', distance:'0', yardLine:'' }, period:'Q1' }
];
const reset = () => buildTrackLiveResetUpdate({ liveResetAt:serverTimestamp(), liveResetEventId:'new', period:'Q1' });
const path = team => 'teams/' + team + '/games/g';
const read = async (db, team) => (await getDocFromServer(doc(db, path(team)))).data();
const managers = ['owner','global','assistant'];
const delegates = ['selected','parent','second','confirmed','unverified'];
const email = 'fixture@example.invalid';

describe.skipIf(!process.env.FIRESTORE_EMULATOR_HOST)('active Live SDK transactions', () => {
    let env;
    beforeAll(async () => {
        expect(process.env.FIRESTORE_EMULATOR_HOST).toMatch(/^(127\.0\.0\.1|localhost):/);
        env = await initializeTestEnvironment({
            projectId:'demo-live-active-' + process.pid,
            firestore:{ rules:readFileSync('firestore.rules','utf8') }
        });
    }, 60000);
    afterAll(() => env?.cleanup());

    async function fixture(role, extra = {}, pair = false) {
        const selected = { mode:'selected', memberIds:[role] };
        const teamPermissions = {};
        if (delegates.includes(role)) teamPermissions.scorekeeping = selected;
        if (['confirmed','no'].includes(role)) teamPermissions.scorekeeping = { mode:'all_confirmed' };
        if (role === 'video') teamPermissions.videography = selected;
        const parents = ['parent','second','ungranted','revoked'].includes(role) ? ['a'] : [];
        if (pair === 'readable') parents.push('b');
        const games = ['a','b'].map((team,i) => !pair ? extra : {
            opponentTeamId:i ? 'a':'b', sharedScheduleOpponentTeamId:i ? 'a':'b',
            sharedScheduleId:'pair', sharedScheduleOpponentGameId:'g', ...(i && {sharedScheduleSourceTeamId:'a'}),
            notes:team, assignments:[{ id:team }], liveClockMs:i, liveStatus:'live',
            homeScore:i+4, awayScore:i, isHome:!!i, scoreOrientation:i ? 'team-opponent':'venue'
        });
        await env.withSecurityRulesDisabled(async context => {
            const db = context.firestore();
            const put = (key,data) => setDoc(doc(db,key),data);
            await put('users/' + role, {isAdmin:role === 'global',parentTeamIds:parents});
            await put('teams/a', {ownerId:'owner', adminEmails:role === 'assistant' ? [email]:[], teamPermissions});
            await put('teams/b', {ownerId:pair === true ? 'owner':'other'});
            if (role === 'coach') await put('teams/other',{ownerId:role});
            await put(path('a'),games[0]);
            await put(path('b'),games[1]);
            if (role === 'confirmed' || role === 'no') await put(path('a')+'/rsvps/'+role,{response:role});
        });
        const client = role === 'visitor' ? env.unauthenticatedContext()
            : env.authenticatedContext(role,{ email, email_verified:role !== 'unverified' });
        const db = doc(client.firestore(), path('a')).firestore;
        const api = createLiveActiveWrites({ db, Timestamp, serverTimestamp, getDocFromServer, runTransaction,
            gameRef:(team,id) => doc(db,'teams',team,'games',id) });
        const context = (team = 'a') => {
            const identity = { uid:role, generation:0, path:path(team) };
            return { ...identity, current:()=>identity, teamId:team, gameId:'g', expectedEpoch:'' };
        };
        return { ...api, games, db, context };
    }

    it('keeps literal dotted opponent stats from Legacy Live but refuses dotted update paths', async () => {
        const row = { name:'Guest', number:'7', 't.o.':3, reb:1 };
        const s = await fixture('owner', { opponentStats:{ row } });
        const gameState = await read(s.db, 'a');
        expect(gameState.opponentStats.row).toEqual(row);
        gameState.opponentStats.row.reb++;
        const page = readFileSync('track-live.html', 'utf8');
        const [producer] = page.match(/function buildOpponentStatsSnapshot\(\) \{[\s\S]*?\n        \}/);
        const opponentStats = Function('gameState', 'opponentPlayers', 'currentConfig',
            producer + '\nreturn buildOpponentStatsSnapshot();')(gameState, [{ id:'row' }], { columns:['T.O.', 'REB'] });
        const patch = { opponentStats };
        expect(patch).toEqual({ opponentStats:{ row:{ ...row, reb:2 } } });
        await expect(s.savePatch(s.context(), { ...patch, 'opponentStats.row.T.O.':0 })).rejects.toThrow();
        expect(await read(s.db, 'a')).toEqual({ opponentStats:{ row } });
        await s.savePatch(s.context(), patch);
        expect(await read(s.db, 'a')).toEqual(patch);
    });

    it.each([...managers,...delegates])('enforces per-family grants for %s', async role => {
        const s = await fixture(role);
        const c = s.context();
        const fresh = () => read(s.db,'a');
        expect(await fresh()).toEqual({});
        const manage = managers.includes(role);
        for (const write of [
            () => s.setActiveStatus(c,'start'),
            ...restricted.map(p => () => s.savePatch(c,p))
        ]) {
            if (manage) await write();
            else {
                await expect(write()).rejects.toMatchObject({code:'permission-denied'});
                expect(await fresh()).toEqual({});
            }
        }
        if (manage) expect(await fresh()).toMatchObject(Object.assign({liveStartedAt:expect.any(Timestamp)}, ...restricted));
        await s.setActiveStatus(c,'live');
        expect((await fresh()).liveStatus).toBe('live');
        await s.setActiveStatus(c,'scheduled');
        expect((await fresh()).liveStatus).toBe('scheduled');
        await s.setActiveStatus(c,'live');
        await s.savePatch(c,{...score,homeScore:3});
        await s.savePatch(c,stats);
        const before = await fresh();
        expect(before).toMatchObject({...stats,...score,homeScore:3,liveStatus:'live'});
        if (manage) {
            expect((await s.publishReset(c,reset())).epoch).toBe('id:new');
            expect(await fresh()).toMatchObject({liveResetAt:expect.any(Timestamp),homeScore:0,liveResetEventId:'new'});
            await expect(s.savePatch(c,score)).rejects.toThrow();
            await s.savePatch({...c,expectedEpoch:'id:new'},score);
        } else {
            await expect(s.publishReset(c,reset())).rejects.toMatchObject({code:'permission-denied'});
            expect(await fresh()).toEqual(before);
        }
    },30000);

    it.each(['ungranted','player','coach','newcomer','visitor','video','revoked','no'])('no score grant for %s', async role => {
        const s = await fixture(role);
        if (['ungranted','video','revoked'].includes(role)) expect(await read(s.db,'a')).toEqual({});
        else await expect(read(s.db,'a')).rejects.toMatchObject({code:'permission-denied'});
        await expect(s.savePatch(s.context(),score)).rejects.toMatchObject({code:'permission-denied'});
        await env.withSecurityRulesDisabled(async ctx => expect(await read(ctx.firestore(),'a')).toEqual({}));
    });

    it.each([{badgeScoreControl:true},{trackingEngine:'diamond-v2'}])('respects reserved scoring %j', async game => {
        const s = await fixture('selected',game);
        await expect(s.savePatch(s.context(),score)).rejects.toMatchObject({code:'permission-denied'});
        expect(await read(s.db,'a')).toEqual(game);
    });

    it.each(['readable','unreadable'])('keeps source when target is %s but not writable', async access => {
        const s = await fixture('owner',{},access);
        expect((await s.savePatch(s.context(),score)).mirror).toBe(access === 'readable' ? 'failed':'skipped');
        expect(await read(s.db,'a')).toEqual({...s.games[0],...score});
        await env.withSecurityRulesDisabled(async ctx => expect(await read(ctx.firestore(),'b')).toEqual(s.games[1]));
    });

    it('keeps synthetic aliases away from the physical neighbor', async () => {
        const s = await fixture('owner');
        for (const gameId of ['shared_org%2Fgames%2Fg','shared::tournaments%2Fx%2Fgames%2Fg']) {
            const c = { ...s.context(), gameId };
            await expect(s.savePatch(c,score)).rejects.toThrow();
            await expect(s.setActiveStatus(c,'start')).rejects.toThrow();
        }
        expect(await read(s.db,'a')).toEqual({});
        await s.savePatch(s.context(),score);
        expect(await read(s.db,'a')).toEqual(score);
    });

    it.each(['Reset','Cancel'])('recovers a lost SDK commit reply for %s', async action => {
        const { db, context, games } = await fixture('owner',{},true);
        const cancel = action === 'Cancel';
        const writes = [];
        let calls = 0;
        const api = createLiveActiveWrites({ db, Timestamp, serverTimestamp, getDocFromServer,
            gameRef:(team,id) => doc(db,'teams',team,'games',id),
            runTransaction:async (store, callback, options) => {
                const call = ++calls;
                if (cancel && call === 2) throw Error('confirmation offline');
                return runTransaction(store, async tx => {
                    const update = tx.update.bind(tx);
                    tx.update = (ref, patch) => {
                        writes.push(ref.path);
                        return update(ref, patch);
                    };
                    // Lose the acknowledgement before the SDK decides whether to retry.
                    if (call === 1) {
                        const internal = tx._transaction;
                        const commit = internal.commit.bind(internal);
                        internal.commit = async () => {
                            await commit();
                            throw new FirestoreError('unavailable','reply lost');
                        };
                    }
                    return callback(tx);
                }, options);
            }
        });
        const extra = cancel ? {status:'scheduled',liveBaseballState:null} : stats;
        let result = await api.publishReset(context(),{...reset(),...extra});
        const source = await read(db,'a');
        expect(source).toMatchObject({...extra,homeScore:0,liveResetEventId:'new',liveResetAt:expect.any(Timestamp)});
        if (cancel) {
            expect(result.status).toBe('unresolved');
            expect(await read(db,'b')).toEqual(games[1]);
            result = await result.checkAgain();
            expect(await read(db,'a')).toEqual(source);
        }
        expect(result).toEqual({status:'committed',epoch:'id:new',mirror:'saved'});
        expect(writes).toEqual([path('a'),path('b')]);
        expect(await read(db,'b')).toEqual({...games[1],homeScore:0,awayScore:0});
    },30000);

    it('only one racing same-ID reset publishes; lost success verifies against the server', async () => {
        const s = await fixture('owner',{},true);
        const results = await Promise.allSettled([s.publishReset(s.context(),reset()),s.publishReset(s.context(),reset())]);
        expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
        const before = await read(s.db,'a');
        expect(before.liveResetAt).toBeInstanceOf(Timestamp);
        await expect(s.publishReset(s.context(),{ ...reset(), ...stats })).rejects.toThrow();
        expect(await read(s.db,'a')).toEqual(before);
        const { db } = s;
        let transactions = 0;
        const api = createLiveActiveWrites({ db, Timestamp, serverTimestamp, getDocFromServer,
            gameRef:(team,id) => doc(db,'teams',team,'games',id),
            runTransaction:async (...args) => {
                const result = await runTransaction(...args);
                if (++transactions === 1) throw Error('reply lost');
                return result;
            }
        });
        const c = {...s.context(),expectedEpoch:'id:new'};
        const result = await api.publishReset(c,{...reset(),liveResetEventId:'again'});
        expect(result).toEqual({status:'committed',epoch:'id:again',mirror:'saved'});
        expect(transactions).toBe(3);
        expect((await read(db,'a')).liveResetEventId).toBe('again');
        expect((await read(db,'b')).homeScore).toBe(0);
    },30000);

    it.each([['a',false],['b',false],['a',true],['b',true]])('mirrors only scores from %s, including explicit zero (reverse sync: %s)', async (team, reverse) => {
        const s = await fixture('owner',{},true);
        const other = team === 'a' ? 'b':'a';
        if (reverse) {
            // Legacy schedule sync writes the mirror, then merges links into the source.
            for (const [from,to] of [['a','b'],['b','a']]) {
                const sourceGame = await read(s.db,from);
                await setDoc(doc(s.db,path(to)), buildMirroredGamePayload({
                    sourceTeamId:from, sourceGameId:'g', sourceGame, sharedScheduleId:'pair'
                }), {merge:true});
                await setDoc(doc(s.db,path(from)), buildSharedScheduleSourceUpdate({
                    counterpartTeamId:to, counterpartGameId:'g', sharedScheduleId:'pair'
                }), {merge:true});
            }
            expect((await read(s.db,team)).sharedScheduleSourceTeamId).toBe(other);
            expect((await read(s.db,other)).sharedScheduleSourceTeamId).toBe(team);
        }
        const before = await read(s.db,other);
        const c = s.context(team);
        expect((await s.savePatch(c,score)).mirror).toBe('saved');
        if (reverse) expect((await read(s.db,team)).sharedScheduleSourceTeamId).toBe(other);
        const mirrored = {...before,...score,homeScore:0,awayScore:2};
        expect(await read(s.db,other)).toEqual(mirrored);
        expect((await s.savePatch(c,restricted[0])).mirror).toBe('skipped');
        expect(await read(s.db,other)).toEqual(mirrored);
        expect((await s.publishReset(c,{...reset(),status:'scheduled',liveBaseballState:null})).mirror).toBe('saved');
        expect(await read(s.db,other)).toEqual({...mirrored,awayScore:0});
        if (reverse) expect((await read(s.db,team)).sharedScheduleSourceTeamId).toBe(other);
        expect(await read(s.db,team)).toMatchObject({status:'scheduled',liveResetEventId:'new',liveResetAt:expect.any(Timestamp)});
    });
});
