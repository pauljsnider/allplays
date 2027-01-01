import { loadedGuard, snapshot } from '../helpers/classic-snapshots.js';
import { releaseVersion } from '../helpers/browser-release.js';
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { commitStandardTrackerFinishData, resetStandardTrackerData } from '../../js/track-finish.js';
import { createFinishSummaryDraft } from '../../js/track-finish-summary.js';
import { resolveSummaryRecipient } from '../../js/live-tracker-email.js';
import { hasPlayerProfileParticipation } from '../../js/player-profile-stats.js';

function createFirestoreHarness({ commitFailuresByBatchIndex = {} } = {}) {
    const batches = [];
    let autoId = 0;

    const harness = {
        db: { name: 'mock-db' },
        batches,
        writeBatch: () => {
            const batchIndex = batches.length;
            const batch = {
                operations: [],
                commitCount: 0,
                set(ref, data) {
                    this.operations.push({ type: 'set', ref, data });
                },
                update(ref, data) {
                    this.operations.push({ type: 'update', ref, data });
                },
                delete(ref) {
                    this.operations.push({ type: 'delete', ref });
                },
                async commit() {
                    this.commitCount += 1;
                    if (commitFailuresByBatchIndex[batchIndex]) {
                        throw commitFailuresByBatchIndex[batchIndex];
                    }
                }
            };
            batches.push(batch);
            return batch;
        },
        collection: (_db, path) => ({ type: 'collection', path }),
        doc: (...args) => {
            if (args.length === 1 && args[0]?.type === 'collection') {
                autoId += 1;
                return { path: `${args[0].path}/auto-${autoId}` };
            }

            if (args.length === 3) {
                return { path: `${args[1]}/${args[2]}` };
            }

            throw new Error(`Unsupported doc() call: ${JSON.stringify(args)}`);
        }
    };
    harness.runTransaction = async (_db, callback) => {
        const batch = harness.writeBatch();
        batch.get = async () => ({ data: () => ({}) });
        const result = await callback(batch);
        await batch.commit();
        return result;
    };
    return harness;
}

function buildGameLog(count) {
    return Array.from({ length: count }, (_, index) => ({
        text: `Event ${index + 1}`,
        time: '00:01',
        period: 'Q1',
        timestamp: index + 1,
        undoData: {
            type: 'stat',
            playerId: `player-${index + 1}`,
            statKey: 'PTS',
            value: 1,
            isOpponent: false
        }
    }));
}

function buildRoster(count) {
    return Array.from({ length: count }, (_, index) => ({
        id: `player-${index + 1}`,
        name: `Player ${index + 1}`,
        number: String(index + 1)
    }));
}

async function runFinishSave({ eventCount, rosterCount }) {
    const harness = createFirestoreHarness();

    const result = await commitStandardTrackerFinishData({
        db: harness.db,
        runTransaction: harness.runTransaction,
        expectedEpoch: '',
        doc: harness.doc,
        collection: harness.collection,
        teamId: 'team-1',
        gameId: 'game-1',
        currentUserUid: 'coach-1',
        serverTimestamp: () => 'server timestamp',
        gameLog: buildGameLog(eventCount),
        players: buildRoster(rosterCount),
        playerStatsByPlayerId: {},
        columns: ['PTS', 'AST'],
        finalHome: 12,
        finalAway: 10,
        summary: 'Finished cleanly.',
        opponentStats: {}
    });

    return { harness, result };
}

function extractBlockBody(source, marker) {
    const markerIndex = source.indexOf(marker);
    expect(markerIndex).toBeGreaterThan(-1);
    const bodyStart = source.indexOf('{', markerIndex);
    expect(bodyStart).toBeGreaterThan(markerIndex);

    let depth = 0;
    let quote = null;
    let inLineComment = false;
    let inBlockComment = false;
    let escaped = false;

    for (let index = bodyStart; index < source.length; index += 1) {
        const char = source[index];
        const nextChar = source[index + 1];

        if (inLineComment) {
            if (char === '\n') {
                inLineComment = false;
            }
            continue;
        }

        if (inBlockComment) {
            if (char === '*' && nextChar === '/') {
                inBlockComment = false;
                index += 1;
            }
            continue;
        }

        if (quote) {
            if (escaped) {
                escaped = false;
            } else if (char === '\\') {
                escaped = true;
            } else if (char === quote) {
                quote = null;
            }
            continue;
        }

        if (char === '/' && nextChar === '/') {
            inLineComment = true;
            index += 1;
            continue;
        }

        if (char === '/' && nextChar === '*') {
            inBlockComment = true;
            index += 1;
            continue;
        }

        if (char === '"' || char === "'" || char === '`') {
            quote = char;
            continue;
        }

        if (char === '{') {
            depth += 1;
        } else if (char === '}') {
            depth -= 1;
            if (depth === 0) {
                return source.slice(bodyStart + 1, index);
            }
        }
    }

    throw new Error(`Could not extract block body for marker: ${marker}`);
}

async function runBodyWithContext(body, context) {
    const runtime = {
        structuredClone,
        Array,
        Boolean,
        Date,
        Error,
        JSON,
        Math,
        Number,
        Object,
        Promise,
        String,
        isNaN,
        parseFloat,
        parseInt,
        ...context
    };
    return runInNewContext(`(async () => { ${body} })()`, runtime);
}

