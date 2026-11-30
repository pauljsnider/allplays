import { describe, expect, it } from 'vitest';

import {
    FIREBASE_APPLICATION_DEPLOY_LABEL,
    FIREBASE_APPLICATION_DEPLOY_TARGETS,
    FIREBASE_APPLICATION_EVIDENCE_SCHEMA_VERSION,
    FIREBASE_APPLICATION_FUNCTIONS_TARGET_TYPE,
    FIREBASE_FUNCTION_TARGET_TYPE,
    FIREBASE_HOSTING_TARGET_TYPE,
    verifyFirebaseApplicationDeployment,
    verifyFirebaseApplicationDeploymentBundle
} from '../../scripts/verify-firebase-application-deployment.mjs';
import {
    verifyFirebaseApplicationDeployResult,
    verifyFirebaseFunctionsDeployResult
} from '../../scripts/verify-firebase-functions-deploy-log.mjs';

const artifactSha = 'a'.repeat(40);
const expectedDeployment = Object.freeze({
    projectId: 'game-flow-c6311',
    deployTargets: FIREBASE_APPLICATION_DEPLOY_TARGETS,
    deployLabel: FIREBASE_APPLICATION_DEPLOY_LABEL,
    artifactSha
});
const expectedFunctionDeployment = Object.freeze({
    projectId: 'game-flow-c6311',
    functionTarget: 'sendNotification',
    artifactSha,
    deploymentId: 'projects/game-flow-c6311/locations/us-central1/functions/sendNotification/versions/42'
});
const expectedHostingDeployment = Object.freeze({
    projectId: 'game-flow-c6311',
    siteId: 'game-flow-c6311',
    artifactSha
});

function validCurrentEvidence() {
    return {
        schemaVersion: FIREBASE_APPLICATION_EVIDENCE_SCHEMA_VERSION,
        targetType: FIREBASE_APPLICATION_FUNCTIONS_TARGET_TYPE,
        status: 'current',
        projectId: expectedDeployment.projectId,
        deployTargets: expectedDeployment.deployTargets,
        deployLabel: expectedDeployment.deployLabel,
        artifactSha: expectedDeployment.artifactSha
    };
}

function verify(evidence, expected) {
    return verifyFirebaseApplicationDeployment({
        evidence,
        expectedDeployment: arguments.length === 1 ? expectedDeployment : expected
    });
}

function validFunctionArtifactEvidence(expected = expectedFunctionDeployment) {
    return {
        schemaVersion: FIREBASE_APPLICATION_EVIDENCE_SCHEMA_VERSION,
        targetType: FIREBASE_FUNCTION_TARGET_TYPE,
        status: 'current',
        projectId: expected.projectId,
        functionTarget: expected.functionTarget,
        artifactSha: expected.artifactSha
    };
}

function validFunctionDeploymentEvidence(expected = expectedFunctionDeployment) {
    return {
        schemaVersion: FIREBASE_APPLICATION_EVIDENCE_SCHEMA_VERSION,
        targetType: FIREBASE_FUNCTION_TARGET_TYPE,
        status: 'current',
        projectId: expected.projectId,
        functionTarget: expected.functionTarget,
        deploymentId: expected.deploymentId
    };
}

function validFunctionUpdatedEvidence(expected = expectedFunctionDeployment) {
    return {
        schemaVersion: FIREBASE_APPLICATION_EVIDENCE_SCHEMA_VERSION,
        targetType: FIREBASE_FUNCTION_TARGET_TYPE,
        status: 'updated',
        projectId: expected.projectId,
        functionTarget: expected.functionTarget,
        artifactSha: expected.artifactSha,
        deploymentId: expected.deploymentId
    };
}

function validFunctionUnchangedEvidence(expected = expectedFunctionDeployment) {
    return {
        schemaVersion: FIREBASE_APPLICATION_EVIDENCE_SCHEMA_VERSION,
        targetType: FIREBASE_FUNCTION_TARGET_TYPE,
        status: 'unchanged',
        projectId: expected.projectId,
        functionTarget: expected.functionTarget,
        artifactSha: expected.artifactSha,
        deploymentId: expected.deploymentId
    };
}

