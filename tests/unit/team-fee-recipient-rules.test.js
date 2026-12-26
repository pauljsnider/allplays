import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import {
    assertFails,
    assertSucceeds,
    initializeTestEnvironment
} from '@firebase/rules-unit-testing';
import {
    arrayUnion,
    collection,
    collectionGroup,
    deleteDoc,
    deleteField,
    doc,
    getDoc,
    getDocs,
    query,
    runTransaction,
    serverTimestamp,
    setDoc,
    updateDoc,
    writeBatch,
    where
} from 'firebase/firestore';
import { extractMatchBlock } from '../../scripts/validate-firebase-rules-ci.mjs';

const rules = readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8');
const firestoreIndexes = JSON.parse(readFileSync(new URL('../../firestore.indexes.json', import.meta.url), 'utf8'));
const collectionGroupBlock = extractMatchBlock(rules, 'match /{path=**}/feeRecipients/{recipientId} {');
const feeBatchesBlock = extractMatchBlock(rules, 'match /feeBatches/{batchId} {');
const nestedRecipientBlock = extractMatchBlock(feeBatchesBlock, 'match /feeRecipients/{recipientId} {');

describe('team fee recipient Firestore rules', () => {
    it('defines the feeRecipients collection-group rule exactly once', () => {
        // Regression guard: this rule was previously duplicated into two back-to-back
        // match blocks with equivalent (but not identical) logic, which made the ruleset
        // harder to audit. See tests/unit/firestore-rules-architecture-fixes.test.js.
        const occurrences = rules.split('match /{path=**}/feeRecipients/{recipientId}').length - 1;
        expect(occurrences).toBe(1);
    });

    it('passes teamId to the parent recipient helper for collection-group reads', () => {
        expect(rules).toContain('function isTeamFeeRecipientForCurrentParent(data, teamId)');
        expect(rules).not.toContain('isTeamFeeRecipientForCurrentParent(resource.data) ||');
        expect(rules).toContain('isTeamFeeRecipientForCurrentParent(resource.data, resource.data.teamId)');
    });

    it('keeps the feeRecipients collection-group rule read-only', () => {
        expect(collectionGroupBlock).toContain('allow read: if');
        expect(collectionGroupBlock).not.toMatch(/allow\s+(create|update|delete|write)\b/);
        expect(collectionGroupBlock).not.toContain('request.resource');
    });

    it('declares the native indirect-parent collection-group indexes', () => {
        const feeRecipientIndexes = firestoreIndexes.indexes
            .filter((index) => index.collectionGroup === 'feeRecipients')
            .map((index) => index.fields.map((field) => `${field.fieldPath}:${field.order || field.arrayConfig}`).join(','));

        expect(feeRecipientIndexes).toContain('teamId:ASCENDING,playerKey:ASCENDING');
        expect(feeRecipientIndexes).toContain('teamId:ASCENDING,playerId:ASCENDING');
        expect(feeRecipientIndexes).toContain('teamId:ASCENDING,parentUserId:ASCENDING');
        expect(feeRecipientIndexes).toContain('teamId:ASCENDING,accountUserId:ASCENDING');
        expect(feeRecipientIndexes).toContain('teamId:ASCENDING,userId:ASCENDING');
    });

    it('requires nested recipient payload identity to match the team and batch path', () => {
        expect(nestedRecipientBlock).toContain('request.resource.data.teamId == teamId');
        expect(nestedRecipientBlock).toContain('request.resource.data.batchId == batchId');
        expect(nestedRecipientBlock).toContain('resource.data.teamId == teamId');
        expect(nestedRecipientBlock).toContain('resource.data.batchId == batchId');
        expect(nestedRecipientBlock).toContain('hasNoPrivateTeamFeeBillingFields(request.resource.data)');
        expect(nestedRecipientBlock).toContain('hasNoIntroducedPrivateTeamFeeBillingFields()');
        expect(nestedRecipientBlock).toContain('hasNoServerOwnedTeamFeeCheckoutFields(request.resource.data)');
        expect(nestedRecipientBlock).toContain('hasNoChangedServerOwnedTeamFeeCheckoutFields()');
        expect(nestedRecipientBlock).toContain('hasNoServerOwnedTeamFeeCheckoutFields(resource.data)');
    });

    it('uses the owner/admin-only fee financial state guard for recipient updates', () => {
        expect(rules).toContain('function canWriteTeamFeeFinancialState(teamId)');
        expect(rules).toContain('return isTeamOwnerOrAdmin(teamId);');
        expect(nestedRecipientBlock).toContain('allow update: if canWriteTeamFeeFinancialState(teamId)');
    });

    it('keeps fee recipient assignment fields immutable after creation', () => {
        expect(rules).toContain('function hasUnchangedTeamFeeRecipientAssignment()');
        expect(rules).toContain("'playerId'");
        expect(rules).toContain("'childId'");
        expect(rules).toContain("'playerKey'");
        expect(rules).toContain("'parentUserId'");
        expect(rules).toContain("'accountUserId'");
        expect(rules).toContain("'userId'");
        expect(rules).toContain('affectedKeys().hasAny(assignmentFields)');
        expect(nestedRecipientBlock).toContain('hasUnchangedTeamFeeRecipientAssignment()');
    });

    it('requires financial recipient updates to create a matching actor-attributed audit', () => {
        expect(rules).toContain('function hasRequiredTeamFeeMutationAudit(teamId, batchId, recipientId)');
        expect(rules).toContain('existsAfter(auditPath)');
        expect(rules).toContain('getAfter(auditPath).data.actorId == request.auth.uid');
        expect(rules).toContain("request.resource.data.get('latestAuditAt', null) == request.time");
        expect(rules).toContain('getAfter(auditPath).data.changedFields.toSet() == affectedKeys.intersection(financialFields.toSet())');
        expect(rules).not.toContain("request.resource.data.get('latestAuditActorId', '') == request.auth.uid");
        expect(nestedRecipientBlock).toContain('hasRequiredTeamFeeMutationAudit(teamId, batchId, recipientId)');
    });

    it('blocks private billing fields on parent-readable fee recipient documents while keeping adminBilling admin-only', () => {
        expect(rules).toContain('function hasNoPrivateTeamFeeBillingFields(data)');
        expect(rules).toContain('function hasNoIntroducedPrivateTeamFeeBillingFields()');
        expect(rules).toContain("'stripePaymentIntentId'");
        expect(rules).toContain("'recordedBy'");
        expect(rules).toContain("'latestAuditActorId'");
        expect(rules).toContain('hasNoPrivateTeamFeeBillingFields(request.resource.data)');
        expect(rules).toContain('hasNoIntroducedPrivateTeamFeeBillingFields()');
        expect(rules).toContain("'adminBilling'");
        expect(rules).toContain("'adminBillingEntries'");
        expect(rules).toContain("!request.resource.data.diff(resource.data).affectedKeys().hasAny(privateFields)");
        expect(rules).toContain('function isClientWritableTeamFeeAdminBilling(data, teamId, batchId, recipientId)');
        expect(rules).toContain('function hasOnlyClientWritableTeamFeeAdminBillingChanges(teamId, batchId, recipientId)');
        expect(rules).toContain('match /adminBilling/{billingId} {');
        expect(nestedRecipientBlock).toContain('allow read: if isTeamOwnerOrAdmin(teamId);');
        expect(nestedRecipientBlock).toContain('isClientWritableTeamFeeAdminBilling(request.resource.data, teamId, batchId, recipientId)');
        expect(nestedRecipientBlock).toContain('hasOnlyClientWritableTeamFeeAdminBillingChanges(teamId, batchId, recipientId)');
        expect(nestedRecipientBlock).toContain('isClientWritableTeamFeeAdminBilling(resource.data, teamId, batchId, recipientId)');
    });

    it('keeps exact checkout requests in an Admin-SDK-only attempt document', () => {
        expect(nestedRecipientBlock).toContain('match /checkoutAttempts/{attemptId} {');
        expect(nestedRecipientBlock).toContain('allow read, create, update, delete: if false;');
    });

    it('allows atomic append-only fee audit entries from the authenticated team admin', () => {
        expect(nestedRecipientBlock).toContain('match /audit/{auditId} {');
        expect(nestedRecipientBlock).toContain("data.get('latestAuditId', '') == auditId");
        expect(nestedRecipientBlock).toContain("data.get('latestAuditAt', null) == request.time");
        expect(nestedRecipientBlock).toContain('request.resource.data.actorId == request.auth.uid');
        expect(nestedRecipientBlock).toContain('request.resource.data.changedAt == request.time');
        expect(nestedRecipientBlock).toContain('teamFeeAuditMatchesParentMutation(teamId, batchId, recipientId, request.resource.data)');
        expect(nestedRecipientBlock).toContain('allow update, delete: if false;');
        expect(rules).toContain("'stripe_checkout_created'");
    });

    describe.skipIf(!process.env.FIRESTORE_EMULATOR_HOST)('fee recipient rules engine coverage', () => {
        let testEnv;
        let auditSequence = 0;

        beforeAll(async () => {
            testEnv = await initializeTestEnvironment({
                projectId: `allplays-fee-recipient-rules-${Date.now()}`,
                firestore: { rules }
            });
        }, 30000);

        beforeEach(async () => {
            await testEnv.clearFirestore();
            await testEnv.withSecurityRulesDisabled(async (context) => {
                const firestore = context.firestore();
                await setDoc(doc(firestore, 'teams/team-a'), {
                    ownerId: 'owner-a',
                    adminEmails: ['admin-a@example.com']
                });
                await setDoc(doc(firestore, 'teams/team-b'), {
                    ownerId: 'owner-b',
                    adminEmails: ['admin-b@example.com']
                });
                await setDoc(doc(firestore, 'users/parent-a'), {
                    email: 'parent-a@example.com',
                    isAdmin: false,
                    parentTeamIds: ['team-a'],
                    parentPlayerKeys: ['team-a::player-a']
                });
                await setDoc(doc(firestore, 'users/indirect-parent'), {
                    email: 'indirect-parent@example.com',
                    isAdmin: false,
                    parentPlayerKeys: ['team-a::player-a']
                });
                await setDoc(doc(firestore, 'users/parent-b'), {
                    email: 'parent-b@example.com',
                    isAdmin: false,
                    parentTeamIds: ['team-a'],
                    parentPlayerKeys: ['team-a::player-b']
                });
            });
        });

        afterAll(async () => {
            await testEnv?.cleanup();
        });

        function authedFirestore(uid, email) {
            return testEnv.authenticatedContext(uid, { email, email_verified: true }).firestore();
        }

        function recipientRef(firestore, teamId, batchId, recipientId) {
            return doc(firestore, `teams/${teamId}/feeBatches/${batchId}/feeRecipients/${recipientId}`);
        }

        function recipientPayload(teamId = 'team-a', batchId = 'batch-a') {
            return {
                teamId,
                batchId,
                parentUserId: 'parent-a',
                accountUserId: 'parent-a',
                userId: 'parent-a',
                playerId: 'player-a',
                childId: 'player-a',
                playerKey: 'team-a::player-a',
                status: 'unpaid',
                amountDueCents: 2500
            };
        }

        it('commits the actual cash transaction atomically and refuses a replay', async () => {
            const fixtureEmail = (id) => [id, 'example.com'].join('@');
            const owner = authedFirestore('owner-a', fixtureEmail('owner-a'));
            const ref = recipientRef(owner, 'team-a', 'batch-a', 'cash');
            const { amountDueCents, ...assignment } = recipientPayload();
            await setDoc(ref, {
                ...assignment, collectionMode: 'offline',
                adjustedAmountCents: amountDueCents / 5, paidAmountCents: 0
            });
            const source = readFileSync(new URL('../../js/db.js', import.meta.url), 'utf8');
            const writer = (firestore) => new Function(
                'db', 'doc', 'runTransaction', 'serverTimestamp', 'arrayUnion', 'deleteField',
                source.slice(source.indexOf('const PRIVATE_TEAM_FEE_RECIPIENT_FIELDS'),
                    source.indexOf('export async function createTeamFeeBatch'))
                    .replace('export async function updateTeamFeeRecipient', 'return async function updateTeamFeeRecipient')
            )(firestore, doc, runTransaction, serverTimestamp, arrayUnion, deleteField);
            const payment = {
                status: 'partial', amountPaidCents: 200, remainingBalanceCents: 300, paidAt: null,
                manualPayment: { amountPaidCents: 200, paidAt: '2026-12-25' },
                expectedDueCents: 500, expectedPaidCents: 0, expectedLatestAuditId: null,
                ledgerEntries: [{ type: 'offline_payment', amountCents: 200, paymentDate: '2026-12-25' }],
                adminBilling: { type: 'offline_payment', recordedBy: 'owner-a', note: 'Cash',
                    amountPaidCents: 200, paidAt: '2026-12-25' }
            };
            const pay = writer(owner);
            await expect(pay('team-a', 'batch-a', 'cash', { ...payment, expectedLatestAuditId: 'obsolete' })).rejects.toThrow('Balance changed.');
            await expect(pay('team-a', 'batch-a', 'cash', { ...payment, expectedDueCents: 501 })).rejects.toThrow('Balance changed.');
            await expect(pay('team-a', 'batch-a', 'cash', { ...payment, expectedPaidCents: -1 })).rejects.toThrow('Missing payment balance snapshot.');
            await testEnv.withSecurityRulesDisabled((context) => updateDoc(
                recipientRef(context.firestore(), 'team-a', 'batch-a', 'cash'), { checkoutStatus: 'open' }
            ));
            await expect(pay('team-a', 'batch-a', 'cash', payment)).rejects.toThrow('not eligible');
            expect((await getDocs(collection(ref, 'audit'))).size).toBe(0);
            expect((await getDoc(doc(ref, 'adminBilling/latest'))).exists()).toBe(false);
            await testEnv.withSecurityRulesDisabled(async (context) => {
                const firestore = context.firestore();
                await updateDoc(recipientRef(firestore, 'team-a', 'batch-a', 'cash'), { checkoutStatus: deleteField() });
                await setDoc(doc(firestore, 'users/global'), { isAdmin: true });
            });
            const attempts = await Promise.allSettled([
                pay('team-a', 'batch-a', 'cash', payment),
                writer(authedFirestore('owner-a', fixtureEmail('owner-a')))('team-a', 'batch-a', 'cash', payment)
            ]);
            expect(attempts.map((attempt) => attempt.status).sort()).toEqual(['fulfilled', 'rejected']);
            await expect(pay('team-a', 'batch-a', 'cash', payment)).rejects.toThrow('Balance changed.');
            const recipient = (await getDoc(ref)).data();
            expect(recipient).toMatchObject({ amountPaidCents: 200, remainingBalanceCents: 300, status: 'partial' });
            expect(recipient.paymentLedger).toHaveLength(1);
            const audits = await getDocs(collection(ref, 'audit'));
            expect(audits.size).toBe(1);
            expect(audits.docs[0].id).toBe(recipient.latestAuditId);
            expect(audits.docs[0].data()).toMatchObject({
                actorId: 'owner-a', changedFields: ['status', 'remainingBalanceCents', 'amountPaidCents'],
                changedAt: recipient.latestAuditAt
            });
            expect((await getDoc(doc(ref, 'adminBilling/latest'))).data()).toMatchObject(payment.adminBilling);
            expect(recipient).not.toHaveProperty('checkoutStatus');
            expect(Object.keys(recipient).filter((key) => key.startsWith('expected'))).toEqual([]);
            const parent = authedFirestore('parent-a', fixtureEmail('parent-a'));
            const parentRef = recipientRef(parent, 'team-a', 'batch-a', 'cash');
            expect((await assertSucceeds(getDoc(parentRef))).data().paymentLedger[0]).not.toHaveProperty('note');
            await assertFails(getDoc(doc(parentRef, 'adminBilling/latest')));
            await assertFails(getDoc(doc(parentRef, 'audit', recipient.latestAuditId)));
            await assertFails(writer(parent)('team-a', 'batch-a', 'cash', {
                ...payment, expectedPaidCents: 200, expectedLatestAuditId: recipient.latestAuditId,
                adminBilling: { ...payment.adminBilling, recordedBy: 'parent-a' }
            }));
            expect((await getDoc(ref)).data()).toEqual(recipient);

            const teamAdmin = authedFirestore('assistant-a', fixtureEmail('admin-a'));
            await writer(teamAdmin)('team-a', 'batch-a', 'cash', {
                ...payment, expectedPaidCents: 200, expectedLatestAuditId: recipient.latestAuditId,
                adminBilling: { ...payment.adminBilling, recordedBy: 'assistant-a' }
            });
            const afterSecond = (await getDoc(ref)).data();
            expect(afterSecond).toMatchObject({ amountPaidCents: 400, remainingBalanceCents: 100 });
            expect(afterSecond.paymentLedger).toHaveLength(2);
            expect((await getDoc(doc(ref, 'audit', afterSecond.latestAuditId))).data().actorId).toBe('assistant-a');

            const global = authedFirestore('global', fixtureEmail('global'));
            await writer(global)('team-a', 'batch-a', 'cash', {
                ...payment, expectedPaidCents: 400, expectedLatestAuditId: afterSecond.latestAuditId,
                manualPayment: { ...payment.manualPayment, amountPaidCents: 100 },
                ledgerEntries: [{ ...payment.ledgerEntries[0], amountCents: 100 }],
                adminBilling: { ...payment.adminBilling, amountPaidCents: 100, recordedBy: 'global' }
            });
            const paid = (await getDoc(ref)).data();
            expect(paid).toMatchObject({ status: 'paid', amountPaidCents: 500, remainingBalanceCents: 0 });
            expect((await getDoc(doc(ref, 'audit', paid.latestAuditId))).data().actorId).toBe('global');
        }, 20000);

        const serverOwnedCheckoutFields = {
            checkoutUrl: 'https://checkout.stripe.com/c/pay/cs_test_123',
            checkoutURL: 'https://checkout.stripe.com/c/pay/cs_test_123',
            paymentLink: 'https://checkout.stripe.com/c/pay/cs_test_123',
            paymentLinkUrl: 'https://checkout.stripe.com/c/pay/cs_test_123',
            paymentUrl: 'https://checkout.stripe.com/c/pay/cs_test_123',
            checkoutStatus: 'open',
            checkoutAttemptToken: 'tok_1234567890abcdef',
            checkoutAmountCents: 2500,
            checkoutCreatedAt: 'client-time',
            checkoutCreationReservationId: 'reservation_1234567890',
            checkoutCreationStartedAt: 'client-time',
            checkoutCreationPayerUid: 'parent-a',
            checkoutCreationAmountCents: 2500,
            checkoutCreationRequest: { version: 1, idempotencyKey: 'forged' },
            paymentProvider: 'stripe',
            stripePaymentStatus: 'unpaid',
            stripePaymentAmountCents: 2500,
            stripeCheckoutSessionId: 'cs_test_123',
            checkoutSessionId: 'cs_test_123',
            lastPaidStripeCheckoutSessionId: 'cs_test_paid'
        };

        async function writeAuditedUpdate(firestore, teamId, batchId, recipientId, actorId, update, auditOverrides = {}) {
            const batch = writeBatch(firestore);
            const auditId = `fee_mutation_${recipientId}_${actorId}_${++auditSequence}`;
            batch.update(recipientRef(firestore, teamId, batchId, recipientId), {
                ...update,
                latestAuditId: auditId,
                latestAuditAt: serverTimestamp()
            });
            batch.set(doc(firestore, `teams/${teamId}/feeBatches/${batchId}/feeRecipients/${recipientId}/audit/${auditId}`), {
                teamId,
                batchId,
                recipientId,
                actorId,
                changedFields: Object.keys(update),
                mutationType: 'fee_update',
                changedAt: serverTimestamp(),
                ...auditOverrides
            });
            return batch.commit();
        }

        async function seedRecipient(path, data) {
            await testEnv.withSecurityRulesDisabled(async (context) => {
                await setDoc(doc(context.firestore(), path), data);
            });
        }

        it('denies nested and subcollection provider references while preserving bounded offline reconciliation', async () => {
            const adminDb = authedFirestore('admin-a', 'admin-a@example.com');
            const recipientId = 'provider-boundary';
            const parentRef = recipientRef(adminDb, 'team-a', 'batch-a', recipientId);
            const billingRef = doc(adminDb, `teams/team-a/feeBatches/batch-a/feeRecipients/${recipientId}/adminBilling/latest`);

            await assertFails(setDoc(parentRef, {
                ...recipientPayload(),
                adminBilling: { stripePaymentIntentId: 'provider-reference' }
            }));
            await seedRecipient(parentRef.path, recipientPayload());
            await assertFails(updateDoc(parentRef, {
                adminBilling: { stripePaymentIntentId: 'provider-reference' }
            }));

            await assertSucceeds(setDoc(billingRef, {
                type: 'offline_payment',
                teamId: 'team-a',
                batchId: 'batch-a',
                recipientId,
                amountPaidCents: 2500,
                paidAt: '2026-08-21',
                note: 'Check received',
                recordedBy: 'admin-a',
                updatedAt: serverTimestamp()
            }));
            await assertSucceeds(updateDoc(billingRef, { note: 'Check reconciled' }));

            for (const field of [
                'stripePaymentIntentId',
                'stripeChargeId',
                'stripeCheckoutSessionId',
                'stripeCustomerId',
                'stripeEventId',
                'stripeRefundId'
            ]) {
                await assertFails(updateDoc(billingRef, { [field]: 'provider-reference' }));
            }
            await assertFails(updateDoc(billingRef, {
                note: { stripePaymentIntentId: 'nested-provider-reference' }
            }));

            await seedRecipient(billingRef.path, {
                type: 'stripe_checkout_paid',
                provider: 'stripe',
                teamId: 'team-a',
                batchId: 'batch-a',
                recipientId,
                stripePaymentIntentId: 'server-reference'
            });
            await assertFails(updateDoc(billingRef, { note: 'Client mutation denied' }));
            await assertFails(deleteDoc(billingRef));
        });

        it('denies cross-team create, update, and delete even when embedded teamId names the attacker team', async () => {
            const attackerDb = authedFirestore('admin-b', 'admin-b@example.com');
            const targetRef = recipientRef(attackerDb, 'team-a', 'batch-a', 'cross-team');
            const attackerPayload = recipientPayload('team-b', 'batch-a');

            await assertFails(setDoc(targetRef, attackerPayload));

            await seedRecipient(
                'teams/team-a/feeBatches/batch-a/feeRecipients/cross-team',
                attackerPayload
            );
            await assertFails(updateDoc(targetRef, { status: 'paid' }));
            await assertFails(deleteDoc(targetRef));
        });

        it('allows same-team writes only while embedded teamId and batchId match the nested path', async () => {
            const ownerDb = authedFirestore('owner-a', 'owner-a@example.com');
            const validRef = recipientRef(ownerDb, 'team-a', 'batch-a', 'valid');
            const invalidBatchRef = recipientRef(ownerDb, 'team-a', 'batch-a', 'invalid-batch');

            await assertFails(setDoc(invalidBatchRef, recipientPayload('team-a', 'batch-b')));
            await assertSucceeds(setDoc(validRef, recipientPayload()));
            await assertFails(updateDoc(validRef, { batchId: 'batch-b' }));
            await assertFails(updateDoc(validRef, { status: 'paid' }));
            await assertSucceeds(writeAuditedUpdate(ownerDb, 'team-a', 'batch-a', 'valid', 'owner-a', { status: 'paid' }));
            await assertSucceeds(deleteDoc(validRef));
        });

        it('keeps checkout lifecycle and Stripe session fields server-owned for every client actor', async () => {
            const actors = [
                ['owner-a', 'owner-a@example.com'],
                ['admin-a', 'admin-a@example.com'],
                ['parent-a', 'parent-a@example.com'],
                ['unrelated-a', 'unrelated-a@example.com']
            ];

            for (const [field, value] of Object.entries(serverOwnedCheckoutFields)) {
                for (const [uid, email] of actors) {
                    const actorDb = authedFirestore(uid, email);
                    const createId = `create-${field}-${uid}`;
                    await assertFails(setDoc(
                        recipientRef(actorDb, 'team-a', 'batch-a', createId),
                        { ...recipientPayload(), [field]: value }
                    ));

                    const updateId = `update-${field}-${uid}`;
                    await seedRecipient(
                        `teams/team-a/feeBatches/batch-a/feeRecipients/${updateId}`,
                        recipientPayload()
                    );
                    await assertFails(updateDoc(
                        recipientRef(actorDb, 'team-a', 'batch-a', updateId),
                        { [field]: value }
                    ));

                    const legacyId = `legacy-${field}-${uid}`;
                    await seedRecipient(
                        `teams/team-a/feeBatches/batch-a/feeRecipients/${legacyId}`,
                        { ...recipientPayload(), [field]: value }
                    );
                    await assertFails(updateDoc(
                        recipientRef(actorDb, 'team-a', 'batch-a', legacyId),
                        { [field]: null }
                    ));
                    await assertFails(updateDoc(
                        recipientRef(actorDb, 'team-a', 'batch-a', legacyId),
                        { [field]: deleteField() }
                    ));
                }
            }
        }, 30000);

        it('denies every client role access to exact team-fee checkout attempts', async () => {
            const attemptPath = 'teams/team-a/feeBatches/batch-a/feeRecipients/private-attempt/checkoutAttempts/current';
            await seedRecipient(
                'teams/team-a/feeBatches/batch-a/feeRecipients/private-attempt',
                recipientPayload()
            );
            await seedRecipient(attemptPath, {
                reservationId: 'reservation-private',
                payerUid: 'parent-a',
                amountCents: 2500,
                checkoutCreationRequest: {
                    idempotencyKey: 'private-key',
                    stripeParams: { customer_email: 'parent-a@example.com' }
                }
            });

            for (const [uid, email] of [
                ['owner-a', 'owner-a@example.com'],
                ['admin-a', 'admin-a@example.com'],
                ['parent-a', 'parent-a@example.com'],
                ['unrelated-a', 'unrelated-a@example.com']
            ]) {
                const attemptRef = doc(authedFirestore(uid, email), attemptPath);
                await assertFails(getDoc(attemptRef));
                await assertFails(setDoc(attemptRef, { reservationId: 'forged' }));
                await assertFails(updateDoc(attemptRef, { payerUid: uid }));
                await assertFails(deleteDoc(attemptRef));
            }
        });

        it('denies owner and admin deletion while an active checkout session is present', async () => {
            for (const [uid, email] of [
                ['owner-a', 'owner-a@example.com'],
                ['admin-a', 'admin-a@example.com']
            ]) {
                const recipientId = `active-checkout-${uid}`;
                await seedRecipient(
                    `teams/team-a/feeBatches/batch-a/feeRecipients/${recipientId}`,
                    {
                        ...recipientPayload(),
                        checkoutStatus: 'open',
                        checkoutUrl: 'https://checkout.stripe.com/c/pay/cs_test_active',
                        stripeCheckoutSessionId: 'cs_test_active'
                    }
                );

                await assertFails(deleteDoc(recipientRef(
                    authedFirestore(uid, email),
                    'team-a',
                    'batch-a',
                    recipientId
                )));
            }
        });

        it('preserves owner/admin fee creation and non-checkout mutations', async () => {
            for (const [uid, email] of [
                ['owner-a', 'owner-a@example.com'],
                ['admin-a', 'admin-a@example.com']
            ]) {
                const actorDb = authedFirestore(uid, email);
                const recipientId = `normal-${uid}`;
                await assertSucceeds(setDoc(
                    recipientRef(actorDb, 'team-a', 'batch-a', recipientId),
                    recipientPayload()
                ));
                await assertSucceeds(updateDoc(
                    recipientRef(actorDb, 'team-a', 'batch-a', recipientId),
                    { note: 'Allowed non-checkout update' }
                ));
                await assertSucceeds(writeAuditedUpdate(
                    actorDb,
                    'team-a',
                    'batch-a',
                    recipientId,
                    uid,
                    { amountDueCents: 2000, status: 'partial' }
                ));

                const legacyId = `legacy-compatible-${uid}`;
                await seedRecipient(
                    `teams/team-a/feeBatches/batch-a/feeRecipients/${legacyId}`,
                    { ...recipientPayload(), ...serverOwnedCheckoutFields }
                );
                await assertSucceeds(updateDoc(
                    recipientRef(actorDb, 'team-a', 'batch-a', legacyId),
                    { note: 'Protected legacy state remains unchanged' }
                ));
            }
        });

        it('denies owner and admin changes or removals of every recipient assignment field', async () => {
            const assignmentFields = {
                playerId: 'player-b',
                childId: 'player-b',
                playerKey: 'team-a::player-b',
                parentUserId: 'parent-b',
                accountUserId: 'parent-b',
                userId: 'parent-b'
            };

            for (const [uid, email] of [
                ['owner-a', 'owner-a@example.com'],
                ['admin-a', 'admin-a@example.com']
            ]) {
                const actorDb = authedFirestore(uid, email);
                for (const [field, retargetedValue] of Object.entries(assignmentFields)) {
                    const recipientId = `immutable-${uid}-${field}`;
                    await seedRecipient(
                        `teams/team-a/feeBatches/batch-a/feeRecipients/${recipientId}`,
                        recipientPayload()
                    );
                    const targetRef = recipientRef(actorDb, 'team-a', 'batch-a', recipientId);

                    await assertFails(updateDoc(targetRef, { [field]: retargetedValue }));
                    await assertFails(updateDoc(targetRef, { [field]: deleteField() }));
                }
            }

            const legacyRecipientId = 'immutable-new-assignment-field';
            const { accountUserId: omittedAccountUserId, ...legacyPayload } = recipientPayload();
            await seedRecipient(
                `teams/team-a/feeBatches/batch-a/feeRecipients/${legacyRecipientId}`,
                legacyPayload
            );
            await assertFails(updateDoc(
                recipientRef(
                    authedFirestore('owner-a', 'owner-a@example.com'),
                    'team-a',
                    'batch-a',
                    legacyRecipientId
                ),
                { accountUserId: omittedAccountUserId }
            ));
        });

        it('denies reassignment mixed with an otherwise valid audited balance update', async () => {
            for (const [uid, email] of [
                ['owner-a', 'owner-a@example.com'],
                ['admin-a', 'admin-a@example.com']
            ]) {
                const recipientId = `audited-reassignment-${uid}`;
                await seedRecipient(
                    `teams/team-a/feeBatches/batch-a/feeRecipients/${recipientId}`,
                    recipientPayload()
                );

                await assertFails(writeAuditedUpdate(
                    authedFirestore(uid, email),
                    'team-a',
                    'batch-a',
                    recipientId,
                    uid,
                    { parentUserId: 'parent-b', amountDueCents: 2000 },
                    { changedFields: ['amountDueCents'] }
                ));
            }
        });

        it('preserves the original parent boundary after a rejected reassignment', async () => {
            const recipientId = 'parent-boundary-after-denial';
            await seedRecipient(
                `teams/team-a/feeBatches/batch-a/feeRecipients/${recipientId}`,
                recipientPayload()
            );
            const ownerRef = recipientRef(
                authedFirestore('owner-a', 'owner-a@example.com'),
                'team-a',
                'batch-a',
                recipientId
            );

            await assertFails(updateDoc(ownerRef, {
                parentUserId: 'parent-b',
                playerId: 'player-b',
                childId: 'player-b',
                playerKey: 'team-a::player-b'
            }));
            await assertSucceeds(getDoc(recipientRef(
                authedFirestore('parent-a', 'parent-a@example.com'),
                'team-a',
                'batch-a',
                recipientId
            )));
            await assertFails(getDoc(recipientRef(
                authedFirestore('parent-b', 'parent-b@example.com'),
                'team-a',
                'batch-a',
                recipientId
            )));
        });

        it('denies parent fee amount/status tampering while allowing owner and admin updates', async () => {
            await seedRecipient(
                'teams/team-a/feeBatches/batch-a/feeRecipients/financial-state',
                recipientPayload()
            );

            const parentRef = recipientRef(
                authedFirestore('parent-a', 'parent-a@example.com'),
                'team-a',
                'batch-a',
                'financial-state'
            );
            await assertFails(updateDoc(parentRef, {
                amountDueCents: 1,
                status: 'paid'
            }));

            const ownerRef = recipientRef(
                authedFirestore('owner-a', 'owner-a@example.com'),
                'team-a',
                'batch-a',
                'financial-state'
            );
            await assertFails(updateDoc(ownerRef, {
                amountDueCents: 2000,
                status: 'partial'
            }));
            await assertSucceeds(writeAuditedUpdate(
                authedFirestore('owner-a', 'owner-a@example.com'),
                'team-a',
                'batch-a',
                'financial-state',
                'owner-a',
                { amountDueCents: 2000, status: 'partial' }
            ));

            const adminRef = recipientRef(
                authedFirestore('admin-a', 'admin-a@example.com'),
                'team-a',
                'batch-a',
                'financial-state'
            );
            await assertFails(updateDoc(adminRef, {
                amountDueCents: 0,
                status: 'paid'
            }));
            await assertSucceeds(writeAuditedUpdate(
                authedFirestore('admin-a', 'admin-a@example.com'),
                'team-a',
                'batch-a',
                'financial-state',
                'admin-a',
                { amountDueCents: 0, status: 'paid' }
            ));
        });

        it('denies financial updates with malformed or mismatched audit contents', async () => {
            await seedRecipient(
                'teams/team-a/feeBatches/batch-a/feeRecipients/invalid-audit',
                recipientPayload()
            );
            const ownerDb = authedFirestore('owner-a', 'owner-a@example.com');

            await assertFails(writeAuditedUpdate(
                ownerDb,
                'team-a',
                'batch-a',
                'invalid-audit',
                'owner-a',
                { status: 'paid', amountDueCents: 0 },
                { changedFields: ['status'] }
            ));
            await assertFails(writeAuditedUpdate(
                ownerDb,
                'team-a',
                'batch-a',
                'invalid-audit',
                'owner-a',
                { status: 'paid', amountDueCents: 0 },
                { mutationType: 'invented_mutation' }
            ));
        });

        it('denies phantom audits without a matching atomic financial mutation', async () => {
            const ownerDb = authedFirestore('owner-a', 'owner-a@example.com');
            await seedRecipient(
                'teams/team-a/feeBatches/batch-a/feeRecipients/existing-recipient',
                recipientPayload()
            );
            const auditPayload = {
                teamId: 'team-a',
                batchId: 'batch-a',
                recipientId: 'existing-recipient',
                actorId: 'owner-a',
                changedFields: ['status'],
                mutationType: 'fee_update',
                changedAt: serverTimestamp()
            };

            await assertFails(setDoc(
                doc(ownerDb, 'teams/team-a/feeBatches/batch-a/feeRecipients/existing-recipient/audit/phantom'),
                auditPayload
            ));
            await assertFails(setDoc(
                doc(ownerDb, 'teams/team-a/feeBatches/batch-a/feeRecipients/missing-recipient/audit/phantom'),
                { ...auditPayload, recipientId: 'missing-recipient' }
            ));

            const phantomBatch = writeBatch(ownerDb);
            phantomBatch.update(
                recipientRef(ownerDb, 'team-a', 'batch-a', 'existing-recipient'),
                { latestAuditId: 'phantom', latestAuditAt: serverTimestamp() }
            );
            phantomBatch.set(
                doc(ownerDb, 'teams/team-a/feeBatches/batch-a/feeRecipients/existing-recipient/audit/phantom'),
                auditPayload
            );
            await assertFails(phantomBatch.commit());
        });

        it('accepts an audit that omits a supplied financial field whose value did not change', async () => {
            await seedRecipient(
                'teams/team-a/feeBatches/batch-a/feeRecipients/second-partial-payment',
                {
                    ...recipientPayload(),
                    status: 'partial',
                    amountPaidCents: 500,
                    remainingBalanceCents: 2000
                }
            );

            await assertSucceeds(writeAuditedUpdate(
                authedFirestore('owner-a', 'owner-a@example.com'),
                'team-a',
                'batch-a',
                'second-partial-payment',
                'owner-a',
                { status: 'partial', amountPaidCents: 1000, remainingBalanceCents: 1500 },
                { changedFields: ['remainingBalanceCents', 'amountPaidCents'] }
            ));
        });

        it('preserves scoped collection-group reads for linked parents and team admins', async () => {
            await seedRecipient(
                'teams/team-a/feeBatches/batch-a/feeRecipients/assigned-parent',
                recipientPayload()
            );

            const parentDb = authedFirestore('parent-a', 'parent-a@example.com');
            await assertSucceeds(getDocs(query(
                collectionGroup(parentDb, 'feeRecipients'),
                where('teamId', '==', 'team-a'),
                where('parentUserId', '==', 'parent-a')
            )));

            const indirectParentDb = authedFirestore('indirect-parent', 'indirect-parent@example.com');
            await assertSucceeds(getDocs(query(
                collectionGroup(indirectParentDb, 'feeRecipients'),
                where('teamId', '==', 'team-a'),
                where('playerKey', '==', 'team-a::player-a')
            )));

            const adminDb = authedFirestore('admin-a', 'admin-a@example.com');
            await assertSucceeds(getDocs(query(
                collectionGroup(adminDb, 'feeRecipients'),
                where('teamId', '==', 'team-a')
            )));
        });
    });
});