describe('standard tracker finish batch limits', () => {
    it('chunks game logs and aggregated stat writes before final game update', async () => {
        const { harness, result } = await runFinishSave({
            eventCount: 499,
            rosterCount: 905
        });

        expect(result.eventBatchSizes).toEqual([499]);
        expect(result.aggregatedStatsBatchSizes).toEqual([450, 450, 450, 450, 10]);
        expect(result.gameUpdateBatchSize).toBe(1);
        expect(harness.batches).toHaveLength(7);

        const [eventBatch, ...secondaryBatches] = harness.batches;
        const gameUpdateBatch = secondaryBatches.pop();
        expect(eventBatch.commitCount).toBe(1);
        expect(eventBatch.operations).toHaveLength(499);
        expect(eventBatch.operations.every((op) => op.type === 'set')).toBe(true);

        expect(secondaryBatches.map((batch) => batch.operations.length)).toEqual([450, 450, 450, 450, 10]);
        secondaryBatches.forEach((batch) => {
            expect(batch.commitCount).toBe(1);
            expect(batch.operations.every((op) => ['set', 'delete'].includes(op.type))).toBe(true);
        });
        expect(secondaryBatches[0].operations.slice(0, 2)).toEqual([
            expect.objectContaining({ type: 'set', ref: { path: 'teams/team-1/games/game-1/aggregatedStats/player-1' } }),
            expect.objectContaining({ type: 'delete', ref: { path: 'teams/team-1/games/game-1/privatePlayerStats/player-1' } })
        ]);
        expect(secondaryBatches.flatMap((batch) => batch.operations).filter((op) => op.type === 'delete')).toHaveLength(905);
        expect(gameUpdateBatch.operations).toEqual([
            expect.objectContaining({
                type: 'update',
                ref: { path: 'teams/team-1/games/game-1' },
                data: expect.objectContaining({
                    status: 'completed'
                })
            })
        ]);
        expect(gameUpdateBatch.operations[0].data).not.toHaveProperty('liveStatus');
    });

    it('preserves zero-stat DNP participation metadata when resaving standard tracker games', async () => {
        const harness = createFirestoreHarness();

        await commitStandardTrackerFinishData({
            db: harness.db,
            runTransaction: harness.runTransaction,
        expectedEpoch: '',
            doc: harness.doc,
            collection: harness.collection,
            teamId: 'team-1',
            gameId: 'game-1',
            currentUserUid: 'coach-1',
            serverTimestamp: () => 'server timestamp',
            gameLog: [],
            players: [
                { id: 'p1', name: 'Ava', number: '3' },
                { id: 'p2', name: 'Ben', number: '8' },
                { id: 'p3', name: 'Cam', number: '11' }
            ],
            playerStatsByPlayerId: {
                p1: { pts: 6, ast: 1 },
                p3: { pts: 0, ast: 0 }
            },
            playerParticipationByPlayerId: {
                p3: { participated: false, participationStatus: 'did-not-appear', didNotPlay: true }
            },
            columns: ['PTS', 'AST'],
            finalHome: 6,
            finalAway: 4,
            summary: 'Finished cleanly.',
            opponentStats: {}
        });

        const statsBatch = harness.batches[0];
        const untouchedWrite = statsBatch.operations.find((op) => op.ref.path === 'teams/team-1/games/game-1/aggregatedStats/p2');
        const explicitZeroStatWrite = statsBatch.operations.find((op) => op.ref.path === 'teams/team-1/games/game-1/aggregatedStats/p3');

        expect(untouchedWrite.data).toEqual({
            liveStatsVersion: 1, liveStatsEpoch: '',
            playerName: 'Ben',
            playerNumber: '8',
            participated: false,
            participationStatus: 'did-not-appear',
            participationSource: 'standard-tracker-finish',
            didNotPlay: true,
            stats: { pts: 0, ast: 0 }
        });
        expect(hasPlayerProfileParticipation(untouchedWrite.data)).toBe(false);
        expect(explicitZeroStatWrite.data).toEqual({
            liveStatsVersion: 1, liveStatsEpoch: '',
            playerName: 'Cam',
            playerNumber: '11',
            participated: false,
            participationStatus: 'did-not-appear',
            participationSource: 'standard-tracker-finish',
            didNotPlay: true,
            stats: { pts: 0, ast: 0 }
        });
        expect(hasPlayerProfileParticipation(explicitZeroStatWrite.data)).toBe(false);
    });

    it('writes private player stats to manager-only docs when finishing a standard tracker game', async () => {
        const harness = createFirestoreHarness();

        await commitStandardTrackerFinishData({
            db: harness.db,
            runTransaction: harness.runTransaction,
        expectedEpoch: '',
            doc: harness.doc,
            collection: harness.collection,
            teamId: 'team-1',
            gameId: 'game-1',
            currentUserUid: 'coach-1',
            serverTimestamp: () => 'server timestamp',
            gameLog: [],
            players: [{ id: 'p1', name: 'Ava', number: '3' }],
            playerStatsByPlayerId: { p1: { pts: 8, effort: 4 } },
            columns: ['PTS', 'EFFORT'],
            statTrackerConfig: {
                columns: ['PTS', 'EFFORT'],
                statDefinitions: [
                    { label: 'PTS', acronym: 'PTS' },
                    { label: 'Coach Effort', acronym: 'EFFORT', id: 'effort', visibility: 'private', scope: 'player' }
                ]
            },
            finalHome: 8,
            finalAway: 6,
            summary: 'Finished cleanly.',
            opponentStats: {}
        });

        const statsBatch = harness.batches[0];
        expect(statsBatch.operations).toEqual([
            expect.objectContaining({
                ref: { path: 'teams/team-1/games/game-1/aggregatedStats/p1' },
                data: expect.objectContaining({ stats: { pts: 8 } })
            }),
            expect.objectContaining({
                ref: { path: 'teams/team-1/games/game-1/privatePlayerStats/p1' },
                data: expect.objectContaining({ stats: { effort: 4 } })
            })
        ]);
    });

    it('deletes stale private player stats when the current finish has no private data', async () => {
        const harness = createFirestoreHarness();

        await commitStandardTrackerFinishData({
            db: harness.db,
            runTransaction: harness.runTransaction,
        expectedEpoch: '',
            doc: harness.doc,
            collection: harness.collection,
            teamId: 'team-1',
            gameId: 'game-1',
            currentUserUid: 'coach-1',
            serverTimestamp: () => 'server timestamp',
            gameLog: [],
            players: [{ id: 'p1', name: 'Ava', number: '3' }],
            playerStatsByPlayerId: { p1: { pts: 8 } },
            columns: ['PTS'],
            statTrackerConfig: {
                columns: ['PTS'],
                statDefinitions: [
                    { label: 'PTS', acronym: 'PTS', scope: 'player' }
                ]
            },
            finalHome: 8,
            finalAway: 6,
            summary: 'Finished cleanly.',
            opponentStats: {}
        });

        expect(harness.batches[0].operations).toEqual([
            expect.objectContaining({
                type: 'set',
                ref: { path: 'teams/team-1/games/game-1/aggregatedStats/p1' },
                data: expect.objectContaining({ stats: { pts: 8 } })
            }),
            {
                type: 'delete',
                ref: { path: 'teams/team-1/games/game-1/privatePlayerStats/p1' }
            }
        ]);
    });

    it('chunks more than 500 game logs instead of rejecting the finish', async () => {
        const { harness, result } = await runFinishSave({
            eventCount: 1001,
            rosterCount: 12
        });

        expect(result.eventBatchSizes).toEqual([500, 500, 1]);
        expect(result.aggregatedStatsBatchSizes).toEqual([24]);
        expect(harness.batches.map((batch) => batch.operations.length)).toEqual([500, 500, 1, 24, 1]);
        expect(harness.batches[0].operations[0].ref.path).toBe('teams/team-1/games/game-1/events/finish-log-000001');
        expect(harness.batches[0].operations[499].ref.path).toBe('teams/team-1/games/game-1/events/finish-log-000500');
        expect(harness.batches[1].operations[0].ref.path).toBe('teams/team-1/games/game-1/events/finish-log-000501');
        expect(harness.batches[2].operations[0].ref.path).toBe('teams/team-1/games/game-1/events/finish-log-001001');
        expect(harness.batches.at(-1).operations).toEqual([
            expect.objectContaining({ type: 'update', data: expect.objectContaining({ status: 'completed' }) })
        ]);
        expect(harness.batches.at(-1).operations[0].data).not.toHaveProperty('liveStatus');
    });

    it('preserves beta basketball finish event clocks, jersey numbers, playing time, and DNP status', async () => {
        const harness = createFirestoreHarness();

        await commitStandardTrackerFinishData({
            db: harness.db,
            runTransaction: harness.runTransaction,
        expectedEpoch: '',
            doc: harness.doc,
            collection: harness.collection,
            teamId: 'team-1',
            gameId: 'game-1',
            currentUserUid: 'coach-1',
            serverTimestamp: () => 'server timestamp',
            gameLog: [{ text: 'Ava made a basket', clock: '03:21', period: 'Q4', ts: 99 }],
            players: [
                { id: 'p1', name: 'Ava', num: '23' },
                { id: 'p2', name: 'Ben', num: '12' }
            ],
            playerStatsByPlayerId: {
                p1: { pts: 2, fouls: 1, time: 123000 },
                p2: { pts: 0, fouls: 0, time: 0 }
            },
            columns: ['PTS', 'FOULS'],
            finalHome: 44,
            finalAway: 40,
            summary: 'Finished cleanly.',
            opponentStats: {},
            includeTimeMs: true
        });

        expect(harness.batches[0].operations[0].data).toMatchObject({
            gameTime: '03:21',
            timestamp: 99
        });
        expect(harness.batches[1].operations[0].data).toMatchObject({
            playerName: 'Ava',
            playerNumber: '23',
            participated: true,
            participationStatus: 'appeared',
            timeMs: 123000,
            stats: expect.objectContaining({ pts: 2, fouls: 1 })
        });
        expect(harness.batches[1].operations[1]).toEqual({
            type: 'delete',
            ref: { path: 'teams/team-1/games/game-1/privatePlayerStats/p1' }
        });
        const benWrite = harness.batches[1].operations.find((op) => op.ref.path === 'teams/team-1/games/game-1/aggregatedStats/p2');
        expect(benWrite.data).toMatchObject({
            playerName: 'Ben',
            playerNumber: '12',
            participated: false,
            participationStatus: 'did-not-appear',
            didNotPlay: true,
            timeMs: 0,
            stats: { pts: 0, fouls: 0 }
        });
        expect(harness.batches[1].operations[3]).toEqual({
            type: 'delete',
            ref: { path: 'teams/team-1/games/game-1/privatePlayerStats/p2' }
        });
        expect(hasPlayerProfileParticipation(benWrite.data)).toBe(false);
    });

    it('rejects when a secondary aggregated stats batch fails after primary commit', async () => {
        const statsBatchFailure = new Error('Secondary aggregated stats batch failed');
        const harness = createFirestoreHarness({
            commitFailuresByBatchIndex: {
                2: statsBatchFailure
            }
        });

        await expect(commitStandardTrackerFinishData({
            db: harness.db,
            runTransaction: harness.runTransaction,
        expectedEpoch: '',
            doc: harness.doc,
            collection: harness.collection,
            teamId: 'team-1',
            gameId: 'game-1',
            currentUserUid: 'coach-1',
            serverTimestamp: () => 'server timestamp',
            gameLog: buildGameLog(499),
            players: buildRoster(905),
            playerStatsByPlayerId: {},
            columns: ['PTS', 'AST'],
            finalHome: 12,
            finalAway: 10,
            summary: 'Partially saved before stats failure.',
            opponentStats: {}
        })).rejects.toBe(statsBatchFailure);

        expect(harness.batches).toHaveLength(3);
        expect(harness.batches[0].commitCount).toBe(1);
        expect(harness.batches[1].commitCount).toBe(1);
        expect(harness.batches[2].commitCount).toBe(1);
        expect(harness.batches[0].operations).toHaveLength(499);
        expect(harness.batches[1].operations).toHaveLength(450);
        expect(harness.batches[2].operations).toHaveLength(450);
        expect(harness.batches.some((batch) => batch.operations.some((op) => op.type === 'update'))).toBe(false);
    });

    it('rewrites deterministic finish docs when retrying after the final game update fails', async () => {
        const gameUpdateFailure = new Error('Final game update failed');
        const harness = createFirestoreHarness({
            commitFailuresByBatchIndex: {
                2: gameUpdateFailure
            }
        });
        const finishPayload = {
            db: harness.db,
            runTransaction: harness.runTransaction,
        expectedEpoch: '',
            doc: harness.doc,
            collection: harness.collection,
            teamId: 'team-1',
            gameId: 'game-1',
            currentUserUid: 'coach-1',
            serverTimestamp: () => 'server timestamp',
            gameLog: [
                { text: 'Ava made a basket', clock: '05:11', period: 'Q2', ts: 123 },
                { text: 'Ava drew a foul', clock: '04:58', period: 'Q2', ts: 124 }
            ],
            players: [{ id: 'p1', name: 'Ava', number: '23' }],
            playerStatsByPlayerId: { p1: { pts: 2, effort: 4 } },
            columns: ['PTS', 'EFFORT'],
            statTrackerConfig: {
                columns: ['PTS', 'EFFORT'],
                statDefinitions: [
                    { label: 'PTS', acronym: 'PTS' },
                    { label: 'Coach Effort', acronym: 'EFFORT', id: 'effort', visibility: 'private', scope: 'player' }
                ]
            },
            finalHome: 14,
            finalAway: 12,
            summary: 'Partial finish failed at the end.',
            opponentStats: { opponent: { pts: 12 } }
        };

        await expect(commitStandardTrackerFinishData(finishPayload)).rejects.toBe(gameUpdateFailure);
        const firstAttemptEventPaths = harness.batches[0].operations.map((op) => op.ref.path);
        const firstAttemptStatPaths = harness.batches[1].operations.map((op) => op.ref.path);

        const result = await commitStandardTrackerFinishData({
            ...finishPayload,
            playerStatsByPlayerId: { p1: { pts: 5, effort: 7 } },
            finalHome: 18,
            finalAway: 16,
            summary: 'Retried finish succeeded.'
        });

        expect(result).toMatchObject({
            eventBatchSizes: [2],
            aggregatedStatsBatchSizes: [2],
            gameUpdateBatchSize: 1
        });
        expect(harness.batches).toHaveLength(6);
        expect(harness.batches.map((batch) => batch.commitCount)).toEqual([1, 1, 1, 1, 1, 1]);
        expect(harness.batches[2].operations).toEqual([
            expect.objectContaining({
                type: 'update',
                ref: { path: 'teams/team-1/games/game-1' },
                data: expect.objectContaining({
                    homeScore: 14,
                    awayScore: 12,
                    scoreOrientation: 'team-opponent',
                    summary: 'Partial finish failed at the end.',
                    status: 'completed'
                })
            })
        ]);
        expect(harness.batches[3].operations.map((op) => op.ref.path)).toEqual(firstAttemptEventPaths);
        expect(harness.batches[4].operations.map((op) => op.ref.path)).toEqual(firstAttemptStatPaths);
        expect(harness.batches[3].operations.map((op) => op.ref.path)).toEqual([
            'teams/team-1/games/game-1/events/finish-log-000001',
            'teams/team-1/games/game-1/events/finish-log-000002'
        ]);
        expect(harness.batches[4].operations).toEqual([
            expect.objectContaining({
                ref: { path: 'teams/team-1/games/game-1/aggregatedStats/p1' },
                data: expect.objectContaining({ stats: { pts: 5 } })
            }),
            expect.objectContaining({
                ref: { path: 'teams/team-1/games/game-1/privatePlayerStats/p1' },
                data: expect.objectContaining({ stats: { effort: 7 } })
            })
        ]);
        expect(harness.batches[5].operations).toEqual([
            expect.objectContaining({
                type: 'update',
                ref: { path: 'teams/team-1/games/game-1' },
                data: expect.objectContaining({
                    homeScore: 18,
                    awayScore: 16,
                    summary: 'Retried finish succeeded.',
                    status: 'completed'
                })
            })
        ]);
    });

    it('wires the beta basketball tracker finish path through the tested finish helper', () => {
        const source = readFileSync(new URL('../../js/track-basketball.js', import.meta.url), 'utf8');
        const saveAndCompleteIndex = source.indexOf('async function saveAndComplete()');
        const helperAwaitIndex = source.indexOf('await commitStandardTrackerFinishData({', saveAndCompleteIndex);
        const catchIndex = source.indexOf('} catch (error) {', helperAwaitIndex);

        expect(source).toContain(`import { commitStandardTrackerFinishData, resetStandardTrackerData } from './track-finish.js?v=${releaseVersion('js/track-finish.js')}';`);
        expect(helperAwaitIndex).toBeGreaterThan(saveAndCompleteIndex);
        expect(source.indexOf('includeTimeMs: true', helperAwaitIndex)).toBeGreaterThan(helperAwaitIndex);
        expect(source.indexOf('const batch = writeBatch(db);', saveAndCompleteIndex)).toBe(-1);
        expect(catchIndex).toBeGreaterThan(helperAwaitIndex);
    });

    it('wires the production track.html submit path through the tested finish helper before success-only side effects', () => {
        const source = readFileSync(new URL('../../track.html', import.meta.url), 'utf8');

        expect(source).toContain(`import { commitStandardTrackerFinishData, resetStandardTrackerData } from './js/track-finish.js?v=${releaseVersion('js/track-finish.js')}';`);
        expect(source).toContain('await commitStandardTrackerFinishData({');
        expect(source).toContain('gameState.playerParticipationByPlayerId = data.participation');
        expect(readFileSync(new URL('../../js/classic-player-stat-guard.js', import.meta.url), 'utf8')).toContain('participation[row.id] = { participated, participationStatus, didNotPlay }');

        const helperAwaitIndex = source.indexOf('await commitStandardTrackerFinishData({');
        const participationParamIndex = source.indexOf('playerParticipationByPlayerId: draft.playerParticipationByPlayerId', helperAwaitIndex);
        const successLogIndex = source.indexOf("console.log('Game data saved successfully')", helperAwaitIndex);
        const finishingFlagIndex = source.indexOf('isFinishing = true;', helperAwaitIndex);
        const mailtoRedirectIndex = source.indexOf('window.location.href = mailto;', helperAwaitIndex);
        const gameRedirectIndex = source.indexOf('window.location.href = `game.html#teamId=${teamId}&gameId=${gameId}`;', helperAwaitIndex);
        const catchIndex = source.indexOf('} catch (error) {', helperAwaitIndex);
        const alertIndex = source.indexOf("alert('Error finishing game: ' + error.message);", catchIndex);

        expect(participationParamIndex).toBeGreaterThan(helperAwaitIndex);
        expect(successLogIndex).toBeGreaterThan(helperAwaitIndex);
        expect(finishingFlagIndex).toBeGreaterThan(helperAwaitIndex);
        expect(mailtoRedirectIndex).toBeGreaterThan(helperAwaitIndex);
        expect(gameRedirectIndex).toBeGreaterThan(helperAwaitIndex);
        expect(catchIndex).toBeGreaterThan(helperAwaitIndex);
        expect(alertIndex).toBeGreaterThan(catchIndex);
        expect(participationParamIndex).toBeLessThan(catchIndex);
        expect(successLogIndex).toBeLessThan(catchIndex);
        expect(finishingFlagIndex).toBeLessThan(catchIndex);
        expect(mailtoRedirectIndex).toBeLessThan(catchIndex);
        expect(gameRedirectIndex).toBeLessThan(catchIndex);
    });

    it.each([false, true])('guards a pending Beta finish and retries after failure (email=%s)', async sendEmail => {
        const source = readFileSync(new URL('../../js/track-basketball.js', import.meta.url), 'utf8');
        const body = extractBlockBody(source, 'async function saveAndComplete()');
        const finishError = new Error('Firestore rejected finalization');
        const commitStandardTrackerFinishDataMock = vi.fn().mockRejectedValue(finishError);
        const alertMock = vi.fn();
        const setTimeoutMock = vi.fn();
        const navigate = vi.fn();
        const context = {
            addLog: vi.fn(),
            alert: alertMock,
            collection: vi.fn(),
            commitStandardTrackerFinishData: commitStandardTrackerFinishDataMock,
            console: { error: vi.fn(), log: vi.fn() },
            currentConfig: { columns: ['PTS', 'AST'] },
            currentGame: { opponent: 'Wildcats', status: 'scheduled' },
            currentGameId: 'game-1',
            currentTeam: { name: 'Tigers', notificationEmail: 'coach@example.com' },
            currentTeamId: 'team-1',
            currentUser: { uid: 'coach-1', email: 'coach@example.com' },
            db: {},
            doc: vi.fn(),
            els: {
                homeFinal: { value: '42' },
                awayFinal: { value: '39' },
                notesFinal: { value: 'Closed strong.' },
                finishSendEmail: { checked: sendEmail },
                panelFin: { classList: { contains: () => false } }, finishSave: { disabled: false }
            },
            finishSummaryDraft: createFinishSummaryDraft(
                { addEventListener() {} }, { addEventListener() {} }),
            generateEmailBody: vi.fn(() => 'Email body'),
            getGame: vi.fn().mockResolvedValue({ status: 'scheduled' }),
            isCancelledGame: vi.fn(() => false),
            trackerBusy: false,
            trackerNeedsReload: false,
            setTrackerBusy: vi.fn(),
            isFinishing: false,
            parseInt,
            resolveFinalScoreForCompletion: vi.fn(({ requestedHome, requestedAway }) => ({
                home: requestedHome,
                away: requestedAway,
                reconciled: false,
                mismatch: false
            })),
            resolveSummaryRecipient: vi.fn(() => 'coach@example.com'),
            roster: [{ id: 'p1', name: 'Ava', num: '3' }],
            setTimeout: setTimeoutMock,
            state: {
                away: 39,
                home: 42,
                log: [{ text: 'Ava made a basket', clock: '00:15', period: 'Q4' }],
                opp: [{ id: 'opp-1', name: 'Opponent', number: '5', stats: { pts: 4, fouls: 1 } }],
                scoreLogIsComplete: true,
                stats: { p1: { pts: 12, ast: 3, time: 90000 } }
            },
            window: { location: { set href(destination) { navigate(destination); } } },
            runTransaction: vi.fn(),
            serverTimestamp: vi.fn(),
            getLiveStatsEpoch: () => '',
            writeBatch: vi.fn(),
            visit: { ready: true, guard: await loadedGuard({ status: 'scheduled' }, { beta: true }), teamId: 'team-1', gameId: 'game-1', uid: 'coach-1' },
            owns: scope => scope?.gameId === 'game-1'
        };

        await runBodyWithContext(body, context);

        expect(commitStandardTrackerFinishDataMock).toHaveBeenCalledWith(expect.objectContaining({
            includeTimeMs: true,
            finalHome: 42,
            finalAway: 39
        }));
        expect(alertMock).toHaveBeenCalledWith('Error finishing game: Firestore rejected finalization');
        expect(context.isFinishing).toBe(false);
        expect(navigate).not.toHaveBeenCalled();
        expect(context.els.finishSave.disabled).toBe(false);
        expect(context.els.notesFinal.value).toBe('Closed strong.');
        expect(setTimeoutMock).not.toHaveBeenCalled();
        expect(context.generateEmailBody).not.toHaveBeenCalled();
        expect(context.resolveSummaryRecipient).not.toHaveBeenCalled();

        let resolveSave;
        commitStandardTrackerFinishDataMock.mockReturnValue(new Promise(resolve => { resolveSave = resolve; }));
        const pending = runBodyWithContext(body, context);
        const duplicate = runBodyWithContext(body, context);
        expect(context.els.finishSave.disabled).toBe(true);
        await duplicate;
        await vi.waitFor(() => expect(commitStandardTrackerFinishDataMock).toHaveBeenCalledTimes(2));
        expect(navigate).not.toHaveBeenCalled();
        resolveSave();
        await pending;
        expect(context.els.finishSave.disabled).toBe(true);
        if (sendEmail) {
            expect(navigate).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/^mailto:/));
            expect(setTimeoutMock).toHaveBeenCalledTimes(1);
            setTimeoutMock.mock.calls[0][0]();
            expect(navigate).toHaveBeenCalledTimes(2);
        } else {
            expect(setTimeoutMock).not.toHaveBeenCalled();
            expect(navigate).toHaveBeenCalledTimes(1);
        }
        expect(navigate).toHaveBeenLastCalledWith(gameDestination);
    });
});