function validHostingEvidence(expected = expectedHostingDeployment) {
    return {
        schemaVersion: FIREBASE_APPLICATION_EVIDENCE_SCHEMA_VERSION,
        targetType: FIREBASE_HOSTING_TARGET_TYPE,
        status: 'released',
        projectId: expected.projectId,
        siteId: expected.siteId,
        artifactSha: expected.artifactSha,
        releaseSummary: `✔  hosting[${expected.siteId}]: release complete`,
        deploymentSummary: '✔  Deploy complete!'
    };
}

function verifyHosting(evidence, expected = expectedHostingDeployment) {
    return verifyFirebaseApplicationDeployment({ evidence, expectedDeployment: expected });
}

function verifyApplicationBundle({
    functionEvidence = [validFunctionUpdatedEvidence()],
    expectedFunctionDeployments = [expectedFunctionDeployment],
    hostingEvidence = validHostingEvidence(),
    expectedHosting = expectedHostingDeployment
} = {}) {
    return verifyFirebaseApplicationDeploymentBundle({
        functionEvidence,
        expectedFunctionDeployments,
        hostingEvidence,
        expectedHostingDeployment: expectedHosting
    });
}

function verifyFunction(evidence, expected = expectedFunctionDeployment) {
    return verifyFirebaseApplicationDeployment({ evidence, expectedDeployment: expected });
}

function verifyFunctions(
    evidence,
    expectedDeployment,
    previousEvidence,
    previousExpectedDeployment
) {
    return verifyFirebaseApplicationDeployment({
        evidence,
        expectedDeployment,
        previousEvidence,
        previousExpectedDeployment
    });
}

function captureVerificationError(callback) {
    try {
        callback();
    } catch (error) {
        return error;
    }
    throw new Error('Expected Firebase application deployment verification to fail.');
}

describe('Firebase application deployment evidence', () => {
    it('accepts complete current evidence for the production application Functions target', () => {
        expect(verify(validCurrentEvidence())).toEqual({
            status: 'current',
            targetType: FIREBASE_APPLICATION_FUNCTIONS_TARGET_TYPE,
            projectId: 'game-flow-c6311',
            deployTargets: 'hosting,functions',
            deployLabel: 'application',
            artifactSha
        });
    });

    it.each([
        ['undefined', undefined],
        ['null', null],
        ['array', []],
        ['string', 'current']
    ])('rejects %s application evidence', (_label, evidence) => {
        expect(() => verify(evidence)).toThrow(/evidence must be a plain object/);
    });

    it.each([
        'schemaVersion',
        'targetType',
        'status',
        'projectId',
        'deployTargets',
        'deployLabel',
        'artifactSha'
    ])('rejects evidence missing %s', (field) => {
        const evidence = validCurrentEvidence();
        delete evidence[field];

        expect(() => verify(evidence)).toThrow(/fields must exactly match/);
    });

    it.each([
        ['schemaVersion', '1'],
        ['targetType', 1],
        ['status', true],
        ['projectId', ''],
        ['deployTargets', ['hosting', 'functions']],
        ['deployLabel', ''],
        ['artifactSha', 'not-a-sha']
    ])('rejects malformed %s evidence', (field, value) => {
        const evidence = { ...validCurrentEvidence(), [field]: value };

        expect(() => verify(evidence)).toThrow();
    });

    it.each([
        ['schema version', { schemaVersion: 2 }],
        ['Hosting target', { targetType: 'firebase-hosting' }],
        ['updated state', { status: 'updated' }],
        ['unchanged state', { status: 'unchanged' }],
        ['partial state', { status: 'partial' }]
    ])('rejects unsupported %s', (_label, mutation) => {
        expect(() => verify({ ...validCurrentEvidence(), ...mutation })).toThrow();
    });

    it.each([
        ['projectId', 'another-project'],
        ['deployTargets', 'functions'],
        ['deployLabel', 'targeted-function'],
        ['artifactSha', 'b'.repeat(40)]
    ])('rejects current evidence with inconsistent %s identity', (field, value) => {
        expect(() => verify({
            ...validCurrentEvidence(),
            [field]: value
        })).toThrow(/does not match the expected deployment/);
    });

    it.each([
        ['quota metadata', { quotaPressure: true }],
        ['retry metadata', { retryAttempt: 2 }],
        ['updated metadata', { updatedFunctions: ['sendNotification'] }],
        ['unchanged metadata', { unchangedFunctions: ['sendNotification'] }],
        ['Hosting metadata', { hostingRelease: 'sites/game-flow-c6311/releases/1' }]
    ])('rejects unsupported %s fields', (_label, extra) => {
        expect(() => verify({ ...validCurrentEvidence(), ...extra }))
            .toThrow(/fields must exactly match/);
    });

    it.each([
        ['missing expected deployment', undefined],
        ['malformed expected deployment', []],
        ['unsupported expected target', {
            ...expectedDeployment,
            deployTargets: 'functions'
        }],
        ['invalid expected artifact SHA', {
            ...expectedDeployment,
            artifactSha: 'a'.repeat(39)
        }]
    ])('rejects %s', (_label, expected) => {
        expect(() => verify(validCurrentEvidence(), expected)).toThrow();
    });
});

