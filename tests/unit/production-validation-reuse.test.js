import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { v2Evidence } from '../helpers/paulbot-validation-evidence.js';
import { evaluateProductionValidationReuse } from '../../scripts/verify-production-validation-reuse.mjs';

const workflowSource = readFileSync('.github/workflows/deploy-prod.yml', 'utf8');
const fastWorkflowSource = readFileSync('.github/workflows/pr-fast.yml', 'utf8');
const integrationWorkflowSource = readFileSync('.github/workflows/pr-integration.yml', 'utf8');
const workflow = parseYaml(workflowSource);
const mergeSha = 'a'.repeat(40);
const headSha = 'b'.repeat(40);
const treeSha = 'c'.repeat(40);

function workflowRun(name) {
    return {
        id: name === 'pr-fast' ? 101 : 102,
        run_attempt: 2,
        run_number: 1,
        status: 'completed',
        conclusion: 'success',
        event: 'pull_request',
        head_sha: headSha,
        head_branch: 'codex/production-validation-reuse',
        head_repository: { full_name: 'pauljsnider/allplays' },
        path: `.github/workflows/${name}.yml`,
        display_title: `${name} #4605 -> master @ ${headSha}`,
        pull_requests: [],
        updated_at: '2026-08-12T08:10:00Z'
    };
}

function evidence() {
    const pullDetail = {
        number: 4605,
        state: 'closed',
        merged_at: '2026-08-12T08:11:00Z',
        merge_commit_sha: mergeSha,
        changed_files: 1,
        base: { ref: 'master', repo: { full_name: 'pauljsnider/allplays' } },
        head: {
            sha: headSha,
            ref: 'codex/production-validation-reuse',
            repo: { full_name: 'pauljsnider/allplays' }
        }
    };
    return {
        repository: 'pauljsnider/allplays',
        mergeSha,
        pulls: [{
            number: 4605,
            state: 'closed',
            merged_at: '2026-08-12T08:11:00Z',
            merge_commit_sha: mergeSha,
            base: { ref: 'master', repo: { full_name: 'pauljsnider/allplays' } },
            head: {
                sha: headSha,
                ref: 'codex/production-validation-reuse',
                repo: { full_name: 'pauljsnider/allplays' }
            }
        }],
        pullDetail,
        mergeCommit: { sha: mergeSha, tree: { sha: treeSha } },
        headCommit: { sha: headSha, tree: { sha: treeSha } },
        pullFiles: [{ filename: 'js/example.js' }],
        prFastRuns: { total_count: 1, workflow_runs: [workflowRun('pr-fast')] },
        prIntegrationRuns: { total_count: 1, workflow_runs: [workflowRun('pr-integration')] },
        runJobs: {
            101: {
                total_count: 4,
                current_run: workflowRun('pr-fast'),
                jobs: ['change-impact', 'unit-tests', 'cache-bust-guard', 'app-quality'].map((name, index) => ({
                    id: 1001 + index,
                    run_id: 101,
                    run_attempt: 2,
                    head_sha: headSha,
                    name,
                    status: 'completed',
                    conclusion: 'success'
                }))
            },
            102: {
                total_count: 6,
                current_run: workflowRun('pr-integration'),
                jobs: [
                    'change-impact',
                    'regression-integration / firebase-rules-deploy-guard',
                    'regression-integration / roster-chat-media-replay-smoke',
                    'regression-integration / classic-browser-rules-contract',
                    'mobile-build',
                    'preview-smoke'
                ].map((name, index) => ({
                    id: 2001 + index,
                    run_id: 102,
                    run_attempt: 2,
                    head_sha: headSha,
                    name,
                    status: 'completed',
                    conclusion: 'success'
                }))
            }
        },
        checkRuns: { total_count: 0, check_runs: [] },
        checkSuites: {},
        statuses: [{
            id: 3001,
            context: 'paulbot-review-gate',
            state: 'success',
            creator: { id: 309595148, login: 'allplays-paulbot[bot]', type: 'Bot' },
            target_url: 'https://github.com/pauljsnider/allplays/pull/4605',
            description: 'Current-head review, review remediation, and CI passed',
            updated_at: '2026-08-12T08:10:30Z'
        }]
    };
}

