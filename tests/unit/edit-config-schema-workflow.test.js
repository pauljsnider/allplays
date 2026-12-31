import { releaseVersion } from '../helpers/browser-release.js';
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import * as presets from '../../js/stat-config-presets.js';
import * as validation from '../../js/player-stat-config-validation.js';
import fixtures from '../fixtures/player-stat-visibility.json';
import { JSDOM } from 'jsdom';

import * as stats from '../../js/stat-leaderboards.js';

function readEditConfigSource() {
    return readFileSync(new URL('../../edit-config.html', import.meta.url), 'utf8');
}

function readDbSource() {
    return readFileSync(new URL('../../js/db.js', import.meta.url), 'utf8');
}

describe('edit config schema workflow', () => {
    it('adds preset, import, edit, and reset controls to the stats config page', () => {
        const source = readEditConfigSource();

        expect(source).toContain('Preset Library');
        expect(source).toContain('id="preset-select"');
        expect(source).toContain('Apply Preset');
        expect(source).toContain('Import Existing Schema');
        expect(source).toContain('id="import-config-select"');
        expect(source).toContain('Load Into Form');
        expect(source).toContain('id="team-name-display"');
        expect(source).toContain("document.getElementById('team-name-display').textContent = team.name;");
        expect(source).toContain('Reset Stats Setup');
        expect(source).toContain('edit-btn');
    });

    it('offers a base sport option for every editable standard preset', () => {
        const source = readEditConfigSource();
        const dom = new JSDOM(source);
        const baseTypeValues = Array.from(dom.window.document.querySelectorAll('#baseType option'))
            .map((option) => option.value);

        expect(baseTypeValues).toEqual(expect.arrayContaining([
            'Basketball',
            'Soccer',
            'Baseball',
            'Softball',
            'Football',
            'Volleyball',
            'Custom'
        ]));
    });

    it('wires the edit-config page to load owned-team schemas and support updates', () => {
        const source = readEditConfigSource();

        expect(source).toContain("getUserTeams, getConfigs, createConfig, updateConfig, deleteConfig, resetTeamStatConfigs");
        expect(source).toContain(`from './js/stat-config-presets.js?v=${releaseVersion('js/stat-config-presets.js')}'`);
        expect(source).toContain(`from './js/firebase.js?v=${releaseVersion('js/firebase.js')}'`);
        expect(source).toContain(`from './js/stat-leaderboards.js?v=${releaseVersion('js/stat-leaderboards.js')}'`);
        expect(source).toContain("from './js/player-stat-config-validation.js?v=1'");
    });

    it('adds db helpers for updating and resetting stat tracker configs', () => {
        const source = readDbSource();

        expect(source).toContain('export async function updateConfig(teamId, configId, configData) {');
        expect(source).toContain('await updateDoc(doc(db, `teams/${teamId}/statTrackerConfigs`, configId), normalizedConfig);');
        expect(source).toContain('export async function resetTeamStatConfigs(teamId) {');
        expect(source).toContain("httpsCallable(functions, 'resetTeamStatConfigs')");
        expect(source).toContain('await callable({ teamId })');
    });
});

const flush = () => new Promise(resolve => setImmediate(resolve));
const rate = { id: 'rate_1', label: 'Rate', acronym: 'R', visibility: 'private', formula: 'Score/2', precision: 0 };
const seed = { id: 'first', name: 'Test', columns: ['PTS', 'Score'], scoringColumn: 'Score', baseType: 'Basketball',
    statDefinitions: [rate, { ...rate, id: 'other', acronym: 'O' }, { label: 'Total', scope: 'team' }] };

