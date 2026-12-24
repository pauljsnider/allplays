import { spawnSync } from 'node:child_process';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const read = (name) => parse(readFileSync(new URL(`../../.github/workflows/${name}`, import.meta.url), 'utf8'));
const integration = read('pr-integration.yml');
const child = read('preview-smoke.yml');
const head = 'a'.repeat(40);
const repo = 'pauljsnider/allplays';

// Parse only the expression grammar used by these bindings/conditions. Unknown
// syntax fails the test; this is not a substitute for GitHub's hosted scheduler.
function expression(source, context) {
    const input = source.replace(/^\$\{\{\s*|\s*\}\}$/g, '');
    const tokens = input.match(/'[^']*'|[\w.-]+|&&|\|\||==|!=|[()!]/g) || [];
    expect(tokens.join('')).toBe(input.replace(/\s+/g, ''));
    let position = 0;
    function atom() {
        const token = tokens[position++];
        if (token === '!') return !atom();
        if (token === '(') {
            const value = binary(0);
            expect(tokens[position++]).toBe(')');
            return value;
        }
        if (tokens[position] === '(') {
            position++;
            expect(tokens[position++]).toBe(')');
            expect(['always', 'cancelled']).toContain(token);
            return token === 'always' || context.cancelled === true;
        }
        if (token?.startsWith("'")) return token.slice(1, -1);
        if (token === 'true' || token === 'false') return token === 'true';
        expect(token).toMatch(/^[\w-]+(?:\.[\w-]+)*$/);
        return token.split('.').reduce((value, key) => value?.[key], context) ?? '';
    }
    const precedence = { '||': 1, '&&': 2, '==': 3, '!=': 3 };
    function binary(minimum) {
        let left = atom();
        while ((precedence[tokens[position]] || 0) > minimum) {
            const operator = tokens[position++];
            const right = binary(precedence[operator]);
            if (operator === '||') left = left || right;
            if (operator === '&&') left = left && right;
            if (operator === '==') left = left === right;
            if (operator === '!=') left = left !== right;
        }
        return left;
    }
    const value = binary(0);
    expect(position).toBe(tokens.length);
    return value;
}

function context({ draft = false, fork = false, event = 'pull_request', web = 'true', changes = 'success', run = 'success' } = {}) {
    return {
        github: { repository: repo, sha: head, event_name: event, event: { pull_request: {
            draft, head: { sha: head, repo: { full_name: fork ? 'someone/allplays' : repo } }
        } } },
        jobs: {
            changes: { result: changes, outputs: { web, 'head-sha': head } },
            'preview-smoke-run': { result: run }
        },
        needs: { changes: { result: changes, outputs: { web } }, 'preview-smoke-run': { result: run } }
    };
}

function publicEnvironment(options = {}) {
    const ctx = context(options);
    const outputs = Object.fromEntries(Object.entries(child.on.workflow_call.outputs || {}).map(
        ([name, output]) => [name, String(expression(output.value, ctx))]
    ));
    ctx.needs = {
        'change-impact': { result: 'success', outputs: { lane: 'full' } },
        'regression-integration': { result: 'success' },
        'preview-integration': { result: 'success', outputs }
    };
    return Object.fromEntries(Object.entries(integration.jobs['preview-smoke'].steps[0].env).map(
        ([name, value]) => [name, String(expression(value, ctx))]
    ));
}

const gate = integration.jobs['preview-smoke'].steps[0].run;
const execute = (script, env) => spawnSync('bash', ['-euo', 'pipefail', '-c', script], {
    // Keep tests independent of the developer shell and credentials.
    env: { PATH: process.env.PATH, ...env }, encoding: 'utf8'
});
const check = (env, expected) => {
    const result = execute(gate, env);
    expect(result.status, result.stdout + result.stderr).toBe(expected);
};

