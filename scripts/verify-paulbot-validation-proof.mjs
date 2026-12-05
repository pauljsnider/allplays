import { createHash } from 'node:crypto';

const sourcePolicy = 'df4512898279941a095b41c4b36620f36aaa8ab4d342a960aa3093d3b63b9c00';
const workflows = Object.freeze({
    'app-quality': '.github/workflows/pr-fast.yml',
    'cache-bust-guard': '.github/workflows/pr-fast.yml',
    'mobile-build': '.github/workflows/pr-integration.yml',
    'preview-smoke': '.github/workflows/pr-integration.yml',
    'unit-tests': '.github/workflows/pr-fast.yml'
});
const keysAre = (value, keys) => value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).sort().join(',') === [...keys].sort().join(',');
const id = (value) => Number.isSafeInteger(value) && value > 0;
const sha = (value) => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
const hash = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const token = (value) => typeof value === 'string' && /^[A-Za-z0-9:_-]{1,160}$/.test(value);
const time = (value) => typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?Z$/.test(value)
    && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 19) === value.slice(0, 19)
    ? Date.parse(value) : NaN;
export const canonical = (value) => JSON.stringify(value, (_, item) => item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map((key) => [key, item[key]])) : item);
const digest = (value) => createHash('sha256').update(canonical(value)).digest('hex');

// undefined means complete history with no named App gate; false means the
// latest named gate vetoes reuse, including the legacy path. Never prefilter
// issuer/status before choosing supersession.
export function verifyPaulBotValidationProof({ checkRuns, checkSuites, repository, prNumber, headSha, mergeCommit,
    mergedAt, fastRun, integrationRun, runJobs }) {
    const rows = checkRuns?.check_runs;
    if (!Array.isArray(rows) || checkRuns.total_count !== rows.length || rows.length > 1000
        || new Set(rows.map((row) => row?.id)).size !== rows.length || rows.some((row) => !id(row?.id))) return false;
    const named = rows.filter((row) => row.name === 'paulbot-review-gate');
    if (named.length === 0) return undefined;
    const gate = [...named].sort((a, b) => a.id - b.id).at(-1);
    if (gate.app?.id !== 4402800 || gate.app?.slug !== 'allplays-paulbot'
        || gate.head_sha !== headSha || gate.status !== 'completed' || gate.conclusion !== 'success'
        || gate.url !== `https://api.github.com/repos/${repository}/check-runs/${gate.id}`
        || !id(gate.check_suite?.id)) return false;
    const gateSuite = checkSuites?.[gate.check_suite.id];
    if (gateSuite?.id !== gate.check_suite.id || gateSuite?.head_sha !== headSha
        || gateSuite?.app?.id !== 4402800 || gateSuite?.repository?.full_name !== repository) return false;
    const summary = gate.output?.summary;
    if (typeof summary !== 'string' || Buffer.byteLength(summary) > 16000) return false;
    const markers = [...summary.matchAll(/<!-- paulbot-validation:v1 ([^\n]+) -->/g)];
    if (markers.length !== 1 || summary.split('paulbot-validation:').length !== 2) return false;
    let proof;
    try { proof = JSON.parse(markers[0][1]); } catch { return false; }
    // Canonical bytes also reject duplicate JSON keys and ambiguous spellings.
    if (canonical(proof) !== markers[0][1]
        || !keysAre(proof, ['schema','pr_number','binding','policy','checks','approved_at'])
        || proof.schema !== 'paulbot-validation-v1' || proof.pr_number !== prNumber || !id(proof.pr_number)
        || !keysAre(proof.binding, ['repository','head_sha','base_sha','coverage_id','generation','review_round_id'])
        || proof.binding.repository !== repository || proof.binding.head_sha !== headSha
        || !sha(proof.binding.base_sha) || !id(proof.binding.generation)
        || !token(proof.binding.coverage_id) || !token(proof.binding.review_round_id)
        || mergeCommit.parents?.length !== 1 || mergeCommit.parents[0].sha !== proof.binding.base_sha
        || !keysAre(proof.policy, ['contract','profile','source_sha256','digest'])
        || proof.policy.contract !== 'review-and-ci-settled-v1' || proof.policy.source_sha256 !== sourcePolicy
        || !['ordinary-codex-v1','expanded-v1','operator-workflow-v1'].includes(proof.policy.profile)
        || !hash(proof.policy.digest)
        || gate.external_id !== `paulbot-v2:${digest({ pr_number: prNumber, binding: proof.binding, policy: proof.policy.digest })}`
        || !Array.isArray(proof.checks) || proof.checks.length !== 5
        || proof.checks.map((ref) => ref?.check).join(',') !== Object.keys(workflows).join(',')) return false;
    const approved = time(proof.approved_at), started = time(gate.started_at), completed = time(gate.completed_at);
    const merged = time(mergedAt);
    const finished = Math.max(time(fastRun.updated_at), time(integrationRun.updated_at));
    // This is pre-merge approval, not a new receipt minted after publication.
    if (![approved,started,completed,merged,finished].every(Number.isFinite)
        || !(finished <= approved && approved <= started && started <= completed && completed <= merged)
        || approved - finished > 3600000 || merged - approved > 3600000 || completed - approved > 300000) return false;
    return proof.checks.every((ref) => {
        if (!keysAre(ref, ['check','check_id','run_id','attempt','workflow_path'])
            || !id(ref.check_id) || !id(ref.run_id) || !id(ref.attempt) || ref.workflow_path !== workflows[ref.check]) return false;
        const run = ref.workflow_path === fastRun.path ? fastRun : integrationRun;
        if (ref.run_id !== run.id || ref.attempt !== run.run_attempt || ref.workflow_path !== run.path
            || !id(run.check_suite_id)) return false;
        const jobs = runJobs[run.id]?.jobs?.filter((job) => job.name === ref.check);
        const checks = rows.filter((check) => check.id === ref.check_id);
        if (jobs?.length !== 1 || checks.length !== 1) return false;
        const job = jobs[0], check = checks[0];
        return job.check_run_url === `https://api.github.com/repos/${repository}/check-runs/${ref.check_id}`
            && check.url === job.check_run_url && check.name === ref.check && check.app?.id === 15368
            && check.head_sha === headSha && check.check_suite?.id === run.check_suite_id
            && checkSuites?.[run.check_suite_id]?.id === run.check_suite_id
            && checkSuites[run.check_suite_id].head_sha === headSha
            && checkSuites[run.check_suite_id].app?.id === 15368
            && checkSuites[run.check_suite_id].repository?.full_name === repository && check.status === 'completed' && check.conclusion === 'success'
            && Number.isFinite(time(check.completed_at)) && time(check.completed_at) <= approved
            && time(check.completed_at) >= time(job.started_at) && time(check.completed_at) <= finished
            && Number.isFinite(time(job.completed_at)) && time(job.completed_at) <= approved;
    });
}