async function editor(overrides = {}) {
    const html = readEditConfigSource();
    const { window: dom } = new JSDOM(html);
    const { document } = dom;
    const el = id => document.getElementById(id);
    const window = Object.assign(new dom.EventTarget(), { location: {}, Event: dom.Event });
    const auth = { currentUser: { uid: 'one' } };
    let profile, observe, teamId = 'a';
    const api = {
        ...stats, ...validation, ...presets, document, window, auth,
        onAuthStateChanged: (_, cb) => { observe = cb; cb(auth.currentUser); },
        checkAuth: cb => { profile = cb; cb(auth.currentUser); },
        getUrlParams: () => ({ teamId }), renderFooter() {}, renderHeader() {}, renderTeamAdminBanner: vi.fn(),
        getTeam: vi.fn(id => ({ name: id })), getEditConfigAccessDecision: (_, team) => ({ team, allowed: !!team }),
        getUnreadChatCount: vi.fn(), getConfigs: vi.fn(() => [seed]), getUserTeams: vi.fn(() => [{ id: 'b' }]),
        alert: vi.fn(), confirm: vi.fn(() => true), createConfig: vi.fn(() => 'created'), updateConfig: vi.fn(),
        deleteConfig: vi.fn(() => false), resetTeamStatConfigs: vi.fn(() => 0), ...overrides
    };
    // Execute the full inline module with imports in the validator's realm.
    const source = html.split('<script type="module">').at(-1).split('</script>')[0].replace(/^\s*import .*;$/gm, '');
    const hooks = new Function(...Object.keys(api), source + '\nreturn { populateFormFromConfig, getConfigWritePayload, loadConfigs, loadImportConfigs };')(...Object.values(api));
    await flush();
    return { ...api, ...hooks, el, profile, observe, text: el('advancedStatDefinitions'),
        switchTeam(id) { teamId = id; window.dispatchEvent(new dom.Event('hashchange')); },
        type(id, value) { el(id).value = value; el(id).dispatchEvent(new dom.Event('input', { bubbles: true })); },
        click: id => el(id).click(), edit: () => document.querySelector('.edit-btn').click(),
        submit: () => el('add-config-form').dispatchEvent(new dom.Event('submit', { cancelable: true })) };
}

it('retains private metadata and scoring through edit, import, reorder and resave', async () => {
    const e = await editor();
    e.edit();
    for (const editing of [true, false]) {
        if (!editing) {
            e.el('import-config-select').value = 'b::first';
            e.click('load-import-config-btn');
        }
        e.type('columns', 'Score, PTS');
        const payload = e.getConfigWritePayload();
        expect(payload.scoringColumn).toBe('Score');
        expect(payload.statDefinitions[0]).toMatchObject(rate);
        expect(payload.statDefinitions[1].acronym).toBe('O');
        expect(payload.statDefinitions[2].scope).toBe('team');
        expect(e.submit()).toBe(false);
        await flush();
        if (editing) expect(e.updateConfig).toHaveBeenCalledWith('a', 'first', payload);
        else expect(e.createConfig).toHaveBeenCalledWith('a', payload);
        e.populateFormFromConfig(stats.normalizeStatTrackerConfig(payload));
        expect(e.getConfigWritePayload()).toEqual(payload);
    }
    expect(e.getUserTeams).toHaveBeenCalledWith('one');
});

it('round trips every preset, templates, empty and legacy definitions', async () => {
    const e = await editor();
    for (const { id } of presets.getStatConfigPresetOptions()) {
        e.el('preset-select').value = id;
        e.click('apply-preset-btn');
        if (id === 'blank') e.type('columns', 'PTS');
        const payload = e.getConfigWritePayload();
        expect(payload.name).toBe(presets.getStatConfigPresetById(id).name);
        e.submit();
        await flush();
        expect(e.createConfig).toHaveBeenLastCalledWith('a', payload);
        e.populateFormFromConfig(stats.normalizeStatTrackerConfig(payload));
        expect(e.getConfigWritePayload()).toEqual(payload);
    }
    for (const id of ['basketball', 'soccer']) {
        e.click(id + '-template');
        expect(e.getConfigWritePayload().name).toBe(presets.getStatConfigPresetById(id).name);
    }
    for (const { config, valid } of Object.values(fixtures)) {
        e.alert.mockClear();
        e.populateFormFromConfig(config);
        expect(e.alert).toHaveBeenCalledTimes(valid ? 0 : 1);
        if (!config.statDefinitions?.length) expect(e.getConfigWritePayload().statDefinitions).toEqual([]);
    }
});