function cliArgs(input, directory) {
    const args = ['--repository', input.repository, '--merge-sha', input.mergeSha];
    for (const key of ['pulls', 'pullDetail', 'mergeCommit', 'headCommit', 'pullFiles',
        'prFastRuns', 'prIntegrationRuns', 'runJobs', 'statuses', 'checkRuns', 'checkSuites']) {
        const flag = key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
        const file = join(directory, `${flag}.json`);
        writeFileSync(file, JSON.stringify(input[key]));
        args.push(`--${flag}`, file);
    }
    return args;
}

// Execute the actual Actions collection shell and CLI, replacing only the
// read-only GitHub transport. Two-page responses exercise flattening, not just
// the evaluator's hand-assembled object interface.
function collectEvidence(input, { failRoute, alterRoutes = () => {} } = {}) {
    const { mergeSha } = input;
    const headSha = input.pullDetail.head.sha, prNumber = input.pullDetail.number;
    const directory = mkdtempSync(join(tmpdir(), 'production-validation-'));
    try {
        const bin = join(directory, 'bin');
        mkdirSync(bin);
        const routes = {};
        const root = `repos/${input.repository}`;
        routes[`${root}/commits/${mergeSha}/pulls?per_page=100`] = [input.pulls];
        routes[`${root}/pulls/${prNumber}`] = input.pullDetail;
        routes[`${root}/pulls/${prNumber}/files?per_page=100`] = [input.pullFiles];
        routes[`${root}/git/commits/${mergeSha}`] = input.mergeCommit;
        routes[`${root}/git/commits/${headSha}`] = input.headCommit;
        routes[`${root}/commits/${headSha}/statuses?per_page=100`] = [[], input.statuses];
        routes[`${root}/commits/${headSha}/check-runs?filter=all&per_page=100`] = [{ total_count: input.checkRuns.total_count, check_runs: [] }, input.checkRuns];
        for (const [name, runs] of [['pr-fast', input.prFastRuns], ['pr-integration', input.prIntegrationRuns]]) {
            routes[`${root}/actions/workflows/${name}.yml/runs?head_sha=${headSha}&event=pull_request&per_page=100`] = [
                { total_count: runs.total_count, workflow_runs: [] }, runs
            ];
            for (const run of runs.workflow_runs) {
                const jobs = input.runJobs[run.id];
                routes[`${root}/actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`] = [
                    { total_count: jobs.total_count, jobs: jobs.jobs.slice(0, 1) },
                    { total_count: jobs.total_count, jobs: jobs.jobs.slice(1) }
                ];
                routes[`${root}/actions/runs/${run.id}`] = jobs.current_run;
            }
        }
        for (const [suiteId, suite] of Object.entries(input.checkSuites)) routes[`${root}/check-suites/${suiteId}`] = suite;
        alterRoutes(routes, root);
        const data = join(directory, 'routes.json');
        const calls = join(directory, 'calls.jsonl');
        writeFileSync(data, JSON.stringify(routes));
        writeFileSync(join(bin, 'gh'), `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(process.env.MOCK_CALLS, JSON.stringify(args) + '\\n');
const route = args.find(arg => arg.startsWith('repos/'));
const routes = JSON.parse(fs.readFileSync(process.env.MOCK_ROUTES, 'utf8'));
if (route === process.env.MOCK_FAIL_ROUTE || !(route in routes)) process.exit(1);
if (routes[route]?.sequence) {
    const calls = fs.readFileSync(process.env.MOCK_CALLS, 'utf8').trim().split('\\n').map(JSON.parse);
    const index = calls.filter(call => call.includes(route)).length - 1;
    process.stdout.write(JSON.stringify(routes[route].sequence[Math.min(index, routes[route].sequence.length - 1)]));
    process.exit(0);
}
process.stdout.write(JSON.stringify(routes[route]));
`, { mode: 0o755 });
        writeFileSync(join(bin, 'sleep'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
        const output = join(directory, 'github-output');
        const source = workflow.jobs['validation-source'].steps.find((step) => step.id === 'source');
        const result = spawnSync('bash', ['-c', source.run], {
            cwd: process.cwd(), encoding: 'utf8', timeout: 15000,
            env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, RUNNER_TEMP: directory,
                GITHUB_OUTPUT: output, GITHUB_EVENT_NAME: 'push', GITHUB_REF: 'refs/heads/master',
                GITHUB_REPOSITORY: input.repository, GITHUB_SHA: mergeSha,
                MOCK_ROUTES: data, MOCK_CALLS: calls, MOCK_FAIL_ROUTE: failRoute || '' }
        });
        return { ...result, output: readFileSync(output, 'utf8'),
            calls: readFileSync(calls, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) };
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
}

describe('production exact-head validation reuse', () => {
    it('accepts an identical merged tree with exact PR-bound jobs and trusted PaulBot approval', () => {
        expect(evaluateProductionValidationReuse(evidence())).toMatchObject({
            reusable: true,
            prNumber: 4605,
            headSha,
            impact: 'full'
        });
    });

    it('accepts a complete spec-only inventory with stable wrapper checks and the typed PaulBot verdict', () => {
        const input = evidence();
        input.pullDetail.changed_files = 13;
        input.pullFiles = [
            { filename: 'spec/league-platform/README.md' },
            ...Array.from({ length: 12 }, (_, index) => ({
                filename: `spec/league-platform/${String(index + 1).padStart(2, '0')}-feature.md`
            }))
        ];
        input.runJobs[102].jobs = input.runJobs[102].jobs.filter((job) => (
            ['change-impact', 'mobile-build', 'preview-smoke'].includes(job.name)
        ));
        input.runJobs[102].total_count = input.runJobs[102].jobs.length;
        input.statuses[0].description = 'Spec-only review and required CI passed';

        expect(evaluateProductionValidationReuse(input)).toMatchObject({
            reusable: true,
            impact: 'spec-only'
        });
    });

    it('rejects partial file inventory so omitted runtime paths cannot create a no-op release', () => {
        const input = evidence();
        input.pullDetail.changed_files = 2;
        input.pullFiles = [{ filename: 'spec/feature.md' }];

        expect(evaluateProductionValidationReuse(input)).toEqual({
            reusable: false,
            reason: 'complete merged PR file inventory is unavailable'
        });
    });

    it('requires the detailed pull response for the complete changed-file count', () => {
        const input = evidence();
        delete input.pullDetail;

        expect(evaluateProductionValidationReuse(input)).toEqual({
            reusable: false,
            reason: 'merged PR identity is incomplete'
        });
    });

    it('does not classify a runtime file renamed into spec as spec-only', () => {
        const input = evidence();
        input.pullFiles = [{
            filename: 'spec/dashboard.md',
            previous_filename: 'dashboard.html',
            status: 'renamed'
        }];

        expect(evaluateProductionValidationReuse(input)).toMatchObject({
            reusable: true,
            impact: 'full'
        });
    });

    it('rejects same-SHA workflow evidence produced for another PR and base', () => {
        const input = evidence();
        input.prFastRuns.workflow_runs[0].display_title = `pr-fast #999 -> support @ ${headSha}`;
        input.prIntegrationRuns.workflow_runs[0].display_title = `pr-integration #999 -> support @ ${headSha}`;
        expect(evaluateProductionValidationReuse(input).reusable).toBe(false);
    });

    it('rejects ambiguous multi-PR associations from either workflow', () => {
        const association = (number) => ({
            number,
            head: { sha: headSha, ref: 'codex/production-validation-reuse' },
            base: { ref: 'master' }
        });
        for (const runsKey of ['prFastRuns', 'prIntegrationRuns']) {
            const input = evidence();
            input[runsKey].workflow_runs[0].pull_requests = [association(4605), association(999)];
            expect(evaluateProductionValidationReuse(input)).toEqual({
                reusable: false,
                reason: 'exact PR-bound workflows and required jobs are incomplete'
            });
        }
    });

    it('rejects a supplied association whose exact head does not match', () => {
        const input = evidence();
        input.prFastRuns.workflow_runs[0].pull_requests = [{
            number: 4605,
            head: { sha: 'd'.repeat(40), ref: 'codex/production-validation-reuse' },
            base: { ref: 'master' }
        }];
        expect(evaluateProductionValidationReuse(input).reusable).toBe(false);
    });

    it('rejects a forged success context from an untrusted creator', () => {
        const input = evidence();
        input.statuses[0].creator = { id: 1, login: 'untrusted-writer', type: 'User' };
        expect(evaluateProductionValidationReuse(input)).toEqual({
            reusable: false,
            reason: 'trusted PR-bound PaulBot approval is missing'
        });
    });

    it('rejects a successful workflow whose required jobs were skipped', () => {
        const input = evidence();
        input.runJobs[101].jobs.find((job) => job.name === 'unit-tests').conclusion = 'skipped';
        expect(evaluateProductionValidationReuse(input)).toEqual({
            reusable: false,
            reason: 'exact PR-bound workflows and required jobs are incomplete'
        });
    });

    it('rejects integration reuse when any regression guard did not pass', () => {
        for (const regressionJob of [
            'regression-integration / firebase-rules-deploy-guard',
            'regression-integration / roster-chat-media-replay-smoke',
            'regression-integration / classic-browser-rules-contract'
        ]) {
            const input = evidence();
            input.runJobs[102].jobs.find((job) => job.name === regressionJob).conclusion = 'skipped';
            expect(evaluateProductionValidationReuse(input)).toEqual({
                reusable: false,
                reason: 'exact PR-bound workflows and required jobs are incomplete'
            });
        }
    });

    it('rejects status evidence for another PR, stale approval, and a different tree', () => {
        const wrongPr = evidence();
        wrongPr.statuses[0].target_url = 'https://github.com/pauljsnider/allplays/pull/999';
        expect(evaluateProductionValidationReuse(wrongPr).reusable).toBe(false);

        const stale = evidence();
        stale.statuses[0].updated_at = '2026-08-12T08:09:59Z';
        expect(evaluateProductionValidationReuse(stale).reusable).toBe(false);

        const differentTree = evidence();
        differentTree.mergeCommit.tree.sha = 'd'.repeat(40);
        expect(evaluateProductionValidationReuse(differentTree).reusable).toBe(false);
    });

    it.each(['prFastRuns', 'prIntegrationRuns'])('rejects superseding pending/failed executions in %s', (key) => {
        for (const [status, conclusion] of [['in_progress', null], ['completed', 'failure'], ['completed', 'cancelled']]) {
            const input = evidence();
            const newer = { ...input[key].workflow_runs[0], id: 999, run_number: 2, status, conclusion, updated_at: '2026-08-12T08:10:10Z' };
            input[key].workflow_runs.push(newer);
            input[key].total_count++;
            expect(evaluateProductionValidationReuse(input).reusable).toBe(false);
        }
    });

    it('a later-finishing old run cannot hide a newer pending execution', () => {
        const input = evidence(), old = input.prFastRuns.workflow_runs[0];
        old.updated_at = '2026-08-12T08:10:20Z';
        input.prFastRuns.workflow_runs.push({ ...old, id: 999, run_number: 2,
            status: 'in_progress', conclusion: null, updated_at: '2026-08-12T08:10:10Z' });
        input.prFastRuns.total_count++;
        expect(evaluateProductionValidationReuse(input).reusable).toBe(false);
    });

    it.each(['prFastRuns', 'prIntegrationRuns'])('requires complete, unambiguous workflow history in %s', (key) => {
        for (const mutate of [
            (runs) => { delete runs.total_count; },
            (runs) => { runs.total_count++; },
            (runs) => { runs.workflow_runs.push({ ...runs.workflow_runs[0] }); runs.total_count++; },
            (runs) => { runs.workflow_runs[0].updated_at = 'invalid'; },
            (runs) => { delete runs.workflow_runs[0].run_attempt; }
        ]) {
            const input = evidence();
            mutate(input[key]);
            expect(evaluateProductionValidationReuse(input).reusable).toBe(false);
        }
    });

    it('rejects jobs from another run/head/attempt, missing pagination, and a retry during collection', () => {
        for (const mutate of [
            (jobs) => { jobs.jobs[0].run_id = 999; },
            (jobs) => { jobs.jobs[0].head_sha = 'd'.repeat(40); },
            (jobs) => { jobs.jobs[0].run_attempt = 1; },
            (jobs) => { delete jobs.jobs[0].run_attempt; },
            (jobs) => { jobs.total_count++; },
            (jobs) => { jobs.jobs[1].id = jobs.jobs[0].id; },
            (jobs) => { delete jobs.current_run; },
            (jobs) => { jobs.current_run.run_attempt++; },
            (jobs) => { jobs.current_run.status = 'in_progress'; },
            (jobs) => { jobs.current_run.head_repository.full_name = 'other/repo'; }
        ]) {
            const input = evidence();
            mutate(input.runJobs[101]);
            expect(evaluateProductionValidationReuse(input).reusable).toBe(false);
        }
    });

    it('rejects malformed or superseding legacy approval instead of reviving an older success', () => {
        for (const change of [{ updated_at: 'invalid' }, { state: 'pending' }, { state: 'failure' }]) {
            const input = evidence();
            input.statuses.push({ ...input.statuses[0], id: 3002, updated_at: '2026-08-12T08:10:40Z', ...change });
            expect(evaluateProductionValidationReuse(input).reusable).toBe(false);
        }
    });

    it('rejects ambiguous approval identities and orders equal timestamps by immutable ID', () => {
        for (const id of [undefined, 0, 3001]) {
            const input = evidence();
            input.statuses.push({ ...input.statuses[0], id });
            expect(evaluateProductionValidationReuse(input).reusable).toBe(false);
        }
        const input = evidence();
        input.statuses.unshift({ ...input.statuses[0], id: 3002, state: 'pending' });
        expect(evaluateProductionValidationReuse(input).reusable).toBe(false);
    });

    it('does not infer PR-bound approval from an opaque v2 App check identity', () => {
        const input = evidence();
        input.statuses = [];
        // Actual v2 publisher contract: PR and run/attempt are not readable from
        // this opaque identity. A new issuer-authenticated receipt is prerequisite.
        input.checkRuns = [{
            id: 141577154969, name: 'paulbot-review-gate', app: { id: 4402800 },
            head_sha: headSha, status: 'completed', conclusion: 'success', pull_requests: [],
            external_id: 'paulbot-v2:335ed327d21be4c9ed8ca6ff398efe7248933cca8dddc33cf62b705e8f56e67b'
        }];
        expect(evaluateProductionValidationReuse(input)).toEqual({
            reusable: false, reason: 'latest App approval or complete check evidence is invalid'
        });
    });

    it('runs the real CLI with complete evidence and fails closed on unreadable JSON', () => {
        const directory = mkdtempSync(join(tmpdir(), 'production-validation-cli-'));
        try {
            const args = cliArgs(evidence(), directory);
            const run = () => spawnSync(process.execPath, ['scripts/verify-production-validation-reuse.mjs', ...args], {
                encoding: 'utf8'
            });
            expect(run().status).toBe(0);
            expect(JSON.parse(run().stdout).reusable).toBe(true);
            for (const contents of ['{', 'null']) {
                writeFileSync(join(directory, 'pr-fast-runs.json'), contents);
                const result = run();
                expect(result.status).toBe(0);
                expect(JSON.parse(result.stdout).reusable).toBe(false);
            }
            rmSync(join(directory, 'pr-fast-runs.json'));
            expect(JSON.parse(run().stdout).reusable).toBe(false);
        } finally {
            rmSync(directory, { recursive: true, force: true });
        }
    });

    it('collects all history and exact-attempt jobs through the actual Actions shell/CLI', () => {
        const result = collectEvidence(evidence());
        expect(result.stderr).toBe('');
        expect(result.status).toBe(0);
        expect(result.output).toContain('reuse_pr_validation=true');
        for (const args of result.calls.filter((args) => args.some((arg) => arg.includes('?per_page=') || arg.includes('&per_page=')))) {
            expect(args).toContain('--paginate');
            expect(args).toContain('--slurp');
        }
        expect(result.calls.some((args) => args.some((arg) => arg.includes('/runs/101/attempts/2/jobs?')))).toBe(true);
        expect(result.calls.flat().join(' ')).not.toContain('status=success');
    });

    it('collects genuine v2 emitter proof through the actual shell and CLI', () => {
        const result = collectEvidence(v2Evidence());
        expect(result.status).toBe(0);
        expect(result.output).toContain('reuse_pr_validation=true');
        expect(result.calls.flat().join(' ')).toContain('check-runs?filter=all&per_page=100');
        expect(result.calls.flat().join(' ')).toContain('check-suites/3000');
    });

    it.each(['pulls','detail','files','merge','head','checks','gate-suite','actions-suite','fast','integration','jobs','current','statuses'])(
        'v2 collection fails closed on unreadable %s', (kind) => {
            const input = v2Evidence(), root = `repos/${input.repository}`, head = input.pullDetail.head.sha;
            const routes = { pulls: `/commits/${input.mergeSha}/pulls?per_page=100`, detail: '/pulls/5252',
                files: '/pulls/5252/files?per_page=100', merge: `/git/commits/${input.mergeSha}`, head: `/git/commits/${head}`,
                checks: `/commits/${head}/check-runs?filter=all&per_page=100`, 'gate-suite': '/check-suites/3000',
                'actions-suite': '/check-suites/3100', fast: `/actions/workflows/pr-fast.yml/runs?head_sha=${head}&event=pull_request&per_page=100`,
                integration: `/actions/workflows/pr-integration.yml/runs?head_sha=${head}&event=pull_request&per_page=100`,
                jobs: '/actions/runs/1100/attempts/1/jobs?per_page=100', current: '/actions/runs/1100',
                statuses: `/commits/${head}/statuses?per_page=100` };
            const result = collectEvidence(input, { failRoute: root + routes[kind] });
            expect(result.output).not.toContain('reuse_pr_validation=true');
        });

    it('falls back when a legacy revocation appears during collection', () => {
        const input = v2Evidence();
        const result = collectEvidence(input, { alterRoutes(routes, root) {
            const route = `${root}/commits/${input.pullDetail.head.sha}/statuses?per_page=100`;
            routes[route] = { sequence: [[[]], [[{ id: 99, context: 'paulbot-review-gate', state: 'pending', updated_at: '2026-11-29T16:30:01Z' }]]] };
        } });
        expect(result.output).not.toContain('reuse_pr_validation=true');
        expect(result.stdout).toContain('Legacy gate history changed or unreadable');
    });

    it('falls back when a superseding gate appears during collection', () => {
        const input = v2Evidence();
        const result = collectEvidence(input, { alterRoutes(routes, root) {
            const route = `${root}/commits/${input.pullDetail.head.sha}/check-runs?filter=all&per_page=100`;
            const first = routes[route], final = structuredClone(first);
            final[0].total_count++; final[1].total_count++;
            final[1].check_runs.push({ ...final[1].check_runs[0], id: 99999, status: 'in_progress', conclusion: null });
            routes[route] = { sequence: [first, final] };
        } });
        expect(result.output).not.toContain('reuse_pr_validation=true');
        expect(result.stdout).toContain('Check history changed or unreadable');
    });

    it('keeps fallback when a later status page revokes approval', () => {
        const input = evidence();
        input.statuses.push({ ...input.statuses[0], id: 3002, state: 'pending', updated_at: '2026-08-12T08:10:40Z' });
        const result = collectEvidence(input);
        expect(result.status).toBe(0);
        expect(result.output).not.toContain('reuse_pr_validation=true');
    });

    it.each(['history', 'jobs', 'current-run', 'statuses', 'checks'])('keeps fallback on a %s read failure', (kind) => {
        const root = 'repos/pauljsnider/allplays';
        const failRoute = {
            history: `${root}/actions/workflows/pr-fast.yml/runs?head_sha=${headSha}&event=pull_request&per_page=100`,
            jobs: `${root}/actions/runs/101/attempts/2/jobs?per_page=100`,
            'current-run': `${root}/actions/runs/101`,
            statuses: `${root}/commits/${headSha}/statuses?per_page=100`,
            checks: `${root}/commits/${headSha}/check-runs?filter=all&per_page=100`
        }[kind];
        const result = collectEvidence(evidence(), { failRoute });
        expect(result.status).toBe(0);
        expect(result.output).not.toContain('reuse_pr_validation=true');
    });

    it('keeps fallback if the run is retried while collecting attempt-specific jobs', () => {
        const result = collectEvidence(evidence(), { alterRoutes(routes, root) {
            routes[`${root}/actions/runs/101`].run_attempt++;
        } });
        expect(result.status).toBe(0);
        expect(result.output).not.toContain('reuse_pr_validation=true');
    });

    it('keeps fallback if a new execution appears after the initial workflow history read', () => {
        const result = collectEvidence(evidence(), { alterRoutes(routes, root) {
            const route = `${root}/actions/workflows/pr-fast.yml/runs?head_sha=${headSha}&event=pull_request&per_page=100`;
            const first = routes[route];
            const final = structuredClone(first);
            final[0].total_count++;
            final[1].total_count++;
            final[1].workflow_runs.push({ ...workflowRun('pr-fast'), id: 999, run_number: 2, status: 'in_progress', conclusion: null });
            routes[route] = { sequence: [first, final] };
        } });
        expect(result.status).toBe(0);
        expect(result.stdout).toContain('Workflow history changed during collection');
        expect(result.output).not.toContain('reuse_pr_validation=true');
    });

    it('publishes PR/base identity in both workflow runs and gates duplicate production tests', () => {
        const identity = '#${{ github.event.pull_request.number }} -> ${{ github.event.pull_request.base.ref }} @ ${{ github.event.pull_request.head.sha }}';
        expect(fastWorkflowSource).toContain(`run-name: "pr-fast ${identity}"`);
        expect(integrationWorkflowSource).toContain(`run-name: "pr-integration ${identity}"`);
        expect(workflowSource).toContain('commits/${head_sha}/statuses');
        expect(workflow.jobs['unit-tests'].needs).toBe('validation-source');
        expect(workflow.jobs['unit-tests'].if).toContain("reuse_pr_validation != 'true'");
        expect(workflow.jobs['regression-guards'].needs).toBe('validation-source');
        expect(workflow.jobs['regression-guards'].if).toContain("reuse_pr_validation != 'true'");
        expect(workflow.jobs['production-validation-gate'].if).toBe('always()');
    });

    it('runs the same demo-only browser/rules contract when production validation cannot be reused', () => {
        const steps = workflow.jobs['regression-guards'].steps;
        const run = steps.find(step => step.name === 'Run Classic browser contract against real Firestore rules');
        expect(run.run).toContain('emulators:exec --only firestore');
        expect(run.run).toContain('--project demo-allplays-classic-contract');
        expect(run.run).toContain('playwright.rules.config.js');
        expect(run.if).toBeUndefined();
        expect(run['continue-on-error']).toBeUndefined();
        expect(steps.find(step => step.name === 'Setup Java').with['java-version']).toBe(21);
        const input = evidence();
        input.runJobs[102].jobs = input.runJobs[102].jobs.filter(job => !job.name.endsWith('/ classic-browser-rules-contract'));
        expect(evaluateProductionValidationReuse(input).reusable).toBe(false);
    });

    it('continues the fail-closed deploy chain after reusable validation skips duplicate jobs', () => {
        expect(workflow.jobs['validate-production-smoke-config'].if).toContain(
            "needs.validation-source.outputs.change_impact != 'spec-only'"
        );
        expect(workflow.jobs['prepare-deploy'].if).toContain(
            "needs.validation-source.outputs.change_impact != 'spec-only'"
        );
        expect(workflow.jobs.deploy.if).toBe(
            "!cancelled() && needs.prepare-deploy.result == 'success'"
        );
        expect(workflow.jobs['deploy-pages'].if).toBe(
            "always() && needs.prepare-deploy.result == 'success' && needs.deploy.result == 'success' && needs.deploy.outputs.application_verified == 'true' && vars.RELEASE_GITHUB_PAGES_DEPLOY_ENABLED == 'true'"
        );
    });
});
