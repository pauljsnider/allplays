import { expect, it, vi } from 'vitest';
import { browserSpecifier, releaseVersion, current } from '../helpers/browser-release.js';
import { checkRelease, readSnapshot, chrome, generator, entries } from '../helpers/browser-release-edges.js';

const db = 'js/db.js';
const id = browserSpecifier(db);
const next = { ...current, [db]: String(Number(current[db]) + 1) };

it('checks the complete release before serving singleton, shared and isolated mock IDs', () => {
    expect(browserSpecifier('js/admin.js')).toBe(`js/admin.js?v=${current['js/admin.js']}`);
    expect(browserSpecifier(db, '../../')).toBe(`../../js/db.js?v=${current[db]}`);
    expect(() => releaseVersion('other/db.js')).toThrow();
    const { [db]: omitted, ...partial } = current;
    const invalid = ['0', '04433236', '4433236.5', '9007199254740992', '4433235'];
    for (const versions of [partial, { ...current, extra: '1' }, ...invalid.map(v => ({ ...current, [db]: v }))]) {
        expect(() => releaseVersion('js/admin.js', versions)).toThrow();
    }
    const mock = vi.fn();
    const mocks = new Map([[`../../${id}`, mock]]);
    function importer(key) {
        if (!mocks.has(key)) throw Error('unregistered mock');
        return mocks.get(key)();
    }
    expect(() => importer(browserSpecifier(db, '../../', next))).toThrow('unregistered mock');
    expect(mock).not.toHaveBeenCalled();
    importer(browserSpecifier(db, '../../'));
    expect(mock).toHaveBeenCalledOnce();
});

it('requires real edges, full paths, bindings, targets and entire queries on every occurrence', () => {
    const page = 'page.html', nested = 'js/sub/file.js';
    const required = [[page, './js/db.js', 'load'], [page, 'js/db.js', '', 'src'],
        [page, './js/db.js', '', 'preload'], [nested, '../db.js', '', 'dynamic']];
    const declaration = `import { load } from './${id}';`;
    const html = `<script type="module">${declaration}</script><script type="module" src="${id}"></script><link rel="modulepreload" href="./${id}">`;
    const source = `import('../db.js?v=${current[db]}')`;
    const good = { [db]: '', [page]: html, [nested]: source };
    const check = (changes, versions) => checkRelease({ ...good, ...changes }, required, versions);
    check();
    for (const bad of ['', `/*${declaration}*/`, declaration.replace('load', 'other'), `import('./${id}')`,
        declaration.replace('./js', './wrong')]) {
        expect(() => check({ [page]: html.replace(declaration, bad) })).toThrow(/page.html.*db.js/);
    }
    const redirect = declaration.replace('./js/db.js', './wrong/redirect.js');
    expect(() => check({ [page]: html + `<script type="module">${redirect}</script>` })).toThrow(/page.html.*wrong\/redirect/);
    for (const bad of ['js/db.js', id + '0', id + '-old', id + '&x', id + '#x', 'wrong/db.js']) {
        expect(() => check({ [page]: html + `<script type="module" src="${bad}"></script>` })).toThrow(/page.html.*db.js/);
    }
    expect(() => check({ [page]: html.split('<link')[0] })).toThrow(/preload/);
    expect(() => check({ [nested]: source.replace(current[db], '1') })).toThrow(/file.js.*db.js.*1/);
    expect(() => check({ [nested]: 'import(' })).toThrow(/file.js/);
    expect(() => checkRelease({ [page]: html, [nested]: source }, required)).toThrow(/page.html.*missing.*db.js/);
    expect(() => check({ 'other.html': html.replace(id, id + '1') })).toThrow(/other.html.*static.*db.js/);
    check({ 'other.html': html.replaceAll(id, 'other/db.js?v=1') });
    expect(() => check({ [nested]: '' })).toThrow(/file.js.*dynamic.*missing/);
    expect(() => check({}, next)).toThrow(/page.html.*db.js/);
    const bump = version => ({ [page]: html.replaceAll(id, `${db}?v=${version}`), [nested]: source.replace(current[db], version) });
    expect(() => check(bump('1'), { ...current, [db]: '1' })).toThrow();
    // Match every fixture reference to the candidate expectation so only the floor can reject it.
    const beforeAdoption = '4433237';
    expect(() => check(bump(beforeAdoption), { ...current, [db]: beforeAdoption }))
        .toThrow('js/db.js: expected release >= 4433238, got 4433237');
    check(bump(next[db]), next);
    expect(browserSpecifier('js/admin.js', '', next)).toBe(browserSpecifier('js/admin.js'));
});

