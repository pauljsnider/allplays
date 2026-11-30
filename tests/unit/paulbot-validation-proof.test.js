import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { canonical } from '../../scripts/verify-paulbot-validation-proof.mjs';
import { evaluateProductionValidationReuse } from '../../scripts/verify-production-validation-reuse.mjs';

import { v2Evidence as evidence } from '../helpers/paulbot-validation-evidence.js';
const rawProof = JSON.parse(JSON.parse(readFileSync('tests/fixtures/paulbot-validation-gate.json', 'utf8')).body.output.summary.match(/<!-- paulbot-validation:v1 (.+) -->/)[1]);
const repository = rawProof.binding.repository, headSha = rawProof.binding.head_sha, baseSha = rawProof.binding.base_sha;

function editProof(input, change) {
    const gate = input.checkRuns.check_runs[0];
    const proof = structuredClone(rawProof); change(proof);
    gate.output.summary = `<!-- paulbot-validation:v1 ${canonical(proof)} -->`;
}

describe('actual factory emitter contract with injected API transport metadata', () => {
    it('accepts exact bytes emitted by LandingCallbacks.land, with strict API joins', () => {
        expect(evaluateProductionValidationReuse(evidence())).toMatchObject({ reusable: true, prNumber: 5252, headSha });
    });
    const mutations = {
        'wrong App': (i) => { i.checkRuns.check_runs[0].app.id = 1; },
        'wrong App slug': (i) => { i.checkRuns.check_runs[0].app.slug = 'other'; },
        'wrong gate route': (i) => { i.checkRuns.check_runs[0].url += '/other'; },
        'wrong gate suite': (i) => { i.checkSuites[3000].head_sha = baseSha; },
        'missing gate suite': (i) => { delete i.checkSuites[3000]; },
        'wrong head': (i) => { i.checkRuns.check_runs[0].head_sha = baseSha; },
        'partial check inventory': (i) => { i.checkRuns.total_count++; },
        'missing check inventory': (i) => { delete i.checkRuns; },
        'duplicate check IDs': (i) => { i.checkRuns.check_runs.push(i.checkRuns.check_runs[0]); i.checkRuns.total_count++; },
        'hash appearance only': (i) => { i.checkRuns.check_runs[0].output.summary = 'clean'; },
        'duplicate receipt': (i) => { i.checkRuns.check_runs[0].output.summary += i.checkRuns.check_runs[0].output.summary; },
        'oversize receipt': (i) => { i.checkRuns.check_runs[0].output.summary += 'x'.repeat(16001); },
        'duplicate JSON key': (i) => { i.checkRuns.check_runs[0].output.summary = i.checkRuns.check_runs[0].output.summary.replace('"schema":', '"schema":"unknown","schema":'); },
        'wrong schema': (i) => editProof(i, (p) => { p.schema = 'v2'; }),
        'unexpected field': (i) => editProof(i, (p) => { p.extra = true; }),
        'wrong PR': (i) => editProof(i, (p) => { p.pr_number++; }),
        'untyped PR': (i) => editProof(i, (p) => { p.pr_number = String(p.pr_number); }),
        'wrong repo': (i) => editProof(i, (p) => { p.binding.repository = 'other/repo'; }),
        'wrong bound head': (i) => editProof(i, (p) => { p.binding.head_sha = baseSha; }),
        'wrong bound base': (i) => editProof(i, (p) => { p.binding.base_sha = headSha; }),
        'wrong squash parent': (i) => { i.mergeCommit.parents[0].sha = headSha; },
        'unknown policy source': (i) => editProof(i, (p) => { p.policy.source_sha256 = '0'.repeat(64); }),
        'unknown policy contract': (i) => editProof(i, (p) => { p.policy.contract = 'anything'; }),
        'unknown policy profile': (i) => editProof(i, (p) => { p.policy.profile = 'anything'; }),
        'policy preimage mismatch': (i) => editProof(i, (p) => { p.policy.digest = '0'.repeat(64); }),
        'review preimage mismatch': (i) => editProof(i, (p) => { p.binding.review_round_id += 'x'; }),
        'wrong checkout tree': (i) => { i.headCommit.tree.sha = headSha; },
        'missing CI ref': (i) => editProof(i, (p) => { p.checks.pop(); }),
        'wrong CI run': (i) => editProof(i, (p) => { p.checks[0].run_id++; }),
        'wrong CI attempt': (i) => editProof(i, (p) => { p.checks[0].attempt++; }),
        'wrong CI workflow': (i) => editProof(i, (p) => { p.checks[0].workflow_path = 'other'; }),
        'wrong CI issuer': (i) => { i.checkRuns.check_runs[1].app.id = 1; },
        'wrong CI suite issuer': (i) => { i.checkSuites[3100].app.id = 1; },
        'wrong CI suite join': (i) => { i.checkRuns.check_runs[1].check_suite.id = 3101; },
        'wrong CI job join': (i) => { i.runJobs[1100].jobs[1].check_run_url += '0'; },
        'same-ID pending retry': (i) => { i.runJobs[1100].current_run.run_attempt++; },
        'new pending run': (i) => { i.prFastRuns.workflow_runs.push({ ...i.prFastRuns.workflow_runs[0], id: 1200, run_number: 2, updated_at: '2026-11-29T16:30:01Z', status: 'in_progress' }); i.prFastRuns.total_count++; },
        'approval predates CI': (i) => editProof(i, (p) => { p.approved_at = '2026-11-29T16:28:00Z'; }),
        'invalid approval timestamp': (i) => editProof(i, (p) => { p.approved_at = 'yesterday'; }),
        'stale approval': (i) => { i.pullDetail.merged_at = '2026-11-29T18:31:00Z'; },
        'post-merge gate': (i) => { i.checkRuns.check_runs[0].completed_at = '2026-11-29T16:32:00Z'; },
        'future approval': (i) => editProof(i, (p) => { p.approved_at = '2026-11-29T17:30:00Z'; })
    };
    it.each(Object.keys(mutations))('rejects %s', (name) => {
        const input = evidence(); mutations[name](input);
        expect(evaluateProductionValidationReuse(input).reusable).toBe(false);
    });
    it.each(['pending','failure','wrong-issuer','invalid-time'])('later legacy %s vetoes valid App approval', (kind) => {
        const input = evidence();
        const status = { id: 99, context: 'paulbot-review-gate', state: kind === 'failure' ? 'failure' : 'pending',
            creator: { id: kind === 'wrong-issuer' ? 1 : 309595148, login: 'allplays-paulbot[bot]', type: 'Bot' },
            target_url: `https://github.com/${repository}/pull/5252`,
            updated_at: kind === 'invalid-time' ? 'invalid' : '2026-11-29T16:30:01Z' };
        input.statuses = [status];
        expect(evaluateProductionValidationReuse(input).reusable).toBe(false);
        if (kind !== 'invalid-time') {
            status.updated_at = '2026-11-29T16:29:59Z';
            expect(evaluateProductionValidationReuse(input).reusable).toBe(true);
        }
    });

    it.each(['pending','failure','wrong-issuer','malformed'])('newest %s gate blocks older valid App and legacy approvals', (kind) => {
        const input = evidence(), later = structuredClone(input.checkRuns.check_runs[0]);
        later.id = 99999; later.url = `https://api.github.com/repos/${repository}/check-runs/${later.id}`;
        if (kind === 'pending') { later.status = 'in_progress'; later.conclusion = null; }
        if (kind === 'failure') later.conclusion = 'failure';
        if (kind === 'wrong-issuer') later.app.id = 1;
        if (kind === 'malformed') later.output.summary = 'no receipt';
        input.checkRuns.check_runs.push(later); input.checkRuns.total_count++;
        input.statuses = [{ id: 100000, context: 'paulbot-review-gate', state: 'success',
            creator: { id: 309595148, login: 'allplays-paulbot[bot]', type: 'Bot' },
            target_url: `https://github.com/${repository}/pull/5252`,
            description: 'Current-head review, review remediation, and CI passed', updated_at: '2026-11-29T16:30:30Z' }];
        expect(evaluateProductionValidationReuse(input).reusable).toBe(false);
    });
});
