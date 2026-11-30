import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';

import { verifyFirebaseFunctionsDeployLog } from '../../scripts/verify-firebase-functions-deploy-log.mjs';

function read(path) {
    return readFileSync(resolve(process.cwd(), path), 'utf8');
}

const production = read('.github/workflows/deploy-prod.yml');
const postDeploy = read('.github/workflows/post-deploy-smoke.yml');
const functionsSource = read('functions/index.js');
const preview = read('.github/workflows/deploy-preview-trusted.yml');
const candidate = read('.github/workflows/deploy-candidate-host.yml');
const productionExtractorSha256 = createHash('sha256')
    .update(read('scripts/extract-production-functions-handoff.py'))
    .digest('hex');
const productionNativeWebAuthIamVerifierSha256 = createHash('sha256')
    .update(read('scripts/verify-native-web-auth-iam.mjs'))
    .digest('hex');
const productionFirebaseApplicationVerifierSha256 = createHash('sha256')
    .update(read('scripts/verify-firebase-application-deployment.mjs'))
    .digest('hex');
const productionFirebaseFunctionsDeployLogVerifierSha256 = createHash('sha256')
    .update(read('scripts/verify-firebase-functions-deploy-log.mjs'))
    .digest('hex');
const previewVerifierSha256 = createHash('sha256')
    .update(read('scripts/verify-preview-deploy-trigger.mjs'))
    .digest('hex');
const artifactSha = '1234567890abcdef1234567890abcdef12345678';

function verifyFunctionsDeployLog(deployLog) {
    return verifyFirebaseFunctionsDeployLog({
        deployLog,
        targets: 'functions:createTeam,functions:sendInvite',
        artifactSha,
        projectId: 'game-flow-c6311'
    });
}

function workflowJobs(source) {
    return Object.values(parseYaml(source).jobs);
}