const gameDestination = 'game.html#teamId=team-1&gameId=game-1';
const teamName = 'Synthetic North & South Regional Practice Team';
const opponentName = 'Synthetic East + West Regional Practice Team';

function expectDraft(url, recipient) {
    const draft = new URL(url);
    expect(draft.protocol).toBe('mailto:');
    expect(draft.pathname).toBe(recipient);
    expect(draft.searchParams.get('subject')).toBe(`${teamName} vs ${opponentName} - Game Summary`);
    expect(draft.searchParams.get('body')).toContain(
        `Opponent: ${opponentName}\nFinal Score: 21 - 18\n`
    );
}

async function setupFinishDialog({ notificationEmail = 'team@example.test', summary = 'Synthetic draft' } = {}) {
    const source = readFileSync(new URL('../../track.html', import.meta.url), 'utf8');
    const checkbox = source.match(/<input\b[^>]*\bid="sendEmailCheckbox"[^>]*>/)[0];
    const element = (properties = {}) => ({
        disabled: false,
        addEventListener(event, callback) { this[event] = callback; },
        ...properties
    });
    const classes = new Set(['hidden']);
    const saveButton = element();
    const cancelButton = element();
    const elements = {
        'player-stat-status': { parentNode: { prepend() {} } },
        'finish-modal': { classList: { contains: classes.has.bind(classes), add: classes.add.bind(classes), remove: classes.delete.bind(classes) } },
        'finish-btn': element(),
        'cancel-finish': cancelButton,
        'standard-tracker': element(),
        'finish-form': element({ append() {}, querySelector: () => saveButton }),
        finalHomeScore: element(),
        finalAwayScore: element(),
        gameSummary: element({ value: summary, addEventListener(event, callback) {
            const previous = this[event];
            this[event] = () => { previous?.(); callback(); };
        } }),
        'update-report-summary': element({ checked: false }),
        sendEmailCheckbox: { checked: /\schecked\b/.test(checkbox) },
        emailPreview: {}
    };
    const commit = vi.fn().mockResolvedValue(undefined);
    const getGame = vi.fn().mockResolvedValue({ status: 'scheduled' });
    const navigate = vi.fn();
    let beforeUnload;
    let location = 'track.html#teamId=team-1&gameId=game-1';
    const alert = vi.fn();
    const setTimeout = vi.fn();
    const preventDefault = vi.fn();
    const start = source.indexOf('// Finish Game Logic');
    const end = source.indexOf("document.getElementById('startBtn').addEventListener", start);
    const { manualEmail, isFinishing } = await runBodyWithContext(`
        let trackerBusy = false, trackerNeedsReload = false, trackerReady = true;
        ${source.slice(source.indexOf('        function isTrackerInputBlocked('), source.indexOf('        async function clearTrackedGame('))}
        let isFinishing = false, reportTimeout;
        const visit = { guard, teamId: currentTeamId, gameId: currentGameId, uid: currentUser.uid };
        const owns = scope => visit === scope;
        const assertVisit = scope => { if (!owns(scope)) throw Error('Unexpected visit'); };
        ${source.slice(source.indexOf('        function visitTransaction('), source.indexOf('        function retireVisit('))}
        ${source.slice(source.indexOf('        function checkGameActivity('), source.indexOf("        window.addEventListener('beforeunload'"))}
        const finishSummaryDraft = createFinishSummaryDraft(
            document.getElementById('gameSummary'), document.getElementById('update-report-summary'));
        function generateEmailBody(finalHomeScore, finalAwayScore, summary = '', clock = getGameTime()) {
            ${extractBlockBody(source, 'function generateEmailBody(finalHomeScore, finalAwayScore, summary = \'\', clock = getGameTime())')}
        }
        function manualEmail() {
            ${extractBlockBody(source, 'function emailSummary()')}
        }
        ${source.slice(start, end)}
        window.addEventListener('beforeunload', (event) => {
            ${extractBlockBody(source, "window.addEventListener('beforeunload', (event) => {")}
        });
        return { manualEmail, isFinishing: () => isFinishing };
    `, {
        alert, guard: await loadedGuard({ status: 'scheduled' }, {
            getDocFromServer: async ref => snapshot(ref, await getGame()),
            isCancelledGame: game => game.status === 'cancelled',
            onCancelled: new Function('alert', 'window', 'owns', 'scope', 'teamId',
                'return () => {' + extractBlockBody(source, 'onCancelled()') + '}')(
                alert, { location: { set href(url) { navigate(url); } } }, () => true, {}, 'team-1')
        }),
        applyAISummaryAvailability: vi.fn(),
        awayScore: 18,
        collection: vi.fn(),
        createFinishSummaryDraft,
        commitStandardTrackerFinishData: commit,
        console: { error: vi.fn(), log: vi.fn() },
        currentConfig: { columns: ['PTS'] },
        currentGame: { opponent: opponentName, status: 'scheduled' },
        currentGameId: 'game-1',
        currentTeam: { name: teamName, notificationEmail },
        currentTeamId: 'team-1',
        currentUser: { uid: 'scorer-1', email: 'scorer@example.test' },
        db: {},
        doc: vi.fn(),
        document: { getElementById: (id) => elements[id] },
        gameState: { startTime: null, elapsed: 0, gameLog: [], opponentStats: {}, playerStats: {} },
        getGame,
        getGameTime: () => '00:00',
        getLiveStatsEpoch: () => '',
        homeScore: 21,
        isAISummaryEnabled: () => false,
        isCancelledGame: ({ status }) => status === 'cancelled',
        opponentPlayers: [],
        players: [],
        resolveSummaryRecipient,
        runTransaction: vi.fn(),
        serverTimestamp: vi.fn(),
        setTimeout,
        window: {
            addEventListener: (event, listener) => {
                if (event === 'beforeunload') beforeUnload = listener;
            },
            location: {
                set href(destination) {
                    navigate(destination);
                    const event = { preventDefault: vi.fn() };
                    beforeUnload(event);
                    // Simulate choosing Stay whenever the unsaved-activity prompt appears.
                    if (!event.preventDefault.mock.calls.length) location = destination;
                }
            }
        }
    });
    return {
        alert, cancelButton, commit, elements, getGame, isFinishing, manualEmail, navigate, preventDefault, saveButton, setTimeout,
        location: () => location,
        isHidden: () => classes.has('hidden'),
        open: () => elements['finish-btn'].click(),
        cancel: () => cancelButton.click(),
        submit: () => elements['finish-form'].submit({ preventDefault })
    };
}

