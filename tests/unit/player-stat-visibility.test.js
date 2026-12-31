import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import fixtures from '../fixtures/player-stat-visibility.json';
import * as classic from '../../js/player-stat-visibility.js';
import * as app from '../../apps/app/src/lib/adapters/legacyPlayerStatVisibility';
import { buildStatTrackerConfigPayload, createStatTrackerConfigDraft } from '../../apps/app/src/lib/statTrackerConfigEditor';
import { buildStandardTrackerColumns } from '../../apps/app/src/lib/standardTrackerViewModel';
import { getLiveStatsEpoch } from '../../js/live-aggregate-stats.js';
import { normalizeStatKey } from '../../js/post-game-stat-editor.js';
import { normalizeStatTrackerConfig, parseAdvancedStatDefinitions, splitPlayerStatsByVisibility } from '../../js/stat-leaderboards.js';

const save = config => buildStatTrackerConfigPayload(createStatTrackerConfigDraft(config));
const cell = (label, key = normalizeStatKey(label)) => ({ label, key });
const wr = cell('WR');
const points = cell('PTS');
const hidden = { id: 'effort', visibility: 'private' };
const effort = { ...hidden, label: 'WR' };
const raw = fixtures.privateOverride.config;
const refused = { ok: false };
const gamePath = 'teams/t/games/g';
const configPath = 'teams/t/statTrackerConfigs/c';
const scope = () => ({
    uid: 'u', session: 's', generation: 1, teamId: 't', gameId: 'g', gamePath,
    configId: 'c', configPath, config: structuredClone(raw), epoch: ''
});
function exact(path, data) {
    return { path, id: path.split('/').at(-1), exists: true, full: true, source: 'server',
        metadata: { fromCache: false, hasPendingWrites: false }, data };
}
function reads(current, game = { statTrackerConfigId: 'c' }, config = raw) {
    return { current: () => current, getLiveStatsEpoch,
        readGame: vi.fn(async () => exact(gamePath, game)),
        readConfig: vi.fn(async () => exact(configPath, config)) };
}

it('matches the tracker document identity contract for assigned paths', async () => {
    const source = readFileSync('js/tracker-launch.js', 'utf8');
    const valid = new Function(source.slice(source.indexOf('function documentId('), source.indexOf('function routeId('))
        + '; return documentId;')();
    for (const affix of ['', 'x', '__', '.', ' ', 'X Y', 'é', 'x'.repeat(1499)]) {
        for (const char of ['.', '/', ' ', '__', 'a', 'é', '🟢', '\udfff', '\n', '\0', '%', 'A']) {
            for (const configId of [affix + char, char + affix, affix + char + affix]) {
                const path = 'teams/t/statTrackerConfigs/' + configId;
                const current = { ...scope(), configId, configPath: path };
                const deps = reads(current, { statTrackerConfigId: configId });
                deps.readConfig.mockResolvedValueOnce(exact(path, raw));
                expect(await classic.checkPlayerStatFreshness(current, deps)).toBe(valid(configId) ? 'ready' : 'not-ready');
            }
        }
    }
});