function expectPinnedActions(workflow) {
    const actions = [...workflow.matchAll(/^\s*uses:\s+([^\s#]+)/gm)].map((match) => match[1]);
    expect(actions.length).toBeGreaterThan(0);
    for (const action of actions) {
        expect(action).toMatch(/^[^@]+@[0-9a-f]{40}$/);
    }
}

describe('Firebase deploy Workload Identity boundary', () => {
    it('uses only pinned keyless authentication in all credentialed deployers', () => {
        for (const workflow of [production, preview]) {
            expectPinnedActions(workflow);
            expect(workflow).toContain('id-token: write');
            expect(workflow).toMatch(/google-github-actions\/auth@[0-9a-f]{40}/);
            expect(workflow).toContain('workload_identity_provider: ${{ vars.FIREBASE_DEPLOY_WORKLOAD_IDENTITY_PROVIDER }}');
            expect(workflow).toContain('service_account: ${{ vars.FIREBASE_DEPLOY_SERVICE_ACCOUNT }}');
            expect(workflow).toContain('project_id: game-flow-c6311');
            expect(workflow).toContain('create_credentials_file: true');
            expect(workflow).toContain('cleanup_credentials: true');
            expect(workflow).not.toContain('secrets.FIREBASE_SERVICE_ACCOUNT_GAME_FLOW_C6311');
            expect(workflow).not.toMatch(/credentials_json\s*:/i);
            expect(workflow).not.toMatch(/^\s*GOOGLE_APPLICATION_CREDENTIALS\s*:\s*\S+/m);
        }
        expect(production.match(/google-github-actions\/auth@[0-9a-f]{40}/g)).toHaveLength(4);
        expect(preview.match(/google-github-actions\/auth@[0-9a-f]{40}/g)).toHaveLength(1);
        expect(candidate).not.toContain('google-github-actions/auth');
        expect(candidate).not.toContain('id-token: write');
        expect(candidate).not.toContain('project_id: game-flow-c6311');
    });

    it('keeps raw preview input and dependency preparation in a separate no-OIDC job', () => {
        const archiveCheck = preview.indexOf('python3 scripts/extract-preview-hosting-artifact.py');
        const trustedConfig = preview.indexOf('node scripts/write-firebase-hosting-config.mjs');
        const install = preview.indexOf('firebase-tools@15.24.0');
        const exactHeadCheck = preview.indexOf('name: Re-verify current pull-request head before trusted handoff');
        const handoff = preview.indexOf('name: Upload sanitized trusted deploy handoff');
        const authentication = preview.indexOf('uses: google-github-actions/auth@');
        const deployStep = preview.indexOf('name: Deploy fixed Firebase Hosting preview channel');
        const verifierHashCheck = preview.indexOf(`expected_verifier_sha256='${previewVerifierSha256}'`);
        const verifierExecution = preview.indexOf('node "$verifier"');
        const deploy = preview.indexOf('hosting:channel:deploy "$CURRENT_CHANNEL"');
        const cleanup = preview.indexOf('name: Remove ephemeral Google credential file');
        const comment = preview.indexOf('name: Report preview URL on the still-current pull request');

        expect(archiveCheck).toBeGreaterThan(-1);
        expect(trustedConfig).toBeGreaterThan(archiveCheck);
        expect(install).toBeGreaterThan(trustedConfig);
        expect(exactHeadCheck).toBeGreaterThan(install);
        expect(handoff).toBeGreaterThan(exactHeadCheck);
        expect(authentication).toBeGreaterThan(handoff);
        expect(verifierHashCheck).toBeGreaterThan(authentication);
        expect(verifierExecution).toBeGreaterThan(verifierHashCheck);
        expect(preview.slice(deployStep, verifierHashCheck)).toContain('test ! -L');
        expect(preview.slice(verifierHashCheck, verifierExecution)).toContain('sha256sum --check --strict');
        expect(deploy).toBeGreaterThan(authentication);
        expect(cleanup).toBeGreaterThan(deploy);
        expect(comment).toBeGreaterThan(cleanup);
        const oidcJobs = workflowJobs(preview).filter((job) => job.permissions?.['id-token'] === 'write');
        expect(oidcJobs).toHaveLength(1);
        expect(JSON.stringify(oidcJobs[0])).not.toMatch(/npm (?:ci|install)|extract-preview-hosting-artifact|write-firebase-hosting-config/);
        expect(JSON.stringify(oidcJobs[0])).toMatch(/actions\/download-artifact@[0-9a-f]{40}/);
        expect(preview.slice(authentication, deployStep)).not.toContain('- name:');
        expect(preview.slice(deployStep, cleanup)).toContain('timeout-minutes: 4');
    });

    it('keeps production build and dependency work outside the minimal OIDC deploy job', () => {
        const firestoreDetection = production.indexOf('name: Detect Firestore configuration changes');
        const cliInstall = production.indexOf('name: Install isolated Firebase deploy CLI without OIDC');
        const functionsArchive = production.indexOf('name: Archive installed Functions runtime into trusted handoff');
        const iamVerifierCopy = production.indexOf('cp scripts/verify-native-web-auth-iam.mjs "$FIREBASE_PRODUCTION_BUNDLE/context/"');
        const handoff = production.indexOf('name: Upload trusted production deploy handoff');
        const extractorHashCheck = production.indexOf(`expected_extractor_sha256='${productionExtractorSha256}'`);
        const iamVerifierHashCheck = production.indexOf(`expected_native_web_auth_iam_verifier_sha256='${productionNativeWebAuthIamVerifierSha256}'`);
        const functionsExtract = production.indexOf('python3 "$bundle/context/extract-production-functions-handoff.py"');
        const ownerLifecycleAuth = production.indexOf('name: Authenticate legacy owner lifecycle deploy through exact-workflow OIDC');
        const ownerLifecycleDeploy = production.indexOf('name: Deploy legacy owner Auth lifecycle compatibility');
        const ownerLifecycleCleanup = production.indexOf('name: Remove legacy owner lifecycle deploy credential');
        const ownerMigrationAuth = production.indexOf('name: Authenticate legacy owner migration through exact-workflow OIDC');
        const ownerMigrationStep = production.indexOf('name: Canonicalize legacy team owners before authorization lockdown');
        const ownerMigration = production.indexOf('backfill-legacy-team-owner-ids.mjs" --apply');
        const ownerMigrationCleanup = production.indexOf('name: Remove legacy owner migration credential');
        const storageAuth = production.indexOf('name: Authenticate Storage deploy through exact-workflow OIDC');
        const storageDeploy = production.indexOf('name: Deploy Firebase Storage rules when available');
        const storageCleanup = production.indexOf('name: Remove Storage deploy credential');
        const productionAuth = production.indexOf('name: Authenticate production deploy through exact-workflow OIDC');
        const productionDeploy = production.indexOf('name: Deploy Firebase production');
        const iamVerifierExecution = production.indexOf('node "$FIREBASE_PRODUCTION_BUNDLE/context/verify-native-web-auth-iam.mjs"');

        expect(cliInstall).toBeGreaterThan(firestoreDetection);
        expect(functionsArchive).toBeGreaterThan(firestoreDetection);
        expect(iamVerifierCopy).toBeGreaterThan(functionsArchive);
        expect(handoff).toBeGreaterThan(cliInstall);
        expect(extractorHashCheck).toBeGreaterThan(handoff);
        expect(iamVerifierHashCheck).toBeGreaterThan(extractorHashCheck);
        expect(functionsExtract).toBeGreaterThan(extractorHashCheck);
        expect(production.slice(extractorHashCheck, functionsExtract)).toContain('sha256sum --check --strict');
        expect(production.slice(handoff, extractorHashCheck)).toContain('test ! -L');
        expect(ownerLifecycleAuth).toBeGreaterThan(functionsExtract);
        expect(ownerLifecycleDeploy).toBeGreaterThan(ownerLifecycleAuth);
        expect(ownerLifecycleCleanup).toBeGreaterThan(ownerLifecycleDeploy);
        expect(ownerMigrationAuth).toBeGreaterThan(ownerLifecycleCleanup);
        expect(production.slice(ownerLifecycleAuth, ownerLifecycleDeploy)).not.toContain('run:');
        expect(production.slice(ownerLifecycleDeploy, ownerLifecycleCleanup)).toContain('timeout-minutes: 4');
        expect(production.slice(ownerLifecycleDeploy, ownerLifecycleCleanup)).toContain('functions:syncLegacyTeamOwnershipOnAuthCreate');
        expect(ownerMigrationAuth).toBeGreaterThan(functionsExtract);
        expect(ownerMigrationStep).toBeGreaterThan(ownerMigrationAuth);
        expect(ownerMigration).toBeGreaterThan(ownerMigrationStep);
        expect(ownerMigrationCleanup).toBeGreaterThan(ownerMigration);
        expect(production.slice(ownerMigrationAuth, ownerMigrationStep)).toContain('token_format: access_token');
        expect(production.slice(ownerMigrationStep, ownerMigrationCleanup)).toContain(
            'GOOGLE_OAUTH_ACCESS_TOKEN: ${{ steps.google_auth_owner_migration.outputs.access_token }}'
        );
        expect(storageAuth).toBeGreaterThan(ownerMigrationCleanup);
        expect(production.slice(ownerMigrationAuth, ownerMigrationStep)).not.toContain('run:');
        expect(storageAuth).toBeGreaterThan(functionsExtract);
        expect(storageAuth).toBeGreaterThan(handoff);
        expect(storageDeploy).toBeGreaterThan(storageAuth);
        expect(storageCleanup).toBeGreaterThan(storageDeploy);
        expect(productionAuth).toBeGreaterThan(storageCleanup);
        expect(productionDeploy).toBeGreaterThan(productionAuth);
        expect(iamVerifierExecution).toBeGreaterThan(productionDeploy);
        expect(production.slice(productionDeploy, iamVerifierExecution)).not.toContain('node scripts/verify-native-web-auth-iam.mjs');
        expect(production.slice(storageAuth, storageDeploy)).not.toContain('run:');
        expect(production.slice(productionAuth, productionDeploy)).not.toContain('run:');
        expect(production.slice(storageDeploy, storageCleanup)).toContain('timeout-minutes: 4');
        expect(production.slice(productionDeploy)).toContain('timeout-minutes: 30');
        const oidcJobs = workflowJobs(production).filter((job) => job.permissions?.['id-token'] === 'write');
        expect(oidcJobs).toHaveLength(2);
        for (const oidcJob of oidcJobs) {
            expect(JSON.stringify(oidcJob)).not.toMatch(/npm (?:ci|install)|stage-pages-bundle|write-firebase-hosting-config/);
            expect(JSON.stringify(oidcJob)).toMatch(/actions\/download-artifact@[0-9a-f]{40}/);
        }
        expect(production).toMatch(/actions\/deploy-pages@[0-9a-f]{40}/);
        expect(production).toMatch(/name: Upload trusted production deploy handoff[\s\S]*retention-days: 30/);
        expect(production).toContain('functions-runtime.tar');
        expect(production).toContain('cp scripts/extract-production-functions-handoff.py "$FIREBASE_PRODUCTION_BUNDLE/context/"');
        expect(production).toContain('test ! -L "$bundle/context/verify-native-web-auth-iam.mjs"');
        expect(production).not.toContain('cp -R functions "$FIREBASE_PRODUCTION_BUNDLE/functions"');
    });

    it('keeps candidate validation outside every credential boundary', () => {
        const oidcJobs = workflowJobs(candidate).filter((job) => job.permissions?.['id-token'] === 'write');
        expect(oidcJobs).toHaveLength(0);
        expect(candidate).toContain('npm run app:build');
        expect(candidate).toContain('scripts/stage-pages-bundle.mjs');
        expect(candidate).toContain('scripts/write-firebase-hosting-config.mjs');
        expect(candidate).not.toContain('firebase-tools@');
        expect(candidate).not.toContain('actions/upload-artifact');
    });

    it('acknowledges every retry-enabled exported function before the unforced application deploy', () => {
        const targetMatch = production.match(/retry_enabled_function_targets="([^"]+)"/);
        const inventoryProducerMatch = production.match(/retry_enabled_inventory_producer_target="([^"]+)"/);
        const cleanupCompatibilityMatch = production.match(/retry_enabled_cleanup_compatibility_target="([^"]+)"/);
        expect(targetMatch).not.toBeNull();
        expect(inventoryProducerMatch).not.toBeNull();
        expect(cleanupCompatibilityMatch).not.toBeNull();

        const targets = new Set([
            ...targetMatch[1].split(','),
            inventoryProducerMatch[1],
            cleanupCompatibilityMatch[1]
        ]);
        const retryEnabledExports = new Set();
        for (const match of functionsSource.matchAll(
            /exports\.([A-Za-z0-9_]+)\s*=\s*functions\s*[\r\n]+\s*\.runWith\(\{[^}]*\bfailurePolicy:\s*true\b[^}]*\}\)/g
        )) {
            retryEnabledExports.add(`functions:${match[1]}`);
        }
        for (const match of functionsSource.matchAll(
            /exports\.([A-Za-z0-9_]+)\s*=\s*retryable[A-Za-z0-9_]*Functions\./g
        )) {
            retryEnabledExports.add(`functions:${match[1]}`);
        }
        for (const match of functionsSource.matchAll(
            /const\s+([A-Za-z0-9_]+)\s*=\s*retryableNotificationFunctions\.[\s\S]*?\nexports\.\1\s*=\s*\1;/g
        )) {
            retryEnabledExports.add(`functions:${match[1]}`);
        }

        const resourceTriggerSource = read('functions/resource-packets-triggers.cjs');
        for (const match of resourceTriggerSource.matchAll(/([A-Za-z0-9_]+): functions\.runWith\(\{ failurePolicy: true \}\)/g)) {
            const exported = functionsSource.match(new RegExp('exports\\.([A-Za-z0-9_]+) = resourcePacketTriggers\\.' + match[1] + ';'));
            expect(exported).not.toBeNull();
            retryEnabledExports.add(`functions:${exported[1]}`);
        }
        expect(retryEnabledExports.size).toBe(51);
        expect([...targets].sort()).toEqual([...retryEnabledExports].sort());
        expect(production.indexOf('"retry-enabled-functions"')).toBeLessThan(
            production.lastIndexOf('retry_firebase_deploy "hosting,functions" "application"')
        );
    });

    it('gates production progress on targeted Functions deployment evidence', () => {
        const targetedDeploy = production.indexOf(
            'retry_firebase_deploy \\\n            "$retry_enabled_function_targets"'
        );
        const verification = production.indexOf(
            'verify_targeted_function_deployment \\\n            "$firebase_deploy_log" \\\n            "$retry_enabled_function_targets" \\\n            "$firebase_deploy_status"'
        );
        const migration = production.indexOf(
            'if [[ "$TEAM_FEE_CHECKOUT_BACKFILL_NEEDED" == "true"',
            targetedDeploy
        );
        const applicationDeploy = production.lastIndexOf(
            'retry_firebase_deploy "hosting,functions" "application"'
        );
        const componentMarkers = production.indexOf(
            'name: Record Firebase component deployment markers'
        );

        expect(targetedDeploy).toBeGreaterThan(-1);
        expect(verification).toBeGreaterThan(targetedDeploy);
        expect(migration).toBeGreaterThan(verification);
        expect(applicationDeploy).toBeGreaterThan(verification);
        expect(componentMarkers).toBeGreaterThan(verification);
        expect(production).toContain(
            `expected_firebase_application_verifier_sha256='${productionFirebaseApplicationVerifierSha256}'`
        );
        expect(production).toContain(
            `expected_firebase_functions_deploy_log_verifier_sha256='${productionFirebaseFunctionsDeployLogVerifierSha256}'`
        );
        expect(production).toContain(
            'cp scripts/verify-firebase-application-deployment.mjs "$FIREBASE_PRODUCTION_BUNDLE/context/"'
        );
        expect(production).toContain(
            'cp scripts/verify-firebase-functions-deploy-log.mjs "$FIREBASE_PRODUCTION_BUNDLE/context/"'
        );
        expect(production.slice(targetedDeploy, verification)).not.toContain('|| true');
        expect(production.slice(verification, migration)).not.toContain('continue-on-error');
        expect(production).toContain('--exit-code \"$deploy_status\"');
    });

    it('gates production success on combined Functions and Hosting evidence', () => {
        const workflow = parseYaml(production);
        const deployJob = workflow.jobs.deploy;
        const releaseMarkerJob = workflow.jobs['release-marker'];
        const releaseMarkerStep = releaseMarkerJob.steps.find(
            (step) => step.name === 'Record complete release marker'
        );
        const postDeployWorkflow = parseYaml(postDeploy);
        const deployStep = deployJob.steps.find(
            (step) => step.name === 'Deploy Firebase production'
        );
        const applicationDeploy = production.lastIndexOf(
            'retry_firebase_deploy "hosting,functions" "application"'
        );
        const applicationVerification = production.indexOf(
            'verify_application_deployment',
            applicationDeploy
        );
        const firestoreFinalization = production.indexOf(
            'if [[ "$finalize_firestore_rules" == "true" ]]',
            applicationDeploy
        );
        const componentMarkers = production.indexOf(
            'name: Record Firebase component deployment markers'
        );

        expect(applicationDeploy).toBeGreaterThan(-1);
        expect(applicationVerification).toBeGreaterThan(applicationDeploy);
        expect(firestoreFinalization).toBeGreaterThan(applicationVerification);
        expect(componentMarkers).toBeGreaterThan(applicationVerification);
        expect(production).toContain('functions_deploy_log="$firebase_deploy_log"');
        expect(production).toContain('functions_deploy_status="$firebase_deploy_status"');
        expect(production).toContain('--application-deploy-log "$firebase_deploy_log"');
        expect(production).toContain('--application-exit-code "$firebase_deploy_status"');
        expect(production).toContain('--artifact-sha "$GITHUB_SHA"');
        expect(production).toContain('--project-id game-flow-c6311');
        expect(production).toContain('--site-id game-flow-c6311');
        expect(deployStep.id).toBe('firebase_application');
        expect(deployJob.outputs.application_verified).toBe(
            '${{ steps.firebase_application.outputs.application_verified }}'
        );
        expect(deployStep.run.indexOf('echo "application_verified=true" >> "$GITHUB_OUTPUT"'))
            .toBeGreaterThan(deployStep.run.indexOf('verify_application_deployment'));
        expect(workflow.jobs['deploy-pages'].if).toContain(
            "needs.deploy.outputs.application_verified == 'true'"
        );
        expect(releaseMarkerJob.if).toContain(
            "needs.deploy.outputs.application_verified == 'true'"
        );
        expect(releaseMarkerStep.run).toContain('--arg ref "$GITHUB_SHA"');
        expect(releaseMarkerStep.run.match(
            /payload:\{release_kind:"deploy", artifact_sha:\$ref\}/g
        )).toHaveLength(2);
        expect(postDeployWorkflow.jobs['release-proof'].if).toBe(
            "github.event.workflow_run.conclusion == 'success' && github.event.workflow_run.head_branch == 'master'"
        );
        expect(postDeployWorkflow.jobs['post-deploy-smoke'].needs).toBe('release-proof');
        expect(production.slice(applicationDeploy, applicationVerification))
            .not.toContain('|| true');
        expect(production.slice(applicationVerification, firestoreFinalization))
            .not.toContain('continue-on-error');
    });

    it('maps successful and unchanged Firebase CLI results for every intended Function', () => {
        const verified = verifyFunctionsDeployLog([
            '\u001b[32m✔\u001b[0m  functions[createTeam(us-central1)] Successful update operation.',
            '✔  functions[sendInvite(us-central1)] Skipped (No changes detected)'
        ].join('\n'));

        expect(verified).toEqual([
            {
                status: 'updated',
                targetType: 'firebase-function',
                projectId: 'game-flow-c6311',
                functionTarget: 'createTeam',
                artifactSha,
                deploymentId: 'firebase-cli-result:createTeam'
            },
            {
                status: 'unchanged',
                targetType: 'firebase-function',
                projectId: 'game-flow-c6311',
                functionTarget: 'sendInvite',
                artifactSha,
                deploymentId: 'firebase-cli-result:sendInvite'
            }
        ]);
    });

    it.each([
        {
            label: 'missing target evidence',
            deployLog: '✔  functions[createTeam(us-central1)] Successful update operation.',
            error: 'incomplete intended function targets: sendInvite'
        },
        {
            label: 'duplicate target evidence',
            deployLog: [
                '✔  functions[createTeam(us-central1)] Successful update operation.',
                '✔  functions[createTeam(us-central1)] Skipped (No changes detected)',
                '✔  functions[sendInvite(us-central1)] Successful create operation.'
            ].join('\n'),
            error: 'duplicate evidence for function target createTeam'
        },
        {
            label: 'malformed terminal evidence',
            deployLog: [
                '✔  functions[createTeam(us-central1)] Successful update operation',
                '✔  functions[sendInvite(us-central1)] Skipped (No changes detected)'
            ].join('\n'),
            error: 'incomplete intended function targets: createTeam'
        },
        {
            label: 'unintended target evidence',
            deployLog: [
                '✔  functions[createTeam(us-central1)] Successful update operation.',
                '✔  functions[sendInvite(us-central1)] Skipped (No changes detected)',
                '✔  functions[deleteLeague(us-central1)] Successful create operation.'
            ].join('\n'),
            error: 'deploy log references unexpected function target deleteLeague'
        }
    ])('fails closed for $label', ({ deployLog, error }) => {
        expect(() => verifyFunctionsDeployLog(deployLog)).toThrow(error);
    });

    it('keeps rule-changing releases rules-first and skips unchanged rule writes', () => {
        const changedStart = production.indexOf('if [[ "$FIRESTORE_CONFIG_CHANGED" == "true" ]]; then');
        const unchangedStart = production.indexOf('\n          else', changedStart);
        const end = production.indexOf('\n          fi', unchangedStart);
        const changed = production.slice(changedStart, unchangedStart);
        const unchanged = production.slice(unchangedStart, end);
        const retryEnabledDeploy = production.indexOf('"retry-enabled-functions"', end);
        const componentMarker = production.indexOf('record_component_deployment', end);
        const applicationDeploy = production.lastIndexOf('retry_firebase_deploy "hosting,functions" "application"');

        expect(changed).toContain('ensure_exact_firestore_ruleset');
        expect(changed).toContain('activate_firestore_ruleset_with_retry');
        expect(changed).toContain('"firestore-indexes"');
        expect(unchanged).not.toContain('"application"');
        expect(unchanged).not.toContain('"firestore"');
        expect(production).toContain('deployments: read');
        expect(production).toContain('deployments: write');
        expect(production).toContain('firestore_success_sha="$deployment_sha"');
        expect(production).toContain(
            'git merge-base --is-ancestor "$firestore_success_sha" "$last_success_sha"'
        );
        expect(production).toContain('firestore_success_sha="$last_success_sha"');
        expect(production).toContain(
            'The Firestore component and complete production baselines diverged; forcing authorization rules-first ordering.'
        );
        expect(componentMarker).toBeGreaterThan(end);
        expect(componentMarker).toBeLessThan(retryEnabledDeploy);
        expect(retryEnabledDeploy).toBeGreaterThan(end);
        expect(applicationDeploy).toBeGreaterThan(retryEnabledDeploy);
    });
});