describe('smoke aggregate execution', () => {
    it('exports direct job evidence and runs one PR result aggregate while keeping manual validation', () => {
        expect(child.on.workflow_call.outputs).toMatchObject({
            'changes-result': { value: '${{ jobs.changes.result }}' },
            web: { value: '${{ jobs.changes.outputs.web }}' },
            'run-result': { value: '${{ jobs.preview-smoke-run.result }}' },
            'head-sha': { value: '${{ jobs.changes.outputs.head-sha }}' }
        });
        expect(child.jobs.changes.outputs['head-sha']).toBe('${{ github.event.pull_request.head.sha || github.sha }}');
        expect(child.jobs.changes.if).toBeUndefined();
        for (const draft of [false, true]) {
            const ctx = context({ draft });
            expect(Boolean(expression(child.jobs['preview-smoke'].if, ctx))).toBe(false);
            expect(Boolean(expression(integration.jobs['preview-smoke'].if, ctx))).toBe(!draft);
            expect(Boolean(expression(integration.jobs['preview-integration'].if, {
                ...ctx, needs: { 'change-impact': { outputs: { lane: 'full' } } }
            }))).toBe(!draft);
        }
        const manual = context({ event: 'workflow_dispatch' });
        expect(Boolean(expression(child.jobs['preview-smoke'].if, manual))).toBe(true);
        expect(Boolean(expression(child.jobs['preview-smoke'].if, { ...manual, cancelled: true }))).toBe(false);
        expect(Boolean(expression(integration.jobs['preview-smoke'].if, { ...context(), cancelled: true }))).toBe(true);
    });

    it('accepts selected success and explicit backend/fork non-applicability through actual output bindings', () => {
        check(publicEnvironment(), 0);
        check(publicEnvironment({ web: 'false', run: 'skipped' }), 0);
        check(publicEnvironment({ fork: true, web: 'false', run: 'skipped' }), 0);
        check(publicEnvironment({ fork: true }), 1);
        check(publicEnvironment({ fork: true, changes: 'skipped', web: '', run: 'skipped' }), 1);
    });

    it('rejects every failed, cancelled, missing or incomplete selected result', () => {
        const valid = publicEnvironment();
        for (const field of ['IMPACT_RESULT', 'REGRESSION_RESULT', 'PREVIEW_RESULT', 'PREVIEW_CHANGES_RESULT', 'PREVIEW_RUN_RESULT']) {
            for (const value of ['', 'failure', 'cancelled', 'skipped', 'in_progress', 'unknown']) {
                check({ ...valid, [field]: value }, 1);
            }
        }
        for (const field of ['IMPACT_LANE', 'PREVIEW_WEB', 'IS_ELIGIBLE_EVENT', 'EXPECTED_HEAD_SHA', 'PREVIEW_HEAD_SHA']) {
            for (const value of ['', 'unknown']) check({ ...valid, [field]: value }, 1);
        }
        check({ ...valid, PREVIEW_HEAD_SHA: 'b'.repeat(40) }, 1);
        for (const name of Object.keys(child.on.workflow_call.outputs)) {
            const env = publicEnvironment();
            const binding = `needs.preview-integration.outputs.${name}`;
            const affected = Object.entries(integration.jobs['preview-smoke'].steps[0].env)
                .filter(([, value]) => value.includes(binding)).map(([key]) => key);
            expect(affected.length).toBeGreaterThan(0);
            check({ ...env, [affected[0]]: '' }, 1);
        }
    });

    it('requires the exact explicit non-applicable pair and still enforces regressions', () => {
        for (const fork of [false, true]) {
            const valid = publicEnvironment({ fork, web: 'false', run: 'skipped' });
            for (const result of ['success', 'failure', 'cancelled', '', 'unknown']) {
                check({ ...valid, PREVIEW_RUN_RESULT: result }, 1);
            }
            for (const field of ['IMPACT_RESULT', 'REGRESSION_RESULT', 'PREVIEW_RESULT', 'PREVIEW_CHANGES_RESULT']) {
                check({ ...valid, [field]: 'failure' }, 1);
            }
        }
    });

    it('accepts only evaluated spec-only skips; a missing classifier cannot prove docs-only', () => {
        const valid = { ...publicEnvironment(), IMPACT_LANE: 'spec-only', REGRESSION_RESULT: 'skipped', PREVIEW_RESULT: 'skipped',
            PREVIEW_CHANGES_RESULT: '', PREVIEW_WEB: '', PREVIEW_RUN_RESULT: '', PREVIEW_HEAD_SHA: '' };
        check(valid, 0);
        for (const field of ['REGRESSION_RESULT', 'PREVIEW_RESULT']) {
            for (const value of ['success', 'failure', 'cancelled', '']) check({ ...valid, [field]: value }, 1);
        }
        for (const value of ['', 'failure', 'cancelled', 'skipped']) check({ ...valid, IMPACT_RESULT: value }, 1);
        check({ ...valid, IMPACT_LANE: '' }, 1);
    });

    it('preserves the manual predicate for selected success, intentional skips and missing-data failures', () => {
        const step = child.jobs['preview-smoke'].steps[0];
        for (const web of ['true', 'false', '', 'unknown']) {
            for (const run of ['success', 'failure', 'cancelled', 'skipped', '', 'in_progress']) {
                for (const changes of ['success', 'failure', 'cancelled', 'skipped', '']) {
                    const ctx = context({ event: 'workflow_dispatch', web, run, changes });
                    const env = Object.fromEntries(Object.entries(step.env).map(([key, value]) => [key, String(expression(value, ctx))]));
                    const expected = changes === 'success' && ((web === 'true' && run === 'success') || (web === 'false' && run === 'skipped'));
                    expect(execute(step.run, env).status, JSON.stringify({ web, run, changes })).toBe(expected ? 0 : 1);
                }
            }
        }
    });

    it('executes path selection with a deterministic git boundary and explicit fork evidence', () => {
        const script = child.jobs.changes.steps.find((step) => step.id === 'filter').run;
        const probe = (eligible, paths, { available = true, diffOk = true } = {}) => {
            const harness = `git() { if [ "$1" = cat-file ]; then return ${available ? 0 : 1}; fi; printf '%s\\n' "$TEST_PATHS"; return ${diffOk ? 0 : 1}; }\n${script}`;
            const directory = mkdtempSync(join(tmpdir(), 'smoke-selection-'));
            try {
                const output = join(directory, 'github-output');
                const result = execute(harness, { BASE_SHA: head, HEAD_SHA: head, IS_ELIGIBLE_EVENT: eligible,
                    TEST_PATHS: paths.join('\n'), GITHUB_OUTPUT: output });
                return { ...result, stdout: result.stdout + (result.status === 0 ? readFileSync(output, 'utf8') : '') };
            } finally {
                rmSync(directory, { recursive: true, force: true });
            }
        };
        const fork = probe('false', ['js/auth.js']);
        expect(fork.status).toBe(0);
        expect(fork.stdout).toContain('web=false');
        for (const paths of [['js/auth.js'], ['tests/smoke/boot.spec.js'], ['.github/workflows/preview-smoke.yml'], ['docs/test.md', 'css/styles.css']]) {
            const result = probe('true', paths);
            expect(result.status).toBe(0);
            expect(result.stdout).toContain('web=true');
        }
        expect(probe('true', ['functions/index.js', 'docs/test.md']).stdout).toContain('web=false');
        expect(probe('true', [], { available: false }).stdout).toContain('web=true');
        expect(probe('true', ['js/auth.js'], { diffOk: false }).status).not.toBe(0);
        expect(probe('', ['js/auth.js']).status).not.toBe(0);
        expect(Boolean(expression(child.jobs['preview-smoke-run'].if, context({ fork: true })))).toBe(false);
        expect(Boolean(expression(child.jobs['preview-smoke-run'].if, context()))).toBe(true);
        expect(Boolean(expression(child.jobs['preview-smoke-run'].if, context({ web: 'false' })))).toBe(false);
    });

    it('parses both workflows and checks shell syntax for every run block', () => {
        for (const workflow of [integration, child]) {
            for (const job of Object.values(workflow.jobs)) {
                for (const step of job.steps || []) {
                    if (step.run) expect(spawnSync('bash', ['-n'], { input: step.run }).status, step.name).toBe(0);
                }
            }
        }
    });
});