it('checks the source before replacement and preserves focus, bindings and edit ID on refusal', async () => {
    const e = await editor();
    e.edit();
    const original = e.getConfigWritePayload();
    const input = e.el('configName');
    input.focus();
    input.select();
    const rows = fixtures.conflict.config.statDefinitions;
    for (const statDefinitions of [null, {}, [null], [{ id: 'x', scope: '' }], rows, [...rows].reverse()]) {
        e.populateFormFromConfig({ statDefinitions });
        expect(e.alert).toHaveBeenLastCalledWith(validation.PLAYER_STAT_CONFIG_ERROR);
        expect(e.getConfigWritePayload()).toEqual(original);
        expect(e.document.activeElement).toBe(input);
        expect(input.selectionEnd).toBe(seed.name.length);
    }
    e.submit();
    expect(e.updateConfig).toHaveBeenCalledWith('a', 'first', original);
});

it('keeps required and Top Stat precedence and refuses malformed input before either writer', async () => {
    const e = await editor();
    const top = 'Hustle=h|scope=team|visibility=private|topStat=true';
    for (const editing of [false, true]) {
        if (editing) e.edit();
        e.type('advancedStatDefinitions', '|||');
        e.type('configName', ' ');
        e.submit();
        expect(e.alert).toHaveBeenLastCalledWith('Please add a config name.');
        e.type('configName', 'Corrected');
        e.type('columns', ',');
        e.submit();
        expect(e.alert).toHaveBeenLastCalledWith('Please add at least one column.');
        e.type('columns', 'PTS');
        e.type('advancedStatDefinitions', top + '\n=');
        e.submit();
        expect(e.alert).toHaveBeenLastCalledWith('Hustle cannot be a Top Stat unless visibility is public and scope is player.');
        const peer = 'X=x|scope=team';
        for (const bad of ['|||', '=', '!=!|id=x', 'X|scope=', 'X|scope=club', 'X|visibility=no', 'X\n' + peer, peer + '\nX']) {
            e.type('advancedStatDefinitions', 'Valid\n' + bad);
            expect(e.submit()).toBe(false);
            expect(e.alert).toHaveBeenLastCalledWith(validation.PLAYER_STAT_CONFIG_ERROR);
            expect(e.text.value).toBe('Valid\n' + bad);
        }
        expect(e.getConfigs).toHaveBeenCalledTimes(2);
        expect(e.createConfig).not.toHaveBeenCalled();
        expect(e.updateConfig).not.toHaveBeenCalled();
    }
    e.type('advancedStatDefinitions', 'Label\nUnder=_\nUnder=_');
    e.submit();
    expect(e.updateConfig).toHaveBeenCalledTimes(1);
});

it('prunes only changed bindings, including programmatic changes, and syncs player bases only', async () => {
    const e = await editor();
    const change = value => e.type('advancedStatDefinitions', value);
    for (const replace of ['', 'Different=rate_1|visibility=private', 'Rate=rate_1|scope=team', 'Rate=rate_1']) {
        e.edit();
        const lines = e.text.value.split('\n');
        change([replace, '|||', ...lines.slice(1)].join('\n'));
        change(lines.join('\n'));
        expect(e.getConfigWritePayload().statDefinitions.map(d => d.acronym)).toEqual(['Rate', 'O', 'Total']);
    }
    e.edit();
    const original = e.text.value;
    change(original + '\n' + original.split('\n')[0]);
    expect(e.getConfigWritePayload().statDefinitions.at(-1)).toMatchObject(rate);
    change(original);
    const add = () => e.click('add-stat-definition-btn');
    add();
    expect(e.alert).toHaveBeenCalledWith('Add a stat label and stat ID first.');
    e.type('statDefinitionLabel', 'Hustle');
    e.type('statDefinitionId', '!');
    add();
    expect(e.alert).toHaveBeenLastCalledWith(validation.PLAYER_STAT_CONFIG_ERROR);
    e.type('statDefinitionId', 'rate_1');
    e.type('statDefinitionVisibility', 'private');
    e.type('statDefinitionScope', 'team');
    e.el('statDefinitionTopStat').checked = true;
    add();
    expect(e.alert).toHaveBeenLastCalledWith('Hustle cannot be a Top Stat unless visibility is public and scope is player.');
    expect(e.text.value).toBe(original);
    e.el('statDefinitionTopStat').checked = false;
    add();
    expect(e.text.value).toContain('Hustle=rate_1|visibility=private|scope=team');
    e.type('statDefinitionScope', 'player');
    e.type('statDefinitionLabel', 'Rate');
    e.type('statDefinitionFormula', 'Score/2');
    add();
    expect(e.getConfigWritePayload().statDefinitions[0].acronym).toBe('Rate');
    expect(e.el('columns').value).toBe('PTS, Score');
    e.type('statDefinitionFormula', '');
    e.type('statDefinitionGroup', 'Defense');
    e.type('statDefinitionId', 'DEF');
    e.type('statDefinitionLabel', 'Deflections');
    e.type('statDefinitionVisibility', 'public');
    add();
    expect(e.text.value).toContain('Deflections=DEF|group=Defense|visibility=public|scope=player');
    expect(e.el('columns').value).toBe('PTS, Score, DEF');
    e.click('cancel-edit-btn');
    change(original);
    expect(e.getConfigWritePayload().statDefinitions[1].acronym).toBe('Rate');
});