describe('Firebase Hosting deployment evidence', () => {
    it('accepts an authoritative completed Hosting release and final deployment summary', () => {
        expect(verifyHosting(validHostingEvidence())).toEqual({
            status: 'released',
            targetType: FIREBASE_HOSTING_TARGET_TYPE,
            projectId: expectedHostingDeployment.projectId,
            siteId: expectedHostingDeployment.siteId,
            artifactSha,
            releaseSummary: '✔  hosting[game-flow-c6311]: release complete',
            deploymentSummary: '✔  Deploy complete!'
        });
    });

    it.each([
        'releaseSummary',
        'deploymentSummary'
    ])('rejects Hosting evidence missing %s', (field) => {
        const evidence = validHostingEvidence();
        delete evidence[field];

        expect(() => verifyHosting(evidence)).toThrow(/fields must exactly match/);
    });

    it.each([
        '✔  hosting[game-flow-c6311]: file upload complete',
        '✔  hosting[game-flow-c6311]: version finalized',
        'i  hosting[game-flow-c6311]: releasing new version...'
    ])('rejects progress-only Hosting summary %s', (releaseSummary) => {
        expect(() => verifyHosting({
            ...validHostingEvidence(),
            releaseSummary
        })).toThrow(/authoritative completed release/);
    });

    it.each([
        'Deploy complete!',
        '✔ Deploy complete!',
        '✔ Deployment complete!',
        'success'
    ])('rejects non-authoritative final deployment summary %s', (deploymentSummary) => {
        expect(() => verifyHosting({
            ...validHostingEvidence(),
            deploymentSummary
        })).toThrow(/authoritative final deployment summary/);
    });

    it.each([
        ['projectId', 'another-project'],
        ['siteId', 'another-site'],
        ['artifactSha', 'b'.repeat(40)]
    ])('rejects Hosting evidence with mismatched %s', (field, value) => {
        expect(() => verifyHosting({
            ...validHostingEvidence(),
            [field]: value
        })).toThrow(/does not match the expected deployment/);
    });

    it.each([
        ['current status', { status: 'current' }],
        ['Function target type', { targetType: FIREBASE_FUNCTION_TARGET_TYPE }],
        ['extra progress metadata', { uploadComplete: true }]
    ])('rejects unsupported %s', (_label, mutation) => {
        expect(() => verifyHosting({
            ...validHostingEvidence(),
            ...mutation
        })).toThrow();
    });
});