it('checks the tracked browser snapshot and all release entry points', () => {
    checkRelease(readSnapshot());
}, 30000);

const bridge = 'js/help-workflow-chrome.js', mirror = 'workflow-family-sharing.html';
const authPath = 'js/auth.js', utils = 'js/utils.js';
const names = 'checkAuth, renderHeader, renderFooter';
const spec = (path, versions) => './' + browserSpecifier(path, '', versions).slice(path === bridge ? 0 : 3);
const entry = `import { ${names} } from '${spec(bridge)}';`;

it('requires one live Help initializer in both generator outputs', () => {
    const files = { [authPath]: '', [utils]: '', ...readSnapshot([generator, bridge]) };
    const call = '${standardChromeScript()}';
    const parts = files[generator].split(call);
    expect(parts).toHaveLength(3);
    const check = text => checkRelease({ ...files, [generator]: text }, chrome.filter(([file]) => file === generator));
    check(files[generator]);
    expect(() => check(files[generator].replace('function standardChromeScript', 'function other'))).toThrow(/build-help.*template/);
    for (const [i, site] of ['renderArticle', 'renderIndex'].entries()) {
        const argumentCall = call.replace('()', '(null)');
        for (const replacement of ['', `<!-- ${call} -->`, call + call, call + argumentCall,
            argumentCall + call, argumentCall, '${standardChromeScript() + standardChromeScript(null)}']) {
            const source = parts[0] + (i ? call : replacement) + parts[1] + (i ? replacement : call) + parts[2];
            expect(() => check(source)).toThrow(new RegExp('build-help.*' + site));
        }
    }
});

it('checks the exact Help module shape, both hops and every binding', () => {
    const files = { [authPath]: '', [utils]: '', ...readSnapshot([bridge, generator, mirror]) };
    const required = chrome.filter(([file]) => Object.hasOwn(files, file));
    const check = changes => checkRelease({ ...files, ...changes }, required);
    check();
    for (const [file, target, imports] of [[generator, bridge, names], [mirror, bridge, names],
        [bridge, authPath, 'checkAuth'], [bridge, utils, 'renderHeader, renderFooter']]) {
        const url = spec(target), first = imports.split(', ')[0];
        const line = `import { ${imports} } from '${url}';`;
        const source = files[file];
        expect(source).toContain(line);
        const error = new RegExp(file + '.*' + target.split('/').pop());
        for (const bad of ['', `/*${line}*/`, line + line, `import('${url}');`, line.replace('./', '../'),
            line.replace(imports, imports.split(', ').slice(1).join(', ')), line.replace(first, 'wrong'),
            line.replace(imports, imports.split(', ').slice(0, -1).join(', ')),
            line.replace(first, first + ' as other'), line.replace(first, first + ' as ' + first), line.replace(first, first + ', other'),
            ...[url + '0', url + '&extra', url + '#fragment', url.split('?')[0]].map(value => line.replace(url, value)),
            line + "import './extra.js';", line + "import('./extra.js');"]) {
            expect(() => check({ [file]: source.replace(line, bad) }), bad).toThrow(error);
        }
        if (file !== bridge) {
            const extra = `<script type="module">import('${browserSpecifier(authPath, './')}');</script>`;
            expect(() => check({ [file]: source.replace('</script>', '</script>' + extra) })).toThrow(error);
        }
        const { [target]: omitted, ...remaining } = files;
        expect(() => checkRelease(remaining, required.filter(([path]) => path === file))).toThrow(/missing static target/);
    }
    const output = `export { ${names} };`;
    for (const bad of ['', 'export default checkAuth;', output.replace('checkAuth', 'checkAuth as other'),
        output.replace('checkAuth', 'renderHeader as checkAuth'), output.replace(' };', " } from './other.js';"),
        output.replace(', renderFooter', ''), output.replace('renderHeader, renderFooter', 'renderFooter, renderHeader'),
        output + 'checkAuth();']) {
        expect(() => check({ [bridge]: files[bridge].replace(output, bad) })).toThrow(/help-workflow-chrome.*export/);
    }
    const [first, second, last] = files[bridge].trim().split('\n');
    expect(() => check({ [bridge]: [second, first, last].join('\n') })).toThrow(/help-workflow-chrome.*auth/);
});