it('keeps typed changes under the acknowledged ID and distinguishes write and list failures', async () => {
    const pending = Promise.withResolvers();
    const e = await editor({ createConfig: vi.fn(() => pending.promise) });
    e.click('basketball-template');
    e.submit();
    e.type('configName', 'Later');
    e.submit();
    expect(e.createConfig).toHaveBeenCalledTimes(1);
    expect(e.el('save-config-btn').disabled).toBe(true);
    pending.resolve('fresh');
    await flush();
    expect(e.el('configName').value).toBe('Later');
    expect(e.el('save-config-btn').textContent).toBe('Save Changes');
    e.updateConfig.mockRejectedValueOnce(Error());
    e.submit();
    await flush();
    expect(e.alert).toHaveBeenCalledWith('Error updating config.');
    expect(e.updateConfig).toHaveBeenCalledWith('a', 'fresh', expect.objectContaining({ name: 'Later' }));
    for (const create of [false, true]) {
        if (create) e.click('soccer-template');
        e.getConfigs.mockRejectedValueOnce(Error());
        e.submit();
        await flush();
        expect(e.alert).toHaveBeenLastCalledWith('Config saved. Reload to refresh the list.');
        expect(e.el('configName').value).toBe('');
        expect(e.document.querySelector('.edit-btn')).toBeNull();
        expect(e.el('import-config-select').value).toBe('');
    }
    e.click('soccer-template');
    e.getUserTeams.mockRejectedValueOnce(Error());
    e.submit();
    await flush();
    expect(e.el('import-config-select').textContent).toContain('Unable to load reusable schemas');
    expect(e.alert).toHaveBeenCalledTimes(3);
});

it.each(['getTeam', 'getUnreadChatCount', 'getConfigs', 'getUserTeams', 'fanout'])('retires pending %s on navigation', async stage => {
    for (const late of [true, false]) for (const reject of [true, false]) {
        const gate = Promise.withResolvers();
        const e = await editor();
        const method = stage === 'fanout' ? e.getConfigs.mockResolvedValueOnce([]) : e[stage];
        method.mockReturnValueOnce(gate.promise);
        e.switchTeam('b');
        await flush();
        e.switchTeam('a');
        if (late) await flush();
        if (!reject) gate.resolve(stage === 'getTeam' ? null : []);
        else gate.reject(Error());
        await flush();
        expect(e.el('team-name-display').textContent).toBe('a');
        expect(e.el('config-list').textContent).toContain(seed.name);
        expect(e.el('import-config-select').textContent).toContain(seed.name);
        expect(e.window.location.href).toBeUndefined();
        expect(e.alert).not.toHaveBeenCalled();
        expect(e.getConfigs).toHaveBeenCalledTimes(4 + ({ getConfigs: 1, getUserTeams: 1, fanout: 2 }[stage] || 0));
    }
});

