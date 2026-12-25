import { readFileSync } from 'node:fs';

const emitted = JSON.parse(readFileSync('tests/fixtures/paulbot-validation-gate.json', 'utf8'));
const rawProof = JSON.parse(emitted.body.output.summary.match(/<!-- paulbot-validation:v1 (.+) -->/)[1]);
const repository = rawProof.binding.repository, headSha = rawProof.binding.head_sha;
const baseSha = rawProof.binding.base_sha, mergeSha = 'c'.repeat(40), treeSha = 'd'.repeat(40);

export function v2Evidence() {
    const gate = { ...structuredClone(emitted.body), id: 9001,
        url: `https://api.github.com/repos/${repository}/check-runs/9001`,
        app: { id: 4402800, slug: 'allplays-paulbot' }, check_suite: { id: 3000 },
        started_at: rawProof.approved_at, completed_at: rawProof.approved_at };
    const pullDetail = { number: rawProof.pr_number, state: 'closed', merged_at: '2026-11-29T16:31:00Z',
        merge_commit_sha: mergeSha, changed_files: 1,
        head: { sha: headSha, ref: 'producer/work', repo: { full_name: repository } },
        base: { ref: 'master', repo: { full_name: repository } } };
    const result = { repository, mergeSha, pulls: [pullDetail], pullDetail,
        mergeCommit: { sha: mergeSha, tree: { sha: treeSha }, parents: [{ sha: baseSha }] },
        headCommit: { sha: headSha, tree: { sha: treeSha } }, pullFiles: [{ filename: 'js/example.js' }],
        runJobs: {}, statuses: [], checkRuns: { total_count: 6, check_runs: [gate] },
        checkSuites: { 3000: { id: 3000, app: gate.app, repository: { full_name: repository }, head_sha: headSha } } };
    for (const [name, runId, suiteId] of [['pr-fast', 1100, 3100], ['pr-integration', 1101, 3101]]) {
        const run = { id: runId, run_attempt: 1, run_number: 1, status: 'completed', conclusion: 'success', event: 'pull_request',
            head_sha: headSha, head_branch: 'producer/work', head_repository: { full_name: repository },
            path: `.github/workflows/${name}.yml`, check_suite_id: suiteId,
            display_title: `${name} #5252 -> master @ ${headSha}`, pull_requests: [], updated_at: '2026-11-29T16:29:50Z' };
        result[name === 'pr-fast' ? 'prFastRuns' : 'prIntegrationRuns'] = { total_count: 1, workflow_runs: [run] };
        const names = name === 'pr-fast' ? ['change-impact','unit-tests','cache-bust-guard','app-quality'] :
            ['change-impact','regression-integration / firebase-rules-deploy-guard',
                'regression-integration / roster-chat-media-replay-smoke',
                'regression-integration / classic-browser-rules-contract','mobile-build','preview-smoke'];
        const jobs = names.map((jobName, index) => {
            const ref = rawProof.checks.find((ref) => ref.check === jobName);
            return { id: runId * 100 + index, name: jobName, run_id: runId, run_attempt: 1, run_number: 1, head_sha: headSha,
                status: 'completed', conclusion: 'success', started_at: '2026-11-29T16:29:00Z', completed_at: run.updated_at,
                check_run_url: `https://api.github.com/repos/${repository}/check-runs/${ref?.check_id || runId * 100 + index}` };
        });
        result.runJobs[runId] = { total_count: jobs.length, jobs, current_run: structuredClone(run) };
        result.checkSuites[suiteId] = { id: suiteId, head_sha: headSha, app: { id: 15368 }, repository: { full_name: repository } };
    }
    for (const ref of rawProof.checks) result.checkRuns.check_runs.push({ id: ref.check_id, name: ref.check,
        url: `https://api.github.com/repos/${repository}/check-runs/${ref.check_id}`, head_sha: headSha,
        app: { id: 15368 }, check_suite: { id: ref.run_id === 1100 ? 3100 : 3101 },
        status: 'completed', conclusion: 'success', completed_at: '2026-11-29T16:29:50Z' });
    return result;
}