describe('combined Firebase application deployment evidence', () => {
    it('accepts complete Functions and Hosting evidence for one exact artifact', () => {
        expect(verifyApplicationBundle()).toEqual({
            functions: [{
                status: 'updated',
                targetType: FIREBASE_FUNCTION_TARGET_TYPE,
                projectId: expectedFunctionDeployment.projectId,
                functionTarget: expectedFunctionDeployment.functionTarget,
                artifactSha,
                deploymentId: expectedFunctionDeployment.deploymentId
            }],
            hosting: {
                status: 'released',
                targetType: FIREBASE_HOSTING_TARGET_TYPE,
                projectId: expectedHostingDeployment.projectId,
                siteId: expectedHostingDeployment.siteId,
                artifactSha,
                releaseSummary: '✔  hosting[game-flow-c6311]: release complete',
                deploymentSummary: '✔  Deploy complete!'
            }
        });
    });

    it('rejects progress-only Hosting evidence even when Functions evidence is complete', () => {
        expect(() => verifyApplicationBundle({
            hostingEvidence: {
                ...validHostingEvidence(),
                releaseSummary: 'i  hosting[game-flow-c6311]: releasing new version...'
            }
        })).toThrow(/authoritative completed release/);
    });

    it.each([
        ['projectId', 'another-project'],
        ['artifactSha', 'b'.repeat(40)]
    ])('rejects combined evidence with a mismatched Hosting %s', (field, value) => {
        const expectedHosting = {
            ...expectedHostingDeployment,
            [field]: value
        };
        expect(() => verifyApplicationBundle({
            hostingEvidence: validHostingEvidence(expectedHosting),
            expectedHosting
        })).toThrow(/same projectId and artifactSha/);
    });

    it('fails the workflow-facing gate without authoritative Hosting completion', () => {
        expect(() => verifyFirebaseApplicationDeployResult({
            functionsExitCode: 0,
            functionsDeployLog: '✔  functions[sendNotification(us-central1)] Successful update operation.',
            applicationExitCode: 0,
            applicationDeployLog: [
                '✔  hosting[game-flow-c6311]: file upload complete',
                '✔  hosting[game-flow-c6311]: version finalized',
                'i  hosting[game-flow-c6311]: releasing new version...'
            ].join('\n'),
            targets: 'functions:sendNotification',
            artifactSha,
            projectId: 'game-flow-c6311',
            siteId: 'game-flow-c6311'
        })).toThrow(/authoritative completed release/);
    });

    it('opens the workflow-facing gate for complete Functions and Hosting evidence', () => {
        expect(verifyFirebaseApplicationDeployResult({
            functionsExitCode: 0,
            functionsDeployLog: '✔  functions[sendNotification(us-central1)] Successful update operation.',
            applicationExitCode: 0,
            applicationDeployLog: [
                '✔  hosting[game-flow-c6311]: file upload complete',
                '✔  hosting[game-flow-c6311]: version finalized',
                '✔  hosting[game-flow-c6311]: release complete',
                '✔  Deploy complete!'
            ].join('\n'),
            targets: 'functions:sendNotification',
            artifactSha,
            projectId: 'game-flow-c6311',
            siteId: 'game-flow-c6311'
        })).toMatchObject({
            functions: [{ artifactSha, functionTarget: 'sendNotification' }],
            hosting: { artifactSha, siteId: 'game-flow-c6311' }
        });
    });
});

describe('individual Firebase function explicitly updated evidence', () => {
    const supportedTargets = [
        expectedFunctionDeployment,
        {
            ...expectedFunctionDeployment,
            functionTarget: 'sendTeamEmail',
            deploymentId: 'projects/game-flow-c6311/locations/us-central1/functions/sendTeamEmail/versions/7'
        }
    ];

    it.each(supportedTargets)(
        'accepts explicit updated evidence for $functionTarget',
        (expected) => {
            expect(verifyFunction(validFunctionUpdatedEvidence(expected), expected)).toEqual({
                status: 'updated',
                targetType: FIREBASE_FUNCTION_TARGET_TYPE,
                projectId: expected.projectId,
                functionTarget: expected.functionTarget,
                artifactSha: expected.artifactSha,
                deploymentId: expected.deploymentId
            });
        }
    );

    it('rejects every missing updated-evidence field', () => {
        for (const field of Object.keys(validFunctionUpdatedEvidence())) {
            const evidence = validFunctionUpdatedEvidence();
            delete evidence[field];

            expect(() => verifyFunction(evidence), `missing ${field}`)
                .toThrow(/fields must exactly match/);
        }
    });

    it.each([
        ['schemaVersion', '1'],
        ['targetType', 1],
        ['status', true],
        ['projectId', ''],
        ['functionTarget', ''],
        ['artifactSha', 'not-a-sha'],
        ['deploymentId', '']
    ])('rejects malformed updated %s evidence', (field, value) => {
        expect(() => verifyFunction({
            ...validFunctionUpdatedEvidence(),
            [field]: value
        })).toThrow();
    });

    it.each([
        ['schema version', { schemaVersion: 2 }],
        ['Hosting target', { targetType: 'firebase-hosting' }],
        ['current state', { status: 'current' }],
        ['partial state', { status: 'partial' }],
        ['extra metadata', { retryAttempt: 2 }]
    ])('rejects unsupported updated-evidence %s', (_label, mutation) => {
        expect(() => verifyFunction({
            ...validFunctionUpdatedEvidence(),
            ...mutation
        })).toThrow();
    });

    it.each([
        ['projectId', 'another-project'],
        ['functionTarget', 'sendTeamEmail'],
        ['artifactSha', 'b'.repeat(40)],
        ['deploymentId', 'another-deployment']
    ])('rejects updated evidence with mismatched %s', (field, value) => {
        expect(() => verifyFunction({
            ...validFunctionUpdatedEvidence(),
            [field]: value
        })).toThrow(/does not match the expected deployment/);
    });
});