for (const [client, api] of Object.entries({ classic, app })) describe(client, () => {
    const { buildPlayerStatPolicy: build, preparePlayerStats: prepare, projectStaffStats: project,
        canUsePlayerStatRoute: route, checkPlayerStatFreshness: check } = api;
    const policy = (...statDefinitions) => build({ statDefinitions });
    it('validates the original before expansion', () => {
        for (const { config, valid } of Object.values(fixtures)) expect(build(config).ok).toBe(valid);
        for (const columns of [null, {}, [1], [' '], Array(1)]) expect(build({ columns })).toEqual(refused);
        for (const statDefinitions of [null, {}, [null], [{ ...effort, scope: '' }], Array(1)]) {
            expect(build({ statDefinitions })).toEqual(refused);
        }
        expect(route(build(null), [], 'adapted')).toEqual(refused);
        expect(route(build({}), [cell('Empty', '!!!')], 'split')).toEqual(refused);
        expect(prepare(policy({ ...hidden, id: '__proto__' }), [], { p: { ['__proto__']: 1 } })).toEqual(refused);
    });

    it('reopens and splits each writer shape twice with exactly one cell per metric', () => {
        for (const [label, id] of [['WR', 'effort'], ['REB', 'rebound']]) {
            const config = { name: 'Grid', columns: ['PTS', label], statDefinitions:
                parseAdvancedStatDefinitions(label + '=' + id + ' | visibility=private') };
            const next = save(config);
            for (const source of [config, normalizeStatTrackerConfig(config), JSON.parse(JSON.stringify(next)), save(next)]) {
                const p = build(source);
                const key = label.toLowerCase();
                for (const grid of [[points, cell(label)], [points, cell(label, id)], buildStandardTrackerColumns(source)]) {
                    expect(grid).toHaveLength(2);
                    expect(route(p, grid, 'adapted')).toEqual({ ok: true });
                    for (const input of [{ PTS: 3, [label]: 1 }, { pts: 3, [id]: 1 }]) {
                        const record = { score: 3, clock: 15, participation: ['p1'], players: { p1: input, p2: { [key]: -2, ast: 7 }, p3: {} } };
                        const before = structuredClone(record);
                        const first = prepare(p, grid, record.players);
                        expect(first.ok).toBe(true);
                        expect(first.players.p2).toEqual({ [id]: -2, ast: 7 });
                        expect(first.players.p3).toEqual({});
                        const pair = splitPlayerStatsByVisibility(source, first.players.p1);
                        expect(pair).toEqual({ publicStats: { pts: 3 }, privateStats: { [id]: 1 } });
                        const read = project(p, grid, pair);
                        expect(read).toEqual({ ok: true, stats: { pts: 3, [grid[1].key]: 1 } });
                        const again = prepare(p, grid, { p1: read.stats });
                        expect(splitPlayerStatsByVisibility(source, again.players.p1)).toEqual(pair);
                        expect(record).toEqual(before);
                    }
                }
            }
        }
    });

    it('preserves public defaults, team-only and all-private grids, and derived aliases', () => {
        for (const config of [{}, fixtures.legacy.config, { statDefinitions: [{ ...effort, scope: 'team' }] }]) {
            expect(route(build(config), [wr], 'public')).toEqual({ ok: true });
            expect(prepare(build(config), [wr], { p: { WR: 1 } }).players.p).toEqual({ WR: 1 });
        }
        const config = { columns: ['Rate'], statDefinitions: [{ ...hidden, label: 'Rate', acronym: 'RT', formula: 'PTS/2' }] };
        for (const source of [config, save(config), save(save(config))]) {
            const result = prepare(build(source), [cell('Rate')], { p: { RT: -1 } });
            expect(splitPlayerStatsByVisibility(source, result.players.p)).toEqual({ publicStats: {}, privateStats: { effort: -1 } });
            expect(prepare(build(source), [cell('Rate')], { p: {} }).players.p).toEqual({});
        }
    });

    it('selects own canonical zero or identical alias values without overwriting either input', () => {
        const p = build(raw);
        const marker = Object.freeze({});
        for (const value of [marker, -1, NaN]) {
            expect(prepare(p, [wr], { a: { WR: value, wr: value } }).players.a.effort).toBe(value);
            expect(project(p, [wr], { publicStats: { wr: value }, privateStats: { WR: value } }).stats.wr).toBe(value);
        }
        expect(prepare(p, [wr], { a: { effort: 0, wr: 2, WR: 3 } }).players.a).toEqual({ effort: 0 });
        expect(project(p, [wr], { publicStats: { wr: 8 }, privateStats: { effort: 0 } }).stats).toEqual({ wr: 0 });
        expect(project(p, [wr], { publicStats: { ast: 2, pts: 3 }, privateStats: { ast: 4 } }))
            .toEqual({ ok: false, stats: { pts: 3 } });
        for (const [a, b] of [[marker, {}], [0, -0], [1, '1']]) {
            expect(prepare(p, [wr], { first: { pts: 1 }, last: { WR: a, wr: b } })).toEqual(refused);
            expect(project(p, [wr], { publicStats: { pts: 2, WR: a }, privateStats: { WR: b } }))
                .toEqual({ ok: false, stats: { pts: 2 } });
        }
    });

    it('binds original and actual keys before dedupe and checks real split compatibility', () => {
        for (const row of [effort, { ...hidden, acronym: 'WR', label: 'Work' }, { ...hidden, id: 'wr', label: 'Work' }]) {
            const peer = { id: 'other', label: 'WR' };
            for (const statDefinitions of [[row], [row, peer], [peer, row]]) {
                const config = { columns: ['WR'], statDefinitions };
                const p = build(config);
                const react = buildStandardTrackerColumns(config)[0];
                for (const col of [wr, react, cell('WR', row.id)]) {
                    expect(route(p, [col], 'public')).toEqual(refused);
                    const split = splitPlayerStatsByVisibility(config, { [col.key]: 1 });
                    expect(route(p, [col], 'split').ok).toBe(split.privateStats[row.id] === 1);
                    expect(prepare(p, [col], { a: { [col.key]: 2 } }).players.a).toEqual({ [row.id]: 2 });
                    expect(project(p, [col], { publicStats: {}, privateStats: { [row.id]: 2 } }).stats).toEqual({ [col.key]: 2 });
                }
                expect(route(p, [wr, react], 'adapted')).toEqual(refused);
                expect(route(p, [points], 'public')).toEqual({ ok: true });
            }
        }
    });

    it('accounts for actual storage aliases and excludes conflicting writable pairs on read', () => {
        const p = policy(effort);
        const mapped = cell('WR', 'custom');
        expect(prepare(p, [mapped], { a: { CUSTOM: 2 } }).players.a).toEqual({ effort: 2 });
        expect(route(p, [mapped, cell('Other', 'custom')], 'adapted')).toEqual(refused);
        expect(project(p, [wr, mapped], { publicStats: { pts: 1 }, privateStats: { effort: 2 } }))
            .toEqual({ ok: false, stats: { pts: 1 } });
        const conflict = policy(effort, { ...hidden, id: 'rate', label: 'Effort' });
        expect(prepare(conflict, [wr], { a: { WR: 1 } })).toEqual(refused);
        expect(prepare(conflict, [], { a: { WR: 1 } })).toEqual(refused);
        for (const col of [cell('Points', 'pts'), cell('Fouls', 'fouls')]) {
            for (const label of [col.label, col.key]) {
                expect(route(policy({ ...hidden, label }), [col], 'public')).toEqual(refused);
            }
        }
    });

    it('matches exact forms, including implicit controls, but not lookalikes', () => {
        for (const label of ['Work_Rate', ' Work Rate ', 'Work-Rate', 'A'.repeat(180), 'PTS', 'Fouls']) {
            const p = policy({ ...hidden, label });
            for (const key of [normalizeStatKey(label), label.trim().toUpperCase().replace(/\s+/g, '_')]) {
                expect(route(p, [cell(key)], 'public')).toEqual(refused);
                expect(prepare(p, [cell(label, key)], { a: { [key]: 1 } }).players.a).toEqual({ effort: 1 });
            }
            expect(route(p, [cell(label + 'x')], 'public').ok).toBe(true);
        }
    });

    it('keeps ID-only bindings and excludes uncertain captions in either order', () => {
        expect(route(policy(hidden), [cell('Stat')], 'public').ok).toBe(true);
        const blank = { ...hidden, label: ' ', acronym: 'RT' };
        const explicit = { ...blank, label: 'Stat' };
        expect(route(policy(blank), [cell('Stat')], 'public').ok).toBe(true);
        expect(route(policy(explicit), [cell('Stat')], 'adapted').ok).toBe(true);
        for (const rows of [[explicit, blank], [blank, explicit]]) {
            expect(route(policy(...rows), [cell('Stat')], 'adapted')).toEqual(refused);
            expect(route(policy(...rows), [cell('RT')], 'adapted').ok).toBe(true);
        }
        const named = { ...hidden, label: 'Stat', acronym: 'Stat' };
        for (const rows of [[named], [named, hidden], [hidden, named]]) {
            const p = policy(...rows);
            expect(prepare(p, [cell('effort')], { a: { effort: 3 } }).players.a).toEqual({ effort: 3 });
            expect(project(p, [points], { publicStats: { pts: 1, Stat: 3 }, privateStats: {} }))
                .toEqual({ ok: false, stats: { pts: 1 } });
            expect(prepare(p, [points], { a: { pts: 1 }, b: { Stat: 3 } })).toEqual(refused);
        }
        for (const rows of [[effort, { ...effort, id: 'second' }], [{ ...effort, id: 'second' }, effort]]) {
            const p = policy(...rows);
            expect(route(p, [wr], 'adapted')).toEqual(refused);
            expect(route(p, [points], 'public').ok).toBe(true);
            expect(prepare(p, [points], { a: { pts: 1 }, b: { wr: 3 } })).toEqual(refused);
            expect(project(p, [wr], { publicStats: { pts: 1, wr: 3 }, privateStats: {} }).stats).toEqual({ pts: 1 });
        }
        expect(route(policy(effort, { ...hidden, id: 'second' }), [cell('WR', 'second')], 'adapted')).toEqual(refused);
    });

    it('requires exact complete server evidence and validates raw peers', async () => {
        const current = scope();
        const deps = reads(current);
        expect(await check(current, deps)).toBe('ready');
        expect(deps.readGame).toHaveBeenCalledWith(gamePath);
        expect(deps.readConfig).toHaveBeenCalledWith(configPath);
        expect(deps.readGame.mock.invocationCallOrder[0]).toBeLessThan(deps.readConfig.mock.invocationCallOrder[0]);
        for (const read of ['readGame', 'readConfig']) {
            const game = read === 'readGame';
            const doc = exact(game ? gamePath : configPath, game ? { statTrackerConfigId: 'c' } : raw);
            for (const change of [{ path: undefined }, { path: 'other/' + doc.path }, { id: 'other' }, { exists: false },
                { full: undefined }, { full: false }, { source: undefined }, { source: 'cache' }, { metadata: undefined },
                { metadata: {} }, { metadata: { ...doc.metadata, fromCache: true } },
                { metadata: { ...doc.metadata, hasPendingWrites: true } }, { data: null },
                ...['id', 'path', 'teamId', ...(game ? ['gameId'] : ['configId', 'statTrackerConfigId'])].map(key => ({ data: { ...doc.data, [key]: 'other' } }))]) {
                deps[read].mockResolvedValueOnce({ ...doc, ...change });
                expect(await check(current, deps)).toBe('not-ready');
            }
            deps[read].mockRejectedValueOnce(Error('offline'));
            expect(await check(current, deps)).toBe('not-ready');
            expect(await check(current, deps)).toBe('ready');
        }
        for (const statDefinitions of [[{ ...effort, visibility: 'public' }, effort], [{ ...effort, scope: '' }]]) {
            expect(await check(current, reads(current, undefined, { ...raw, statDefinitions }))).toBe('not-ready');
        }
    });

    it('distinguishes verified no assignment from unavailable or malformed evidence', async () => {
        const current = { ...scope(), configId: null, configPath: null, config: null };
        for (const game of [{}, { statTrackerConfigId: null }]) {
            const deps = reads(current, game);
            expect(await check(current, deps)).toBe('unassigned');
            expect(deps.readConfig).not.toHaveBeenCalled();
            expect(await check(scope(), reads(scope(), game))).toBe('not-ready');
        }
        for (const statTrackerConfigId of [undefined, 'c', ' ', '', ' c', 'c/x', 12, false, {}]) {
            const deps = reads(current, { statTrackerConfigId });
            expect(await check(current, deps)).toBe('not-ready');
            expect(deps.readConfig).not.toHaveBeenCalled();
        }
        expect(await check(current, reads(current, { liveResetAt: 'bad' }))).toBe('not-ready');
    });

    it('uses the replay epoch without treating malformed reset evidence as no reset', async () => {
        for (const markers of [{ liveResetEventId: null, liveResetAt: null }, { liveResetEventId: 'r', liveResetAt: 'bad' },
            { liveResetAt: '2025-01-01T02:00:00+02:00' }, { liveResetAt: { toMillis: () => 123 } }]) {
            const current = { ...scope(), epoch: getLiveStatsEpoch(markers) };
            const game = { ...markers, statTrackerConfigId: 'c' };
            expect(await check(current, reads(current, game))).toBe('ready');
            expect(await check(current, reads(current, { ...game, liveResetEventId: 'new' }))).toBe('not-ready');
        }
        for (const markers of [{ liveResetAt: 'bad' }, { liveResetAt: 0 }, { liveResetAt: [] }, { liveResetAt: [2024] },
            { liveResetEventId: ' ' }, { liveResetEventId: false, liveResetAt: 123 }]) {
            const current = { ...scope(), epoch: getLiveStatsEpoch(markers) };
            expect(await check(current, reads(current, { ...markers, statTrackerConfigId: 'c' }))).toBe('not-ready');
        }
    });

    it('compares effective provenance, implicit copies, formulas and explicit order', async () => {
        const compare = (config, fresh) => {
            const current = { ...scope(), config };
            return check(current, reads(current, undefined, fresh));
        };
        expect(await compare(raw, save(save(raw)))).toBe('ready');
        const config = { columns: ['B', 'A'], statDefinitions: [{ id: 'a', label: 'A', formula: 'PTS/2' }, { ...effort, id: 'b' }] };
        const [a, b] = config.statDefinitions;
        for (const rows of [[b, a], [{ ...a, formula: 'PTS/3' }, b]]) {
            expect(await compare(config, { ...config, statDefinitions: rows })).toBe('not-ready');
        }
        expect(await compare(raw, { ...raw, columns: ['PTS', 'WR'] })).toBe('not-ready');
        expect(await compare({ statDefinitions: [effort] }, { statDefinitions: [{ ...effort, acronym: 'WR' }] })).toBe('ready');
        const mixed = [hidden, { ...hidden, label: 'Stat' }];
        expect(await compare({ statDefinitions: mixed }, { statDefinitions: [...mixed].reverse() })).toBe('ready');
        expect(await compare({ statDefinitions: [hidden] }, { statDefinitions: mixed })).toBe('not-ready');
        const blank = { ...hidden, label: ' ', acronym: 'RT' };
        expect(await compare({ statDefinitions: [blank] }, { statDefinitions: [{ ...blank, label: 'Stat' }] })).toBe('not-ready');
    });

    it('never starts retired reads and rechecks the unassigned outcome before returning', async () => {
        const current = scope();
        const deps = reads(current);
        for (const field of ['uid', 'session', 'generation', 'gamePath', 'configPath', 'configId', 'epoch', 'config']) {
            expect(await check({ ...current, [field]: undefined }, deps)).toBe('not-ready');
        }
        expect(await check({ ...current, generation: 0 }, deps)).toBe('retired');
        expect(deps.readGame).not.toHaveBeenCalled();
        const none = { ...current, configId: null, configPath: null, config: null };
        const noConfig = reads(none, {});
        noConfig.getLiveStatsEpoch = game => { none.generation++; return getLiveStatsEpoch(game); };
        expect(await check(none, noConfig)).toBe('retired');
        expect(noConfig.readConfig).not.toHaveBeenCalled();
    });

    it('retires either held read across in-place changes, sign-out and remount, independently of retry order', async () => {
        const changes = ['uid', 'session', 'teamId', 'gameId', 'configId', 'configPath', 'gamePath', 'epoch']
            .map(key => s => { s[key] += '2'; });
        changes.push(s => { s.config.statDefinitions[0].formula = 'PTS/3'; }, s => s.config.columns.reverse(),
            s => { s.uid = null; }, s => { s.teamId = 'other'; s.generation++; s.teamId = 't'; });
        for (const change of changes) for (const read of ['readGame', 'readConfig']) {
            for (const reject of [true, false]) for (const oldFirst of [true, false]) {
                let active = scope();
                const deps = { ...reads(active), current: () => active };
                const payload = await deps[read]();
                const gate = Promise.withResolvers();
                const started = Promise.withResolvers();
                deps[read].mockImplementationOnce(() => { started.resolve(); return gate.promise; });
                const effects = [];
                const run = async () => {
                    const result = await check(active, deps);
                    if (result !== 'retired') effects.push(result);
                    return result;
                };
                const old = run();
                await started.promise;
                change(active);
                const retry = async () => {
                    active = { ...scope(), generation: 3 };
                    expect(await run()).toBe('ready');
                };
                if (!oldFirst) await retry();
                if (reject) gate.reject(Error('offline'));
                else gate.resolve(payload);
                expect(await old).toBe('retired');
                if (oldFirst) await retry();
                expect(effects).toEqual(['ready']);
                if (read === 'readGame') expect(deps.readConfig).toHaveBeenCalledTimes(1);
            }
        }
    });
});
