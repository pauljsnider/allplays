import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const read = name => readFileSync(`.github/workflows/${name}.yml`, 'utf8');
const workflowSource = read('deploy-prod');
const workflow = parse(workflowSource);
const fastWorkflowSource = read('pr-fast');
const integrationWorkflowSource = read('pr-integration');

describe('fresh production validation', () => {
    it('fails closed unless all prerequisites completed successfully', () => {
        const gate = workflow.jobs['production-validation-gate'];
        expect(gate.needs).toEqual(['validation-source', 'unit-tests', 'regression-guards']);
        const step = gate.steps[0];
        expect(Object.values(step.env)).toEqual(gate.needs.map(name => '${{ needs.' + name + '.result }}'));
        const env = Object.fromEntries(Object.keys(step.env).map(name => [name, 'success']));
        const run = overrides => spawnSync('bash', ['-c', step.run], { env: { ...env, ...overrides } }).status;
        expect(run({})).toBe(0);
        for (const name of Object.keys(env)) {
            for (const result of ['failure', 'cancelled', 'skipped', '']) {
                expect(run({ [name]: result })).toBe(1);
            }
        }
    });

    it('publishes PR/base identity in both workflow runs and always runs both production suites', () => {
        const identity = '#${{ github.event.pull_request.number }} -> ${{ github.event.pull_request.base.ref }} @ ${{ github.event.pull_request.head.sha }}';
        expect(fastWorkflowSource).toContain(`run-name: "pr-fast ${identity}"`);
        expect(integrationWorkflowSource).toContain(`run-name: "pr-integration ${identity}"`);
        expect(workflowSource).not.toMatch(/reuse_pr_validation|paulbot-review-gate/i);
        expect(workflow.jobs['unit-tests'].needs).toBe('validation-source');
        expect(workflow.jobs['unit-tests'].if).toBeUndefined();
        expect(workflow.jobs['regression-guards'].needs).toBe('validation-source');
        expect(workflow.jobs['regression-guards'].if).toBeUndefined();
        expect(workflow.jobs['production-validation-gate'].if).toBe('always()');
    });

    it('runs the same demo-only browser/rules contract on every production run', () => {
        const steps = workflow.jobs['regression-guards'].steps;
        const run = steps.find(step => step.name === 'Run Classic browser contract against real Firestore rules');
        expect(run.run).toContain('emulators:exec --only firestore');
        expect(run.run).toContain('--project demo-allplays-classic-contract');
        expect(run.run).toContain('playwright.rules.config.js');
        expect(run.if).toBeUndefined();
        expect(run['continue-on-error']).toBeUndefined();
        expect(steps.find(step => step.name === 'Setup Java').with['java-version']).toBe(21);
    });

    it('continues the fail-closed deploy chain after fresh validation', () => {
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