describe('individual Firebase function explicitly unchanged evidence', () => {
    it('accepts evidence binding the intended artifact to the current deployment', () => {
        expect(verifyFunction(validFunctionUnchangedEvidence())).toEqual({
            status: 'unchanged',
            targetType: FIREBASE_FUNCTION_TARGET_TYPE,
            projectId: expectedFunctionDeployment.projectId,
            functionTarget: expectedFunctionDeployment.functionTarget,
            artifactSha: expectedFunctionDeployment.artifactSha,
            deploymentId: expectedFunctionDeployment.deploymentId
        });
    });

    it.each([
        ['artifact identity only', validFunctionArtifactEvidence],
        ['deployment identity only', validFunctionDeploymentEvidence]
    ])('rejects unsupported unchanged evidence with %s', (_label, buildEvidence) => {
        expect(() => verifyFunction({ ...buildEvidence(), status: 'unchanged' }))
            .toThrow(/supported individual function evidence shape/);
    });

    it.each([
        ['artifactSha', 'b'.repeat(40)],
        ['deploymentId', 'another-deployment']
    ])('rejects unchanged evidence with mismatched %s', (field, value) => {
        expect(() => verifyFunction({
            ...validFunctionUnchangedEvidence(),
            [field]: value
        })).toThrow(/does not match the expected deployment/);
    });
});