it.each([generator, mirror])('checks classic inline scripts in %s but ignores data scripts', file => {
    const files = { [authPath]: '', [utils]: '', ...readSnapshot([file, bridge]) };
    const required = chrome.filter(([path]) => path === file);
    const check = source => checkRelease({ ...files, [file]: source }, required);
    const source = files[file];
    const moduleTag = `<script type="module">\n      ${entry}`;
    expect(source).toContain(moduleTag);
    for (const tag of ['<script>', '<script type="text/javascript">']) {
        expect(() => check(source.replace(moduleTag, moduleTag.replace('<script type="module">', tag))))
            .toThrow(/static imports require an inline module/);
    }
    const marker = file === generator ? '${standardChromeScript()}' : '</body>';
    expect(source).toContain(marker);
    const parts = source.split(marker);
    expect(parts).toHaveLength(file === generator ? 3 : 2);
    const inject = (script, i) => {
        const updated = [...parts];
        updated[i] += script;
        check(updated.join(marker));
    };
    const url = browserSpecifier(authPath, './');
    check(source);
    for (let i = 0; i < parts.length - 1; i++) {
        inject(`<script type="application/json">["import('${url}')"]</script>`, i);
        for (const type of ['', ' type="Text/JavaScript"']) {
            for (const path of [url, url.replace(/\d+$/, '0')]) {
                expect(() => inject(`<script${type}>import('${path}');</script>`, i), path)
                    .toThrow(/expected only one static js\/help-workflow-chrome/);
            }
        }
    }
});

it('discovers additional workflow mirrors in the default tracked inventory', () => {
    const files = readSnapshot(), extra = 'workflow-extra.html';
    const check = text => checkRelease({ [extra]: text, ...files });
    check(files[mirror]);
    for (const bad of ['', entry.replace(spec(bridge), spec(bridge) + '0'), entry.replace('./js/', './other/')])
        expect(() => check(files[mirror].replace(entry, bad))).toThrow(/workflow-extra.*help-workflow-chrome/);
}, 30000);

it('requires both templates and every mirror even during a coordinated update', () => {
    const admin = entries.find(([path]) => path === 'admin.html');
    const files = readSnapshot([...new Set(chrome.map(([path]) => path)), 'admin.html']);
    const snapshot = { ...Object.fromEntries(Object.keys(current).map(path => [path, ''])), ...files };
    const check = (changes, versions) => checkRelease({ ...snapshot, ...changes }, [...chrome, admin], versions);
    const { 'js/admin.js': leaf, ...withoutEntry } = snapshot;
    expect(() => checkRelease(withoutEntry, [admin])).toThrow(/admin.html.*missing src.*js\/admin/);
    expect(() => check({ 'admin.html': '' })).toThrow(/admin.html.*src/);
    expect(() => check({ 'admin.html': files['admin.html'].replace('src="js/', 'src="./js/') })).toThrow(/admin.html.*src/);
    const { [mirror]: removed, ...withoutMirror } = snapshot;
    expect(() => checkRelease(withoutMirror, chrome)).toThrow(/family-sharing.*missing/);
    expect(() => readSnapshot([mirror], () => { throw Error('unreadable'); })).toThrow(/family-sharing/);
    check({ [mirror]: readSnapshot([mirror])[mirror] });
    const { [bridge]: omitted, ...partial } = current;
    for (const bad of [partial, { ...current, [bridge]: '0' }])
        expect(() => releaseVersion(db, bad)).toThrow(bridge);
    const bump = (path, delta) => String(Number(current[path]) + delta);
    const bridgeOnly = { ...current, [bridge]: bump(bridge, 1) };
    const versions = { ...bridgeOnly, [authPath]: bump(authPath, 2), [utils]: bump(utils, 3) };
    const update = versions => Object.fromEntries(Object.entries(files).map(([path, text]) =>
        [path, [bridge, authPath, utils].reduce((s, key) => s.replaceAll(spec(key), spec(key, versions)), text)]));
    check(update(bridgeOnly), bridgeOnly);
    const rollback = { ...bridgeOnly, [utils]: '443412' };
    const previous = update(bridgeOnly);
    previous[bridge] = previous[bridge].replace(spec(utils), spec(utils).replace(/\d+$/, rollback[utils]));
    expect(() => check(previous, rollback)).toThrow('js/utils.js: expected release >= 443413');
    const updated = update(versions);
    check(updated, versions);
    expect(() => check(updated)).toThrow(/help-workflow-chrome/);
    for (const row of chrome) {
        const [path, relative] = row;
        const target = path === bridge ? 'js/' + relative.slice(2) : bridge;
        const stale = updated[path].replace(spec(target, versions), spec(target));
        const sources = { ...snapshot, ...updated, [path]: stale };
        expect(() => checkRelease(sources, [row], versions, [path])).toThrow(new RegExp(path + '.*' + relative.slice(2)));
    }
}, 30000);
