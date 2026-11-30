import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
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
        prFastRuns: { workflow_runs: [workflowRun('pr-fast')] },
        prIntegrationRuns: { workflow_runs: [workflowRun('pr-integration')] },
        runJobs: {
            101: {
                jobs: ['change-impact', 'unit-tests', 'cache-bust-guard', 'app-quality'].map((name) => ({
                    name,
                    status: 'completed',
                    conclusion: 'success'
                }))
            },
            102: {
                jobs: [
                    'change-impact',
                    'regression-integration / firebase-rules-deploy-guard',
                    'regression-integration / roster-chat-media-replay-smoke',
                    'regression-integration / classic-browser-rules-contract',
                    'mobile-build',
                    'preview-smoke'
                ].map((name) => ({
                    name,
                    status: 'completed',
                    conclusion: 'success'
                }))
            }
        },
        statuses: [{
            context: 'paulbot-review-gate',
            state: 'success',
            creator: { id: 309595148, login: 'allplays-paulbot[bot]', type: 'Bot' },
            target_url: 'https://github.com/pauljsnider/allplays/pull/4605',
            description: 'Current-head review, review remediation, and CI passed',
            updated_at: '2026-08-12T08:10:30Z'
        }]
    };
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