it('orders same-team loads and distinguishes initial failures', async () => {
    const e = await editor();
    for (const loader of [e.loadConfigs, e.loadImportConfigs]) {
        const gate = Promise.withResolvers();
        e.getConfigs.mockReturnValueOnce(gate.promise);
        const old = loader();
        await flush();
        await loader();
        gate.resolve([]);
        await old;
        expect(e.el('config-list').textContent).toContain(seed.name);
        expect(e.el('import-config-select').textContent).toContain(seed.name);
    }
    e.getTeam.mockRejectedValueOnce(Error());
    e.switchTeam('b');
    await flush();
    expect(e.el('config-list').textContent).toContain('Unable to load team. Reload to try again.');
    e.getUnreadChatCount.mockRejectedValueOnce(Error());
    e.getConfigs.mockRejectedValueOnce(Error());
    e.switchTeam('c');
    await flush();
    expect(e.renderTeamAdminBanner).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ unreadCount: 0 }));
    expect(e.el('config-list').textContent).toContain('Unable to load configurations. Reload to try again.');
});

it.each(['createConfig', 'updateConfig', 'resetTeamStatConfigs', 'deleteConfig'])('isolates %s settlement and recovery', async method => {
    for (const late of [false, true]) for (const reject of [false, true]) for (const switchUser of [false, true]) {
        const e = await editor();
        const fire = () => {
            if (method === 'deleteConfig') return e.document.querySelector('.delete-btn').click();
            if (method === 'resetTeamStatConfigs') return e.click('reset-configs-btn');
            return e.submit();
        };
        if (method === 'createConfig') e.click('basketball-template');
        else e.edit();
        if (method === 'deleteConfig' || method === 'resetTeamStatConfigs') {
            e.confirm.mockReturnValueOnce(false);
            fire();
            expect(e[method]).not.toHaveBeenCalled();
        }
        const old = Promise.withResolvers(), current = Promise.withResolvers();
        e[method].mockReturnValueOnce(old.promise);
        fire();
        expect(e[method]).toHaveBeenCalledTimes(1);
        if (switchUser) {
            e.auth.currentUser = { uid: 'two' };
            e.observe(e.auth.currentUser);
            expect(e.el('config-list').textContent).toBe('');
            expect(e.el('configName').value).toBe('');
            e.click('basketball-template');
            e.submit();
            expect(e.el('configName').value).toBe('');
            e.profile({ uid: 'one' });
            expect(e.getTeam).toHaveBeenCalledTimes(1);
            e.profile(e.auth.currentUser);
            await flush();
        }
        e.click('soccer-template');
        const reads = e.getConfigs.mock.calls.length;
        e.createConfig.mockReturnValueOnce(current.promise);
        e.submit();
        if (late) {
            if (switchUser) current.resolve('ok'); else current.reject(Error());
            await flush();
        }
        if (reject) old.reject(Error());
        else old.resolve('old');
        await flush();
        expect(e.el('save-config-btn').disabled).toBe(!late);
        expect(e.alert).toHaveBeenCalledTimes(late && !switchUser ? 1 : 0);
        expect(e.getConfigs).toHaveBeenCalledTimes(reads + (late && switchUser ? 2 : 0));
        if (!late) {
            if (switchUser) current.reject(Error()); else current.resolve('ok');
            await flush();
        }
        expect(e.alert.mock.calls).toEqual(late === switchUser ? [] : [['Error creating config.']]);
        expect(e.getConfigs).toHaveBeenCalledTimes(reads + (late === switchUser ? 2 : 0));
    }
});

it.each(['deleteConfig', 'resetTeamStatConfigs'])('preserves callable %s errors and handles acknowledged absence', async method => {
    const e = await editor();
    e.edit();
    const fire = () => method === 'deleteConfig' ? e.document.querySelector('.delete-btn').click() : e.click('reset-configs-btn');
    e[method].mockRejectedValueOnce(Error('Blocked'));
    fire();
    await flush();
    expect(e.alert).toHaveBeenCalledWith('Blocked');
    expect(e.el('configName').value).toBe(seed.name);
    e.getConfigs.mockRejectedValueOnce(Error());
    fire();
    await flush();
    expect(e[method].mock.calls).toEqual(Array(2).fill(method === 'deleteConfig' ? ['a', 'first'] : ['a']));
    expect(e.el('configName').value).toBe('');
    expect(e.alert).toHaveBeenLastCalledWith('Reload to refresh the list.');
});