describe('standard tracker Finish Game email opt-in', () => {
    it('renders an unchecked checkbox with its existing label', () => {
        const source = readFileSync(new URL('../../track.html', import.meta.url), 'utf8');
        expect(source.match(/<input\b[^>]*\bid="sendEmailCheckbox"[^>]*>/)[0]).not.toMatch(/\schecked\b/);
        expect(source).toMatch(/<label for="sendEmailCheckbox"[^>]*>Send game summary\s+email<\/label>/);
    });

    it.each(['untouched', 'checked then cleared', 'opted in then cancelled'])(
        'finishes directly with no mail when the checkbox is %s', async (choice) => {
            const h = await setupFinishDialog();
            const email = h.elements.sendEmailCheckbox;
            h.open();
            if (choice !== 'untouched') email.checked = true;
            if (choice === 'checked then cleared') email.checked = false;
            if (choice === 'opted in then cancelled') {
                h.cancel();
                expect(h.isHidden()).toBe(true);
                expect(h.commit).not.toHaveBeenCalled();
                expect(h.navigate).not.toHaveBeenCalled();
                h.open();
            }
            expect(email.checked).toBe(false);
            expect(h.elements.gameSummary.value).toBe('Synthetic draft');
            await vi.waitFor(() => expect(h.elements.emailPreview.textContent).toContain('Synthetic draft'));
            await h.submit();
            expect(h.commit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
                finalHome: 21, finalAway: 18, summary: undefined
            }));
            expect(h.navigate.mock.calls).toEqual([[gameDestination]]);
            expect(h.setTimeout).not.toHaveBeenCalled();
        }
    );

    it.each(['team@example.test', ''])(
        'requests one recap after a successful save with recipient preference %j', async (notificationEmail) => {
            const h = await setupFinishDialog({ notificationEmail, summary: '' });
            let finishSave;
            h.commit.mockReturnValueOnce(new Promise((resolve) => { finishSave = resolve; }));
            h.open();
            h.elements.sendEmailCheckbox.checked = true;
            const pending = h.submit();
            // A scripted or keyboard submit can still reach the handler with Save disabled.
            const duplicate = h.submit();
            h.cancel();
            h.open();
            expect(h.isHidden()).toBe(false);
            expect(h.elements.sendEmailCheckbox.checked).toBe(true);
            expect(h.saveButton.disabled).toBe(true);
            expect(h.cancelButton.disabled).toBe(true);
            expect(h.getGame).toHaveBeenCalledTimes(4);
            await duplicate;
            await vi.waitFor(() => expect(h.commit).toHaveBeenCalledTimes(1));
            expect(h.navigate).not.toHaveBeenCalled();
            // The choice is captured at submit, not after the awaited save.
            h.elements.sendEmailCheckbox.checked = false;
            finishSave();
            await pending;
            await h.submit();
            expect(h.commit).toHaveBeenCalledTimes(1);
            expect(h.navigate).toHaveBeenCalledTimes(1);
            expectDraft(h.navigate.mock.calls[0][0], notificationEmail || 'scorer@example.test');
            expect(h.setTimeout).toHaveBeenCalledExactlyOnceWith(expect.any(Function), 500);
            h.setTimeout.mock.calls[0][0]();
            expect(h.navigate.mock.calls.slice(1)).toEqual([[gameDestination]]);
        }
    );

    it('can close Finish after choosing Stay at the cancelled-game schedule redirect', async () => {
        const h = await setupFinishDialog();
        h.getGame.mockResolvedValue({ status: 'cancelled' });
        h.open();
        h.elements.sendEmailCheckbox.checked = true;
        await h.submit();
        expect(h.alert).toHaveBeenCalledWith('Cancelled games cannot be completed. Restore or reschedule the game before saving stats.');
        expect(h.commit).not.toHaveBeenCalled();
        expect(h.navigate.mock.calls).toEqual([['edit-schedule.html#teamId=team-1']]);
        expect(h.setTimeout).not.toHaveBeenCalled();
        expect(h.location()).toBe('track.html#teamId=team-1&gameId=game-1');
        expect(h.isHidden()).toBe(false);
        expect(h.saveButton.disabled).toBe(false);
        expect(h.cancelButton.disabled).toBe(false);
        h.cancel();
        expect(h.isHidden()).toBe(true);
    });

    it.each(['Firestore rejected finalization', 'Offline'])(
        'leaves the tracker usable after a failed save (%s), with no mail on an untouched retry', async (message) => {
            const h = await setupFinishDialog();
            h.commit.mockRejectedValueOnce(new Error(message));
            h.open();
            h.elements.sendEmailCheckbox.checked = true;
            await h.submit();
            expect(h.preventDefault).toHaveBeenCalledTimes(1);
            expect(h.alert).toHaveBeenCalledWith('Error finishing game: ' + message);
            expect(h.isFinishing()).toBe(false);
            expect(h.isHidden()).toBe(false);
            expect(h.navigate).not.toHaveBeenCalled();
            expect(h.setTimeout).not.toHaveBeenCalled();
            expect(h.saveButton.disabled).toBe(false);
            expect(h.cancelButton.disabled).toBe(false);

            h.cancel();
            h.open();
            expect(h.elements.sendEmailCheckbox.checked).toBe(false);
            expect(h.elements.gameSummary.value).toBe('Synthetic draft');
            await h.submit();
            expect(h.commit).toHaveBeenCalledTimes(2);
            expect(h.navigate.mock.calls).toEqual([[gameDestination]]);
        }
    );

    it('keeps preview edits separate from the manual email action and encodes its draft', async () => {
        const h = await setupFinishDialog();
        h.open();
        h.elements.gameSummary.value = 'Edited preview & notes';
        h.elements.gameSummary.input();
        await vi.waitFor(() => expect(h.elements.emailPreview.textContent).toContain('Edited preview & notes'));
        expect(h.navigate).not.toHaveBeenCalled();
        h.manualEmail();
        expect(h.navigate).toHaveBeenCalledTimes(1);
        expectDraft(h.navigate.mock.calls[0][0], 'team@example.test');
        expect(h.commit).not.toHaveBeenCalled();
    });
});