describe('aggregate Firebase function deployment evidence', () => {
    const expectedDeployments = [
        expectedFunctionDeployment,
        {
            ...expectedFunctionDeployment,
            functionTarget: 'sendTeamEmail',
            deploymentId: 'projects/game-flow-c6311/locations/us-central1/functions/sendTeamEmail/versions/7'
        },
        {
            ...expectedFunctionDeployment,
            functionTarget: 'syncTeamNotificationTargets',
            deploymentId: 'projects/game-flow-c6311/locations/us-central1/functions/syncTeamNotificationTargets/versions/9'
        }
    ];

    function mixedAuthoritativeEvidence() {
        return [
            validFunctionUnchangedEvidence(expectedDeployments[2]),
            validFunctionUnchangedEvidence(expectedDeployments[0]),
            validFunctionUpdatedEvidence(expectedDeployments[1])
        ];
    }

    it('accepts mixed authoritative evidence for every intended target', () => {
        expect(verifyFunctions(
            mixedAuthoritativeEvidence(),
            expectedDeployments
        )).toEqual([
            {
                status: 'unchanged',
                targetType: FIREBASE_FUNCTION_TARGET_TYPE,
                projectId: expectedDeployments[0].projectId,
                functionTarget: expectedDeployments[0].functionTarget,
                artifactSha,
                deploymentId: expectedDeployments[0].deploymentId
            },
            {
                status: 'updated',
                targetType: FIREBASE_FUNCTION_TARGET_TYPE,
                projectId: expectedDeployments[1].projectId,
                functionTarget: expectedDeployments[1].functionTarget,
                artifactSha,
                deploymentId: expectedDeployments[1].deploymentId
            },
            {
                status: 'unchanged',
                targetType: FIREBASE_FUNCTION_TARGET_TYPE,
                projectId: expectedDeployments[2].projectId,
                functionTarget: expectedDeployments[2].functionTarget,
                artifactSha,
                deploymentId: expectedDeployments[2].deploymentId
            }
        ]);
    });

    it('rejects an exit-zero partial Functions deployment as production success', () => {
        const error = captureVerificationError(
            () => verifyFirebaseFunctionsDeployResult({
                exitCode: 0,
                deployLog: [
                    '✔  functions[sendNotification(us-central1)] Successful update operation.',
                    '✔  functions[syncTeamNotificationTargets(us-central1)] Skipped (No changes detected)'
                ].join('\n'),
                targets: expectedDeployments
                    .map(({ functionTarget }) => `functions:${functionTarget}`)
                    .join(','),
                artifactSha,
                projectId: expectedFunctionDeployment.projectId
            })
        );

        expect(error).toMatchObject({
            code: 'firebase-functions-incomplete-targets',
            metadata: {
                incompleteTargets: ['sendTeamEmail']
            }
        });
    });

    it('identifies every intended target when no deployment evidence is present', () => {
        const error = captureVerificationError(
            () => verifyFunctions([], expectedDeployments)
        );

        expect(error).toMatchObject({
            code: 'firebase-functions-incomplete-targets',
            metadata: {
                incompleteTargets: [
                    'sendNotification',
                    'sendTeamEmail',
                    'syncTeamNotificationTargets'
                ]
            }
        });
    });

    it('preserves complete target evidence when retrying the same exact artifact', () => {
        const previousEvidence = mixedAuthoritativeEvidence();
        const previousResult = verifyFunctions(previousEvidence, expectedDeployments);
        const retryEvidence = expectedDeployments.map(validFunctionUnchangedEvidence);

        expect(verifyFunctions(
            retryEvidence,
            expectedDeployments,
            previousEvidence,
            expectedDeployments
        )).toEqual(previousResult);
        expect(verifyFunctions(
            retryEvidence,
            expectedDeployments,
            previousEvidence,
            expectedDeployments
        )).toEqual(previousResult);
    });

    it('rejects terminal retry evidence from a different artifact', () => {
        const previousEvidence = mixedAuthoritativeEvidence();
        const retryEvidence = expectedDeployments.map(validFunctionUnchangedEvidence);
        retryEvidence[1] = {
            ...retryEvidence[1],
            artifactSha: 'b'.repeat(40)
        };

        expect(() => verifyFunctions(
            retryEvidence,
            expectedDeployments,
            previousEvidence,
            expectedDeployments
        )).toThrow(/artifactSha does not match the expected deployment/);
    });

    it('rejects a retry using a different artifact than the original attempt', () => {
        const previousEvidence = [
            validFunctionUpdatedEvidence(expectedDeployments[0])
        ];
        const retryExpectedDeployments = expectedDeployments.map((expected) => ({
            ...expected,
            artifactSha: 'b'.repeat(40)
        }));

        expect(() => verifyFunctions(
            retryExpectedDeployments.map(validFunctionUnchangedEvidence),
            retryExpectedDeployments,
            previousEvidence,
            expectedDeployments
        )).toThrow(/retry artifactSha does not match the original deployment attempt/);
    });

    it.each([
        ['removes', expectedDeployments.slice(0, -1)],
        ['adds', [
            ...expectedDeployments,
            {
                ...expectedFunctionDeployment,
                functionTarget: 'newFunctionTarget',
                deploymentId: 'firebase-cli-result:newFunctionTarget'
            }
        ]]
    ])('rejects a retry that %s an intended function target', (_label, retryTargets) => {
        const previousEvidence = [
            validFunctionUpdatedEvidence(expectedDeployments[0])
        ];

        expect(() => verifyFunctions(
            retryTargets.map(validFunctionUnchangedEvidence),
            retryTargets,
            previousEvidence,
            expectedDeployments
        )).toThrow(/retry intended function targets do not match the original deployment attempt/);
    });

    it('requires original expected deployment identity whenever previous evidence is reused', () => {
        const previousEvidence = [
            validFunctionUpdatedEvidence(expectedDeployments[0])
        ];

        expect(() => verifyFunctions(
            expectedDeployments.map(validFunctionUnchangedEvidence),
            expectedDeployments,
            previousEvidence
        )).toThrow(/previous expected deployment is required with previous evidence/);
        expect(() => verifyFunctions(
            expectedDeployments.map(validFunctionUnchangedEvidence),
            expectedDeployments,
            undefined,
            expectedDeployments
        )).toThrow(/previous evidence is required with previous expected deployment/);
    });

    it('keeps a partial quota retry incomplete without new authoritative evidence', () => {
        const partialEvidence = [
            validFunctionUpdatedEvidence(expectedDeployments[0]),
            validFunctionUnchangedEvidence(expectedDeployments[2])
        ];
        const firstError = captureVerificationError(
            () => verifyFunctions(partialEvidence, expectedDeployments)
        );
        const retryError = captureVerificationError(
            () => verifyFunctions(
                [],
                expectedDeployments,
                partialEvidence,
                expectedDeployments
            )
        );

        expect(retryError).toMatchObject({
            code: firstError.code,
            metadata: firstError.metadata
        });
        expect(retryError.metadata).toEqual({
            incompleteTargets: ['sendTeamEmail']
        });
    });

    it('fills a partial retry gap only with new authoritative target evidence', () => {
        const previousEvidence = [
            validFunctionUpdatedEvidence(expectedDeployments[0]),
            validFunctionUnchangedEvidence(expectedDeployments[2])
        ];
        const identityOnlyRetry = [
            validFunctionArtifactEvidence(expectedDeployments[1])
        ];

        const incompleteError = captureVerificationError(
            () => verifyFunctions(
                identityOnlyRetry,
                expectedDeployments,
                previousEvidence,
                expectedDeployments
            )
        );
        expect(incompleteError.metadata).toEqual({
            incompleteTargets: ['sendTeamEmail']
        });

        expect(verifyFunctions(
            [validFunctionUpdatedEvidence(expectedDeployments[1])],
            expectedDeployments,
            previousEvidence,
            expectedDeployments
        )).toEqual([
            verifyFunction(
                validFunctionUpdatedEvidence(expectedDeployments[0]),
                expectedDeployments[0]
            ),
            verifyFunction(
                validFunctionUpdatedEvidence(expectedDeployments[1]),
                expectedDeployments[1]
            ),
            verifyFunction(
                validFunctionUnchangedEvidence(expectedDeployments[2]),
                expectedDeployments[2]
            )
        ]);
    });

    it('rejects identity-only evidence as an incomplete deployment target', () => {
        const evidence = mixedAuthoritativeEvidence();
        evidence[1] = validFunctionArtifactEvidence(expectedDeployments[0]);

        const error = captureVerificationError(
            () => verifyFunctions(evidence, expectedDeployments)
        );

        expect(error).toMatchObject({
            code: 'firebase-functions-incomplete-targets',
            metadata: {
                incompleteTargets: ['sendNotification']
            }
        });
    });

    it('rejects a quota-pressure partial deployment and records only safe metadata', () => {
        const evidence = [
            validFunctionUpdatedEvidence(expectedDeployments[0]),
            validFunctionUnchangedEvidence(expectedDeployments[2])
        ];

        const error = captureVerificationError(
            () => verifyFunctions(evidence, expectedDeployments)
        );

        expect(error).toMatchObject({
            code: 'firebase-functions-incomplete-targets',
            metadata: {
                incompleteTargets: ['sendTeamEmail']
            }
        });
        expect(Object.keys(error.metadata)).toEqual(['incompleteTargets']);

        const serializedMetadata = JSON.stringify(error.metadata);
        expect(serializedMetadata).not.toContain(expectedDeployments[0].projectId);
        expect(serializedMetadata).not.toContain(artifactSha);
        expect(serializedMetadata).not.toContain(expectedDeployments[1].deploymentId);
        expect(serializedMetadata).not.toMatch(/projectId|artifactSha|deploymentId|credential/i);
    });

    it('rejects duplicate evidence for one intended target', () => {
        const evidence = mixedAuthoritativeEvidence();
        evidence[2] = validFunctionDeploymentEvidence(expectedDeployments[0]);

        expect(() => verifyFunctions(evidence, expectedDeployments))
            .toThrow(/duplicate evidence for function target sendNotification/);
    });

    it('rejects evidence for an unexpected function target', () => {
        const unexpected = {
            ...expectedFunctionDeployment,
            functionTarget: 'unexpectedFunction',
            deploymentId: 'projects/game-flow-c6311/locations/us-central1/functions/unexpectedFunction/versions/1'
        };

        expect(() => verifyFunctions(
            [...mixedAuthoritativeEvidence(), validFunctionArtifactEvidence(unexpected)],
            expectedDeployments
        )).toThrow(/unexpected function target unexpectedFunction/);
    });
});