it('sign-out clears pending work before hydration and re-entry binds controls once', async () => {
    const e = await editor();
    const old = Promise.withResolvers();
    e.getUserTeams.mockReturnValueOnce(old.promise);
    const load = e.loadImportConfigs();
    e.edit();
    const user = e.auth.currentUser;
    e.observe(e.auth.currentUser = null);
    e.profile(null);
    expect(e.window.location.href).toBe('/app/#/auth');
    expect(e.el('team-name-display').textContent).toBe('');
    expect(e.el('configName').value).toBe('');
    e.observe(e.auth.currentUser = user);
    e.profile(user);
    e.observe(user);
    await flush();
    old.resolve([{ id: 'retired' }]);
    await load;
    expect(e.getConfigs).not.toHaveBeenCalledWith('retired');
    e.click('add-stat-definition-btn');
    expect(e.alert).toHaveBeenCalledTimes(1);
    e.edit();
    expect(e.getConfigWritePayload().statDefinitions[0]).toMatchObject(rate);
});

it('keeps the active import selection and edit across refused replacements', async () => {
    const bad = { ...seed, id: 'bad', statDefinitions: null };
    const e = await editor({ getConfigs: vi.fn(() => [seed, bad]), getStatConfigPresetById: () => bad });
    e.edit();
    const original = e.getConfigWritePayload();
    e.el('import-config-select').value = 'b::bad';
    for (const id of ['apply-preset-btn', 'basketball-template', 'soccer-template', 'load-import-config-btn']) e.click(id);
    e.document.querySelectorAll('.edit-btn')[1].click();
    expect(e.alert).toHaveBeenCalledTimes(5);
    expect(e.el('import-config-select').value).toBe('b::bad');
    expect(e.getConfigWritePayload()).toEqual(original);
    e.submit();
    expect(e.updateConfig).toHaveBeenCalledWith('a', 'first', original);
});

it('replays the saved create and update rows into the exact Final catalog', async () => {
    const path = 'teams/a/statTrackerConfigs';
    const neighbor = { name: 'Tie', columns: ['REB'], id: 'target' };
    const rows = new Map([['a-peer', neighbor]]);
    const addDoc = vi.fn(async ({ path: collection }, values) => {
        expect(collection).toBe(path);
        rows.set('target', structuredClone(values));
        return { id: 'target' };
    });
    const updateDoc = vi.fn(async ({ path: document }, values) => {
        expect(document).toBe(path + '/target');
        rows.set('target', { ...rows.get('target'), ...structuredClone(values) });
    });
    const sdk = {
        normalizeStatTrackerConfig: stats.normalizeStatTrackerConfig,
        db: {}, collection: (_db, path) => ({ path }),
        Timestamp: { now: () => 1 }, addDoc, updateDoc
    };
    const { dbWriter } = await import('../fixtures/completed-game-writer.js');
    const { selectClassicReportCatalog, resolveReportStatColumns } = await import('../../js/game-report-stats.js');
    const getConfigs = () => [...rows].map(([id, stored]) => ({ ...stored, id }));
    const e = await editor({ getConfigs, createConfig: dbWriter('createConfig', sdk), updateConfig: dbWriter('updateConfig', sdk) });
    e.type('configName', 'Tie');
    e.type('columns', 'PTS');
    e.submit();
    await flush();
    expect(addDoc).toHaveBeenCalledTimes(1);
    expect(rows.get('target')).not.toHaveProperty('id');

    function assertReport(header) {
        const docs = [...rows].map(([id, data]) => ({ id, data: () => data }));
        const { config, opponentConfig, compatible } = selectClassicReportCatalog(docs, { statTrackerConfigId: 'target' });
        expect(opponentConfig.columns).toEqual(['REB']);
        expect(compatible).toBe(false);
        expect(resolveReportStatColumns({ resolvedConfig: config, statsMap: { player: { points: 23 } } }))
            .toEqual({ statKeys: ['points'], statLabels: { points: header } });
    }
    assertReport('PTS');

    // Choose the actual row to put the form into update mode.
    e.el("config-list").querySelector(".edit-btn[data-id=target]").click();
    e.type('columns', 'POINTS');
    e.submit();
    await flush();
    expect(updateDoc).toHaveBeenCalledTimes(1);
    expect(rows.get('a-peer')).toEqual(neighbor);
    expect(rows.get('target')).not.toHaveProperty('id');
    assertReport('POINTS');
});
