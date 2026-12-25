import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';

const script = readFileSync(new URL('../../scripts/lint-app-ci.mjs', import.meta.url), 'utf8');
const fixtures = [];

afterEach(() => {
    for (const root of fixtures.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture() {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'allplays-lint-base-')));
    fixtures.push(root);
    const bin = join(root, 'bin');
    const callsPath = join(root, 'npm-calls.jsonl');
    mkdirSync(bin);
    mkdirSync(join(root, 'scripts'));
    mkdirSync(join(root, 'apps/app/src'), { recursive: true });
    writeFileSync(join(root, 'scripts/lint-app-ci.mjs'), script);
    writeFileSync(join(bin, 'npm'), `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(process.env.LINT_CALLS, JSON.stringify(args) + '\\n');
process.exit(Number(args[0] === 'exec' ? process.env.STRICT_EXIT || 0 : process.env.FULL_EXIT || 0));
`, { mode: 0o755 });
    const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
    function git(...args) {
        const result = spawnSync('git', ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], {
            cwd: root, encoding: 'utf8', env: gitEnv, timeout: 10_000
        });
        if (result.error || result.status !== 0) throw new Error(result.error?.message || result.stderr);
        return result.stdout.trim();
    }
    function commit(files) {
        for (const [name, contents] of Object.entries(files)) {
            mkdirSync(dirname(join(root, name)), { recursive: true });
            writeFileSync(join(root, name), contents);
        }
        git('add', '--all');
        git('-c', 'user.name=Lint fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'Fixture');
        return git('rev-parse', 'HEAD');
    }
    git('init', '-q');
    const initial = commit({ 'README.md': 'Initial tree\n' });
    function run({ base, gitStub, noGit = false, strictExit = 0, fullExit = 0 } = {}) {
        if (gitStub !== undefined) {
            writeFileSync(join(bin, 'git'), `#!${process.execPath}\n${gitStub}\n`, { mode: 0o755 });
        }
        const env = {
            ...gitEnv, PATH: noGit ? bin : `${bin}:${process.env.PATH}`,
            LINT_CALLS: callsPath, STRICT_EXIT: String(strictExit), FULL_EXIT: String(fullExit)
        };
        delete env.BASE_SHA;
        if (base !== undefined) env.BASE_SHA = base;
        const result = spawnSync(process.execPath, [join(root, 'scripts/lint-app-ci.mjs')], {
            cwd: root, env, encoding: 'utf8', timeout: 10_000
        });
        if (result.error) throw result.error;
        const calls = readFileSync(callsPath, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
        return { ...result, calls };
    }
    function markShallow() {
        writeFileSync(join(root, '.git/shallow'), `${git('rev-parse', 'HEAD')}\n`);
    }
    return { initial, commit, run, markShallow };
}

const fullLint = ['run', 'lint', '--', '--quiet'];
const strictLint = ['exec', '--', 'eslint', '--quiet', '--rule', 'react-hooks/exhaustive-deps:error'];

describe('CI app lint comparison completeness', () => {
    it.each([undefined, '', '0000000000000000000000000000000000000000'])('rejects unavailable parent history for base %s', (base) => {
        const result = fixture().run({ base });
        expect(result.status).not.toBe(0);
        expect(result.stderr).toContain('Cannot determine the app lint comparison base');
        expect(result.stdout).not.toContain('No changed React app source files');
        expect(result.calls).toEqual([fullLint]);
    });

    it('rejects a failed Git spawn instead of treating it as an empty diff', () => {
        const result = fixture().run({ noGit: true });
        expect(result.status).not.toBe(0);
        expect(result.stdout).not.toContain('No changed React app source files');
        expect(result.calls).toEqual([fullLint]);
    });

    it('rejects unavailable parent history in a real shallow Git checkout containing changed source', () => {
        const f = fixture();
        f.commit({ 'apps/app/src/Changed.ts': 'export {};\n' });
        f.markShallow();
        const result = f.run();
        expect(result.status).not.toBe(0);
        expect(result.stderr).toContain('Cannot determine the app lint comparison base');
        expect(result.stdout).not.toContain('No changed React app source files');
        expect(result.calls).toEqual([fullLint]);
    });

    it('rejects a successful parent lookup with no comparison identity', () => {
        const result = fixture().run({ gitStub: 'process.exit(0);' });
        expect(result.status).not.toBe(0);
        expect(result.stderr).toContain('Cannot determine the app lint comparison base');
        expect(result.stdout).not.toContain('No changed React app source files');
    });

    it('does not fall back from an explicitly configured invalid base', () => {
        const f = fixture();
        f.commit({ 'README.md': 'Second tree\n' });
        const result = f.run({ base: 'missing-configured-base' });
        expect(result.status).not.toBe(0);
        expect(result.stdout).not.toContain('No changed React app source files');
        expect(result.calls).toEqual([fullLint]);
    });

    it('propagates a failed comparison command', () => {
        const f = fixture();
        const result = f.run({ base: f.initial, gitStub: 'process.exit(23);' });
        expect(result.status).toBe(23);
        expect(result.stdout).not.toContain('No changed React app source files');
    });

    it('accepts a complete empty comparison even when HEAD has no parent', () => {
        const f = fixture();
        const result = f.run({ base: f.initial });
        expect(result.status).toBe(0);
        expect(result.stdout).toContain('No changed React app source files');
        expect(result.calls).toEqual([fullLint]);
    });

    it('accepts a complete parent comparison with no changed TypeScript sources', () => {
        const f = fixture();
        f.commit({ 'apps/app/src/style.css': 'body {}\n' });
        const result = f.run();
        expect(result.status).toBe(0);
        expect(result.stdout).toContain('No changed React app source files');
        expect(result.calls).toEqual([fullLint]);
    });

    it.each([undefined, '0000000000000000000000000000000000000000'])('strictly checks changed sources using parent fallback for base %s', (base) => {
        const f = fixture();
        f.commit({ 'apps/app/src/pages/Changed.tsx': 'export {};\n' });
        const result = f.run({ base });
        expect(result.status).toBe(0);
        expect(result.calls).toEqual([fullLint, [...strictLint, 'src/pages/Changed.tsx']]);
    });

    it('honors the configured base across multiple commits and preserves NUL-delimited filenames', () => {
        const f = fixture();
        f.commit({
            'apps/app/src/pages/With spaces.tsx': 'export {};\n',
            'apps/app/src/hooks/use\tTab.ts': 'export {};\n'
        });
        f.commit({ 'README.md': 'Latest commit has no app changes\n' });
        const result = f.run({ base: `  ${f.initial}  ` });
        expect(result.status).toBe(0);
        expect(result.calls).toEqual([fullLint, [...strictLint, 'src/hooks/use\tTab.ts', 'src/pages/With spaces.tsx']]);
    });

    it('propagates strict lint failure after a complete changed-source comparison', () => {
        const f = fixture();
        f.commit({ 'apps/app/src/Changed.ts': 'export {};\n' });
        const result = f.run({ strictExit: 17 });
        expect(result.status).toBe(17);
        expect(result.calls).toEqual([fullLint, [...strictLint, 'src/Changed.ts']]);
    });

    it('retains failure of the repository-wide lint gate', () => {
        const result = fixture().run({ fullExit: 19 });
        expect(result.status).toBe(19);
        expect(result.calls).toEqual([fullLint]);
    });
});