describe('individual Firebase function current evidence', () => {
    it('accepts evidence identifying the expected current artifact commit', () => {
        expect(verifyFunction(validFunctionArtifactEvidence())).toEqual({
            status: 'current',
            targetType: FIREBASE_FUNCTION_TARGET_TYPE,
            projectId: expectedFunctionDeployment.projectId,
            functionTarget: expectedFunctionDeployment.functionTarget,
            artifactSha
        });
    });

    it('accepts evidence identifying the expected current deployment identity', () => {
        expect(verifyFunction(validFunctionDeploymentEvidence())).toEqual({
            status: 'current',
            targetType: FIREBASE_FUNCTION_TARGET_TYPE,
            projectId: expectedFunctionDeployment.projectId,
            functionTarget: expectedFunctionDeployment.functionTarget,
            deploymentId: expectedFunctionDeployment.deploymentId
        });
    });

    it.each([
        ['undefined', undefined],
        ['null', null],
        ['array', []],
        ['string', 'current']
    ])('rejects %s individual function evidence', (_label, evidence) => {
        expect(() => verifyFunction(evidence)).toThrow(/evidence must be a plain object/);
    });

    it.each([
        ['artifact shape', validFunctionArtifactEvidence],
        ['deployment identity shape', validFunctionDeploymentEvidence]
    ])('rejects every missing field in the %s', (_label, buildEvidence) => {
        for (const field of Object.keys(buildEvidence())) {
            const evidence = buildEvidence();
            delete evidence[field];

            expect(() => verifyFunction(evidence), `missing ${field}`)
                .toThrow(/fields must exactly match/);
        }
    });

    it.each([
        ['schemaVersion', '1', validFunctionArtifactEvidence],
        ['targetType', 1, validFunctionArtifactEvidence],
        ['status', true, validFunctionArtifactEvidence],
        ['projectId', '', validFunctionArtifactEvidence],
        ['functionTarget', '', validFunctionArtifactEvidence],
        ['artifactSha', 'not-a-sha', validFunctionArtifactEvidence],
        ['deploymentId', '', validFunctionDeploymentEvidence]
    ])('rejects malformed %s evidence', (field, value, buildEvidence) => {
        expect(() => verifyFunction({ ...buildEvidence(), [field]: value })).toThrow();
    });

    it.each([
        ['schema version', validFunctionArtifactEvidence, { schemaVersion: 2 }],
        ['Hosting target', validFunctionArtifactEvidence, { targetType: 'firebase-hosting' }],
        ['updated state', validFunctionArtifactEvidence, { status: 'updated' }],
        ['unchanged state', validFunctionArtifactEvidence, { status: 'unchanged' }],
        ['partial state', validFunctionArtifactEvidence, { status: 'partial' }],
        ['extra metadata', validFunctionArtifactEvidence, { quotaPressure: true }],
        ['mixed identities', validFunctionArtifactEvidence, {
            deploymentId: expectedFunctionDeployment.deploymentId
        }]
    ])('rejects unsupported %s', (_label, buildEvidence, mutation) => {
        expect(() => verifyFunction({ ...buildEvidence(), ...mutation })).toThrow();
    });

    it.each([
        ['projectId', 'another-project', validFunctionArtifactEvidence],
        ['functionTarget', 'sendTeamEmail', validFunctionArtifactEvidence],
        ['artifactSha', 'b'.repeat(40), validFunctionArtifactEvidence],
        ['deploymentId', 'another-deployment', validFunctionDeploymentEvidence]
    ])('rejects current evidence with mismatched %s', (field, value, buildEvidence) => {
        expect(() => verifyFunction({ ...buildEvidence(), [field]: value }))
            .toThrow(/does not match the expected deployment/);
    });
});
