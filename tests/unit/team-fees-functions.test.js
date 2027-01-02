import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const {
    LEGACY_READABLE_TEAM_FEE_CHECKOUT_FIELDS,
    sanitizeParentTeamFeeRecipient,
    hasLegacyReadableTeamFeeCheckoutState,
    buildLegacyReadableTeamFeeCheckoutAttempt,
    normalizeTeamFeeCheckoutInput,
    normalizeTeamFeeRefundInput,
    getTeamFeeBalanceCents,
    getTeamFeeRefundedCents,
    getTeamFeeRefundableCents,
    isOnlineTeamFeeCollection,
    isTeamFeeCheckoutEligible,
    isEligibleTeamFeePayer,
    buildTeamFeeCheckoutUrls,
    buildTeamFeeCheckoutMetadata,
    canReuseTeamFeeCheckoutSession,
    isCanonicalStripeCheckoutUrl,
    getTeamFeeCheckoutReuseFailure,
    getNewTeamFeeCheckoutSessionFailure,
    getTeamFeeCheckoutGuardFailure,
    shouldApplyTeamFeeCheckoutSession,
    shouldMarkTeamFeePaidFromEvent,
    shouldRecordTeamFeeCheckoutNotPaidFromEvent,
    getTeamFeeStripePaidAmountCents,
    buildTeamFeeAdminBillingMetadata,
    getTeamFeeStripePaymentRefs,
    getChangedTeamFeeFinancialFields,
    buildTeamFeePaidUpdate,
    buildTeamFeeStripeRefundUpdate
} = require('../../functions/team-fees-core.cjs');

describe('team fee checkout function helpers', () => {
    it('recursively removes private provider state from parent fee responses', () => {
        expect(sanitizeParentTeamFeeRecipient({
            amountDueCents: 2500,
            checkoutUrl: 'https://checkout.stripe.com/private',
            receiptMetadata: { amountPaidCents: 500, paymentIntentId: 'pi_private' },
            ledgerEntries: [{ amountCents: 500, providerSessionId: 'cs_private' }]
        })).toEqual({
            amountDueCents: 2500,
            receiptMetadata: { amountPaidCents: 500 },
            ledgerEntries: [{ amountCents: 500 }]
        });
    });

    it('moves legacy readable checkout state while preserving an existing private attempt', () => {
        const recipient = {
            checkoutUrl: 'https://checkout.stripe.com/c/pay/legacy',
            paymentLink: 'https://checkout.stripe.com/c/pay/legacy',
            checkoutStatus: 'open',
            stripeCheckoutSessionId: 'cs_legacy',
            checkoutAttemptToken: 'tok_legacy_123456',
            checkoutAmountCents: 7500,
            checkoutCreationPayerUid: 'legacy-payer',
            checkoutCreationRequest: { idempotencyKey: 'legacy-key' }
        };

        expect(hasLegacyReadableTeamFeeCheckoutState(recipient)).toBe(true);
        expect(LEGACY_READABLE_TEAM_FEE_CHECKOUT_FIELDS).toContain('checkoutUrl');
        expect(buildLegacyReadableTeamFeeCheckoutAttempt({
            recipient,
            existingAttempt: {
                checkoutUrl: 'https://checkout.stripe.com/c/pay/private',
                stripeCheckoutSessionId: 'cs_private',
                payerUid: 'private-payer'
            },
            now: 'server-now'
        })).toMatchObject({
            version: 1,
            checkoutUrl: 'https://checkout.stripe.com/c/pay/private',
            stripeCheckoutSessionId: 'cs_private',
            checkoutAttemptToken: 'tok_legacy_123456',
            checkoutAmountCents: 7500,
            payerUid: 'private-payer',
            checkoutCreationRequest: { idempotencyKey: 'legacy-key' },
            createdAt: 'server-now',
            updatedAt: 'server-now'
        });
    });

    it('normalizes bounded team fee checkout input', () => {
        expect(normalizeTeamFeeCheckoutInput({
            teamId: ' team_123 ',
            batchId: ' batch_456 ',
            feeRecipientId: ' player_789 '
        })).toEqual({
            teamId: 'team_123',
            batchId: 'batch_456',
            recipientId: 'player_789'
        });
    });

    it('computes current balance and only allows checkout for online collection recipients', () => {
        expect(getTeamFeeBalanceCents({ amountCents: 12500, paidAmountCents: 2500 })).toBe(10000);
        expect(getTeamFeeBalanceCents({ balanceDueCents: 5000, paidAmountCents: 2500 })).toBe(5000);
        expect(isOnlineTeamFeeCollection({ collectionMode: 'online_stripe' })).toBe(true);
        expect(isOnlineTeamFeeCollection({ collectionMode: 'stripe_checkout' })).toBe(true);
        expect(isOnlineTeamFeeCollection({ collectionMode: 'offline_manual' })).toBe(false);
        expect(isTeamFeeCheckoutEligible({ collectionMode: 'online_stripe', status: 'unpaid', amountCents: 12500 })).toBe(true);
        expect(isTeamFeeCheckoutEligible({ collectionMode: 'offline_manual', status: 'unpaid', amountCents: 12500 })).toBe(false);
        expect(isTeamFeeCheckoutEligible({ status: 'unpaid', amountCents: 12500 })).toBe(false);
        expect(isTeamFeeCheckoutEligible({ collectionMode: 'online_stripe', status: 'paid', amountCents: 12500 })).toBe(false);
        expect(isTeamFeeCheckoutEligible({ collectionMode: 'online_stripe', status: 'canceled', amountCents: 12500 })).toBe(false);
        expect(isTeamFeeCheckoutEligible({ collectionMode: 'online_stripe', status: 'unpaid', amountCents: 0 })).toBe(false);
    });

    it('allows owners, admins, linked parents, and direct recipients to pay', () => {
        const team = {
            id: 'team_123',
            ownerId: 'owner_1',
            adminEmails: ['Coach@Example.com']
        };
        const recipient = {
            teamId: 'team_123',
            playerId: 'player_1',
            playerKey: 'team_123::player_1',
            parentUserId: 'parent_1'
        };

        expect(isEligibleTeamFeePayer({ team, recipient, uid: 'owner_1' })).toBe(true);
        expect(isEligibleTeamFeePayer({ team, recipient, uid: 'admin_1', email: 'coach@example.com' })).toBe(true);
        expect(isEligibleTeamFeePayer({ team, recipient, uid: 'parent_1' })).toBe(true);
        expect(isEligibleTeamFeePayer({ team, recipient, uid: 'parent_2', user: { parentPlayerKeys: ['team_123::player_1'] } })).toBe(true);
        expect(isEligibleTeamFeePayer({ team, recipient, uid: 'fan_1', email: 'fan@example.com' })).toBe(false);
        expect(isEligibleTeamFeePayer({ team, recipient, uid: 'other_parent', user: { parentTeamIds: ['team_123'] } })).toBe(false);
        expect(isEligibleTeamFeePayer({
            team,
            recipient,
            uid: 'former_admin',
            email: '',
            user: { email: 'coach@example.com', profileEmail: 'coach@example.com' }
        })).toBe(false);
    });

    it('builds parent-dashboard return URLs and safe Stripe metadata', () => {
        const input = { teamId: 'team_123', batchId: 'batch_456', recipientId: 'player_789' };

        expect(buildTeamFeeCheckoutUrls('https://allplays.example/', input)).toEqual({
            successUrl: 'https://allplays.example/app/#/parent-tools/fees?feePayment=1&teamId=team_123&batchId=batch_456&recipientId=player_789&checkout=success',
            cancelUrl: 'https://allplays.example/app/#/parent-tools/fees?feePayment=1&teamId=team_123&batchId=batch_456&recipientId=player_789&checkout=cancelled'
        });
        expect(buildTeamFeeCheckoutMetadata({ ...input, payerUid: 'user_123' })).toEqual({
            product: 'team_fee',
            teamId: 'team_123',
            batchId: 'batch_456',
            recipientId: 'player_789',
            payerUid: 'user_123'
        });
        expect(buildTeamFeeCheckoutMetadata({
            ...input,
            payerUid: 'user_123',
            checkoutAttemptToken: 'tok_1234567890abcdef',
            checkoutAmountCents: 7500
        })).toEqual({
            product: 'team_fee',
            teamId: 'team_123',
            batchId: 'batch_456',
            recipientId: 'player_789',
            payerUid: 'user_123',
            checkoutAttemptToken: 'tok_1234567890abcdef',
            checkoutAmountCents: '7500'
        });
    });

    it('reuses only currently open checkout sessions for the same amount', () => {
        const recipient = {
            checkoutUrl: 'https://checkout.stripe.com/c/pay/cs_test_123',
            stripeCheckoutSessionId: 'cs_123',
            checkoutAttemptToken: 'tok_1234567890abcdef',
            checkoutStatus: 'open',
            checkoutAmountCents: 7500
        };

        expect(canReuseTeamFeeCheckoutSession(recipient, 7500)).toBe(true);
        expect(canReuseTeamFeeCheckoutSession({ ...recipient, checkoutStatus: 'payment_failed' }, 7500)).toBe(false);
        expect(canReuseTeamFeeCheckoutSession({ ...recipient, checkoutStatus: 'expired' }, 7500)).toBe(false);
        expect(canReuseTeamFeeCheckoutSession({ ...recipient, checkoutAmountCents: 8000 }, 7500)).toBe(false);
        expect(canReuseTeamFeeCheckoutSession({ ...recipient, checkoutAttemptToken: '' }, 7500)).toBe(false);
    });

    it('accepts only canonical credential-free Stripe Checkout destinations', () => {
        expect(isCanonicalStripeCheckoutUrl('https://checkout.stripe.com/c/pay/cs_test_123')).toBe(true);
        expect(isCanonicalStripeCheckoutUrl('https://checkout.stripe.com/c/pay/cs_test_123?prefilled_email=parent%40example.com#checkout')).toBe(true);

        for (const destination of [
            '',
            'not-a-url',
            '//checkout.stripe.com/c/pay/cs_test_123',
            'http://checkout.stripe.com/c/pay/cs_test_123',
            'https://user:pass@checkout.stripe.com/c/pay/cs_test_123',
            'https://checkout.stripe.com:8443/c/pay/cs_test_123',
            'https://stripe.com/c/pay/cs_test_123',
            'https://checkout.stripe.com.evil.example/c/pay/cs_test_123',
            'https://evil.example/checkout.stripe.com/c/pay/cs_test_123'
        ]) {
            expect(isCanonicalStripeCheckoutUrl(destination), destination).toBe(false);
        }
    });

    it('reuses only live Stripe sessions bound to the recipient and current balance', () => {
        const input = { teamId: 'team_123', batchId: 'batch_456', recipientId: 'player_789' };
        const checkoutUrl = 'https://checkout.stripe.com/c/pay/cs_test_current';
        const recipient = {
            ...input,
            checkoutUrl,
            stripeCheckoutSessionId: 'cs_test_current',
            checkoutAttemptToken: 'tok_current_123456',
            checkoutStatus: 'open',
            checkoutAmountCents: 7500,
            payerUid: 'payer-1',
            amountDueCents: 7500,
            paidAmountCents: 0
        };
        const session = {
            id: 'cs_test_current',
            url: checkoutUrl,
            mode: 'payment',
            status: 'open',
            payment_status: 'unpaid',
            amount_total: 7500,
            metadata: {
                product: 'team_fee',
                ...input,
                payerUid: 'payer-1',
                checkoutAttemptToken: 'tok_current_123456',
                checkoutAmountCents: '7500'
            }
        };

        expect(getTeamFeeCheckoutReuseFailure({ recipient, session, input, amountCents: 7500, payerUid: 'payer-1' })).toBe('');
        expect(getTeamFeeCheckoutReuseFailure({ recipient, session, input, amountCents: 7500, payerUid: 'payer-2' })).toBe('checkout_payer_mismatch');
        expect(getTeamFeeCheckoutReuseFailure({ recipient: { ...recipient, checkoutUrl: 'http://checkout.stripe.com/c/pay/cs_test_current' }, session, input, amountCents: 7500 })).toBe('checkout_url_invalid');
        expect(getTeamFeeCheckoutReuseFailure({ recipient, session: { ...session, url: 'https://checkout.stripe.com/c/pay/cs_test_other' }, input, amountCents: 7500 })).toBe('checkout_url_mismatch');
        expect(getTeamFeeCheckoutReuseFailure({ recipient, session: { ...session, id: 'cs_test_other' }, input, amountCents: 7500 })).toBe('checkout_session_mismatch');
        expect(getTeamFeeCheckoutReuseFailure({ recipient, session: { ...session, status: 'expired' }, input, amountCents: 7500 })).toBe('checkout_session_not_open');
        expect(getTeamFeeCheckoutReuseFailure({ recipient, session: { ...session, payment_status: 'paid' }, input, amountCents: 7500 })).toBe('checkout_session_not_unpaid');
        expect(getTeamFeeCheckoutReuseFailure({ recipient, session: { ...session, mode: 'subscription' }, input, amountCents: 7500 })).toBe('checkout_session_mode_mismatch');
        expect(getTeamFeeCheckoutReuseFailure({ recipient, session: { ...session, amount_total: 7000 }, input, amountCents: 7500 })).toBe('checkout_amount_mismatch');
        expect(getTeamFeeCheckoutReuseFailure({ recipient, session: { ...session, metadata: { ...session.metadata, product: 'registration' } }, input, amountCents: 7500 })).toBe('checkout_product_mismatch');
        expect(getTeamFeeCheckoutReuseFailure({ recipient, session: { ...session, metadata: { ...session.metadata, teamId: 'team_other' } }, input, amountCents: 7500 })).toBe('checkout_team_mismatch');
        expect(getTeamFeeCheckoutReuseFailure({ recipient, session: { ...session, metadata: { ...session.metadata, checkoutAttemptToken: 'tok_other_12345678' } }, input, amountCents: 7500 })).toBe('checkout_attempt_mismatch');
        expect(getTeamFeeCheckoutReuseFailure({ recipient: { ...recipient, checkoutAttemptToken: 'bad token' }, session, input, amountCents: 7500 })).toBe('checkout_attempt_invalid');
    });

    it('validates newly created Stripe sessions before persistence or return', () => {
        const input = { teamId: 'team_123', batchId: 'batch_456', recipientId: 'player_789' };
        const checkoutAttemptToken = 'tok_new_1234567890';
        const session = {
            id: 'cs_test_new',
            url: 'https://checkout.stripe.com/c/pay/cs_test_new',
            mode: 'payment',
            status: 'open',
            payment_status: 'unpaid',
            amount_total: 7500,
            metadata: {
                product: 'team_fee',
                ...input,
                payerUid: 'payer-1',
                checkoutAttemptToken,
                checkoutAmountCents: '7500'
            }
        };
        const validate = (candidate) => getNewTeamFeeCheckoutSessionFailure({
            session: candidate,
            input,
            checkoutAttemptToken,
            amountCents: 7500,
            payerUid: 'payer-1'
        });

        expect(validate(session)).toBe('');
        expect(validate({ ...session, id: '' })).toBe('checkout_session_missing');
        expect(validate({ ...session, url: 'https://example.com/pay' })).toBe('checkout_url_invalid');
        expect(validate({ ...session, status: 'complete' })).toBe('checkout_session_not_open');
        expect(validate({ ...session, amount_total: 1 })).toBe('checkout_amount_mismatch');
        expect(validate({ ...session, metadata: { ...session.metadata, recipientId: 'other' } })).toBe('checkout_recipient_mismatch');
        expect(validate({ ...session, metadata: { ...session.metadata, payerUid: 'payer-2' } })).toBe('checkout_payer_mismatch');
    });

    it('rejects stale team fee checkout sessions when session, token, or balance drifted', () => {
        const recipient = {
            stripeCheckoutSessionId: 'cs_current',
            checkoutAttemptToken: 'tok_current_123456',
            checkoutAmountCents: 7500,
            amountDueCents: 7500,
            paidAmountCents: 0
        };
        const session = {
            id: 'cs_current',
            amount_total: 7500,
            metadata: {
                checkoutAttemptToken: 'tok_current_123456'
            }
        };
        const legacyRecipient = {
            stripeCheckoutSessionId: 'cs_legacy',
            checkoutAmountCents: 7500,
            amountDueCents: 7500,
            paidAmountCents: 0
        };
        const legacySession = {
            id: 'cs_legacy',
            metadata: {}
        };

        expect(shouldApplyTeamFeeCheckoutSession({ recipient, session })).toBe(true);
        expect(getTeamFeeCheckoutGuardFailure({ recipient, session })).toBe('');
        expect(getTeamFeeCheckoutGuardFailure({ recipient, session: { ...session, id: 'cs_old' } })).toBe('checkout_session_mismatch');
        expect(getTeamFeeCheckoutGuardFailure({ recipient, session: { ...session, metadata: { checkoutAttemptToken: 'tok_old_1234567890' } } })).toBe('checkout_attempt_mismatch');
        expect(getTeamFeeCheckoutGuardFailure({ recipient, session: { ...session, amount_total: 7000 } })).toBe('checkout_amount_mismatch');
        expect(getTeamFeeCheckoutGuardFailure({ recipient: { ...recipient, amountDueCents: 9000 }, session })).toBe('balance_mismatch');
        expect(shouldApplyTeamFeeCheckoutSession({ recipient: legacyRecipient, session: legacySession })).toBe(true);
        expect(getTeamFeeCheckoutGuardFailure({ recipient: legacyRecipient, session: legacySession })).toBe('');
        expect(getTeamFeeCheckoutGuardFailure({ recipient: legacyRecipient, session: { ...legacySession, metadata: { checkoutAttemptToken: 'tok_new_1234567890' } } })).toBe('checkout_attempt_mismatch');
    });

    it('marks paid immediate and async team fee checkout sessions as paid', () => {
        const paidSession = {
            payment_status: 'paid',
            metadata: {
                product: 'team_fee',
                teamId: 'team_123',
                batchId: 'batch_456',
                recipientId: 'player_789'
            }
        };

        expect(shouldMarkTeamFeePaidFromEvent({ type: 'checkout.session.completed', data: { object: paidSession } })).toBe(true);
        expect(shouldMarkTeamFeePaidFromEvent({
            type: 'checkout.session.async_payment_succeeded',
            data: { object: { ...paidSession, payment_status: 'unpaid' } }
        })).toBe(true);
        expect(shouldMarkTeamFeePaidFromEvent({
            type: 'checkout.session.completed',
            data: { object: { ...paidSession, payment_status: 'unpaid' } }
        })).toBe(false);
        expect(shouldMarkTeamFeePaidFromEvent({ type: 'checkout.session.expired', data: { object: paidSession } })).toBe(false);
        expect(shouldRecordTeamFeeCheckoutNotPaidFromEvent({ type: 'checkout.session.expired', data: { object: paidSession } })).toBe(true);
        expect(shouldRecordTeamFeeCheckoutNotPaidFromEvent({ type: 'checkout.session.async_payment_failed', data: { object: paidSession } })).toBe(true);
    });

    it('uses immutable Stripe or matching checkout amounts for fee payment accounting', () => {
        expect(getTeamFeeStripePaidAmountCents({
            session: { id: 'cs_123', amount_total: 10000 }
        })).toBe(10000);
        expect(getTeamFeeStripePaidAmountCents({
            recipient: { stripeCheckoutSessionId: 'cs_123', checkoutAmountCents: 9000 },
            session: { id: 'cs_123' }
        })).toBe(9000);
        expect(getTeamFeeStripePaidAmountCents({
            recipient: { stripeCheckoutSessionId: 'cs_other', checkoutAmountCents: 9000 },
            session: { id: 'cs_123' }
        })).toBe(0);
    });

    it('builds paid recipient updates with Stripe identifiers split into admin billing metadata', () => {
        const update = buildTeamFeePaidUpdate({
            recipient: { amountCents: 12500, paidAmountCents: 2500 },
            eventId: 'evt_123',
            receivedAt: 'now',
            session: {
                id: 'cs_123',
                payment_intent: 'pi_123',
                customer: 'cus_123',
                amount_total: 10000,
                currency: 'usd',
                customer_details: { email: 'parent@example.com' }
            }
        });

        expect(update).toMatchObject({
            status: 'paid',
            paidAmountCents: 12500,
            amountPaidCents: 12500,
            balanceDueCents: 0,
            checkoutStatus: 'paid',
            checkoutAttemptToken: null,
            paymentProvider: 'stripe',
            stripeCheckoutSessionId: null,
            stripePaymentAmountCents: 10000,
            hasAdminBilling: true,
        });
        expect(update.receiptMetadata).toEqual({
            provider: 'stripe',
            amountPaidCents: 10000,
            totalPaidCents: 12500,
            balanceDueCents: 0,
            currency: 'usd'
        });
        expect(update.adminBilling).toEqual({
            type: 'stripe_checkout_paid',
            provider: 'stripe',
            stripeCheckoutSessionId: 'cs_123',
            stripePaymentIntentId: 'pi_123',
            stripeCustomerId: 'cus_123',
            receiptEmail: 'parent@example.com',
            stripeEventId: 'evt_123',
            amountPaidCents: 10000,
            totalPaidCents: 12500,
            balanceDueCents: 0,
            currency: 'usd',
            paidAt: 'now',
            updatedAt: 'now'
        });
        expect(update).not.toHaveProperty('stripePaymentIntentId');
        expect(update).not.toHaveProperty('stripeCustomerId');
        expect(update).not.toHaveProperty('stripeEventId');
        expect(update).not.toHaveProperty('paymentMethod');
        expect(update.receiptMetadata).not.toHaveProperty('card');
        expect(update.receiptMetadata).not.toHaveProperty('receiptEmail');
    });

    it('normalizes refund input and computes refundable cents', () => {
        expect(normalizeTeamFeeRefundInput({
            teamId: ' team_123 ',
            batchId: ' batch_456 ',
            recipientId: ' recipient_789 ',
            amount: '12.34',
            reason: ' duplicate ',
            refundRequestId: ' refund-123 '
        })).toEqual({
            teamId: 'team_123',
            batchId: 'batch_456',
            recipientId: 'recipient_789',
            amountCents: 1234,
            reason: 'duplicate',
            refundRequestId: 'refund-123'
        });

        const recipient = {
            paidAmountCents: 6500,
            paymentLedger: [
                { type: 'stripe_refund', refundAmountCents: 2500, status: 'succeeded' },
                { type: 'stripe_refund', amountCents: 1000, status: 'pending' },
                { type: 'stripe_refund', refundAmountCents: 500, status: 'failed' }
            ]
        };
        expect(getTeamFeeRefundedCents(recipient)).toBe(3500);
        expect(getTeamFeeRefundableCents(recipient)).toBe(6500);
        expect(getTeamFeeRefundableCents({
            paidAmountCents: 8000,
            refundedAmountCents: 2000
        })).toBe(8000);
    });

    it('resolves only explicit server-fetched Stripe payment refs', () => {
        expect(getTeamFeeStripePaymentRefs({
            adminBilling: {
                stripePaymentIntentId: 'pi_private',
                stripeChargeId: 'ch_private'
            }
        })).toEqual({
            paymentIntentId: '',
            chargeId: ''
        });
        expect(getTeamFeeStripePaymentRefs({}, [{
            stripePaymentIntentId: 'pi_from_entry'
        }])).toEqual({
            paymentIntentId: 'pi_from_entry',
            chargeId: ''
        });
    });

    it('builds Stripe refund ledger updates without over-crediting balances', () => {
        const update = buildTeamFeeStripeRefundUpdate({
            recipient: {
                amountCents: 12500,
                paidAmountCents: 12500,
                refundedAmountCents: 2500
            },
            paymentBilling: {
                stripePaymentIntentId: 'pi_123',
                stripeChargeId: 'ch_123'
            },
            refund: {
                id: 're_123',
                status: 'succeeded'
            },
            amountCents: 5000,
            actorId: 'admin_1',
            reason: 'Family requested refund',
            refundedAt: 'server-now',
            ledgerRefundedAt: 'ledger-now'
        });

        expect(update).toMatchObject({
            status: 'partial',
            paidAmountCents: 7500,
            amountPaidCents: 7500,
            balanceDueCents: 5000,
            refundedAmountCents: 7500,
            amountRefundedCents: 7500,
            checkoutStatus: 'stale',
            checkoutAttemptToken: null,
            stripeCheckoutSessionId: null,
            paymentProvider: 'stripe',
            hasAdminBilling: true,
            stripeLastRefundStatus: 'succeeded'
        });
        expect(update.ledgerEntries).toEqual([{
            type: 'stripe_refund',
            amountCents: 5000,
            refundAmountCents: 5000,
            status: 'succeeded',
            refundedAt: 'ledger-now'
        }]);
        expect(update.adminBilling).toEqual({
            type: 'stripe_refund',
            provider: 'stripe',
            stripeRefundId: 're_123',
            stripePaymentIntentId: 'pi_123',
            stripeChargeId: 'ch_123',
            refundAmountCents: 5000,
            status: 'succeeded',
            reason: 'Family requested refund',
            refundedBy: 'admin_1',
            refundedAt: 'ledger-now',
            updatedAt: 'server-now'
        });
        expect(update).not.toHaveProperty('stripeLastRefundId');
        expect(update.ledgerEntries[0]).not.toHaveProperty('stripeRefundId');
        expect(update.ledgerEntries[0]).not.toHaveProperty('stripePaymentIntentId');
        expect(update.ledgerEntries[0]).not.toHaveProperty('stripeChargeId');
        expect(update.ledgerEntries[0]).not.toHaveProperty('reason');
        expect(update.ledgerEntries[0]).not.toHaveProperty('refundedBy');
    });

    it('builds typed admin billing metadata for private fee reconciliation fields', () => {
        expect(buildTeamFeeAdminBillingMetadata({
            type: 'stripe_refund',
            data: {
                stripeRefundId: 're_123',
                reason: 'Duplicate charge'
            }
        })).toEqual({
            type: 'stripe_refund',
            provider: 'stripe',
            stripeRefundId: 're_123',
            reason: 'Duplicate charge'
        });
    });

    it('guards Stripe refund callable idempotency and recording consistency', () => {
        const source = readFileSync(new URL('../../functions/index.js', import.meta.url), 'utf8');

        expect(source).toContain("recipientRef.collection('refundIntents').doc(refundRequestId)");
        expect(source).toContain('idempotencyKey: buildTeamFeeRefundIdempotencyKey(input, refundRequestId)');
        expect(source).toContain('fetchTeamFeePaymentAdminBilling(recipientRef)');
        expect(source).toContain('getTeamFeeStripePaymentRefs(paymentAdminBilling)');
        expect(source).toContain('retrieveTeamFeeRefundAuthority(stripe');
        expect(source).toContain('getTeamFeeRefundAuthorityFailure({');
        expect(source).toContain("buildTeamFeeAdminBillingRef(recipientRef, 'latest')");
        expect(source).toContain('const actualRefundAmount = Math.round(Number(refund.amount || 0));');
        expect(source).toContain("stripeRefundStatus !== 'succeeded'");
        expect(source).toContain('const ledgerRefundedAt = admin.firestore.Timestamp.now();');
        expect(source).toContain('hasStripeRefundLedgerEntry(latestRecipient, refund.id)');
        const refundFunction = source.slice(
            source.indexOf('exports.refundStripeTeamFeePayment'),
            source.indexOf('exports.createStripeRegistrationCheckout')
        );
        expect(refundFunction).toContain("const email = String(context.auth.token?.email || '').trim().toLowerCase();");
        expect(refundFunction).not.toContain('context.auth.token?.email || user.email');
        expect(refundFunction).not.toContain('assertPaymentsEnabled();');
    });

    it('writes fee mutation audits in the Stripe payment and refund transactions', () => {
        const source = readFileSync(new URL('../../functions/index.js', import.meta.url), 'utf8');
        const refundTransaction = source.slice(
            source.indexOf('exports.refundStripeTeamFeePayment'),
            source.indexOf('exports.createStripeRegistrationCheckout')
        );
        const teamFeeWebhook = source.slice(
            source.indexOf('if (shouldMarkTeamFeePaidFromEvent(event) || shouldRecordTeamFeeCheckoutNotPaidFromEvent(event))'),
            source.indexOf("res.status(200).json({ received: true, teamFeeUpdated")
        );

        expect(refundTransaction).toContain('buildTeamFeeAuditRef(recipientRef, `stripe_refund_${refund.id || refundRequestId}`)');
        expect(refundTransaction).toContain("mutationType: 'stripe_refund'");
        expect(refundTransaction).toContain('changedAt: refundedAt');
        expect(refundTransaction).toContain('latestAuditId: refundAuditRef.id');
        expect(refundTransaction).toContain('getChangedTeamFeeFinancialFields(latestRecipient, recipientUpdate)');
        expect(teamFeeWebhook).toContain('buildTeamFeeAuditRef(recipientRef, `stripe_payment_${event.id}`)');
        expect(teamFeeWebhook).toContain("mutationType: 'stripe_checkout_paid'");
        expect(teamFeeWebhook).toContain('changedAt: receivedAt');
        expect(teamFeeWebhook).toContain('latestAuditId: paymentAuditRef.id');
        expect(teamFeeWebhook).toContain('getChangedTeamFeeFinancialFields(recipient, recipientUpdate)');
    });

    it('atomically audits balance initialization when creating a Stripe checkout', () => {
        const source = readFileSync(new URL('../../functions/index.js', import.meta.url), 'utf8');
        const checkoutFunction = source.slice(
            source.indexOf('exports.createStripeTeamFeeCheckout'),
            source.indexOf('exports.refundStripeTeamFeePayment')
        );

        expect(getChangedTeamFeeFinancialFields(
            { amountCents: 7500 },
            { balanceDueCents: 7500 }
        )).toEqual(['balanceDueCents']);
        expect(checkoutFunction).toContain('await firestore.runTransaction(async (transaction) => {');
        expect(checkoutFunction).toContain('buildTeamFeeAuditRef(recipientRef, `stripe_checkout_${session.id}`)');
        expect(checkoutFunction).toContain('getChangedTeamFeeFinancialFields(latestRecipient, recipientUpdate)');
        expect(checkoutFunction).toContain("mutationType: 'stripe_checkout_created'");
        expect(checkoutFunction).toContain('latestAuditId: checkoutAuditRef.id');
        expect(checkoutFunction).toContain('actorId: context.auth.uid');
    });

    it('audits only financial fields actually changed by partial Stripe payments and refunds', () => {
        const partiallyPaidRecipient = {
            status: 'partial',
            amountDueCents: 15000,
            paidAmountCents: 2500,
            amountPaidCents: 2500,
            balanceDueCents: 12500,
            remainingBalanceCents: 12500,
            refundedAmountCents: 0,
            amountRefundedCents: 0
        };
        const paidUpdate = buildTeamFeePaidUpdate({
            recipient: partiallyPaidRecipient,
            eventId: 'evt_partial',
            receivedAt: 'server-now',
            session: { amount_total: 5000, currency: 'usd' }
        });
        expect(getChangedTeamFeeFinancialFields(partiallyPaidRecipient, paidUpdate)).toEqual([
            'balanceDueCents',
            'amountPaidCents',
            'paidAmountCents'
        ]);

        const refundUpdate = buildTeamFeeStripeRefundUpdate({
            recipient: partiallyPaidRecipient,
            refund: { id: 're_partial', status: 'succeeded' },
            amountCents: 500,
            actorId: 'admin_1',
            refundedAt: 'server-now'
        });
        expect(getChangedTeamFeeFinancialFields(partiallyPaidRecipient, refundUpdate)).toEqual([
            'balanceDueCents',
            'remainingBalanceCents',
            'amountPaidCents',
            'paidAmountCents',
            'amountRefundedCents',
            'refundedAmountCents'
        ]);
    });

    it('guards team fee webhook processing behind the current checkout attempt', () => {
        const functionsSource = readFileSync(new URL('../../functions/index.js', import.meta.url), 'utf8');
        const dbSource = readFileSync(new URL('../../js/db.js', import.meta.url), 'utf8');

        expect(functionsSource).toContain('checkoutAttemptToken');
        expect(functionsSource).toContain('checkoutAmountCents: amountCents');
        expect(functionsSource).toContain('shouldApplyTeamFeeCheckoutSession({ recipient, checkoutAttempt, session })');
        expect(functionsSource).toContain('getTeamFeeCheckoutGuardFailure({ recipient, checkoutAttempt, session })');
        expect(functionsSource).toContain('transaction.delete(checkoutAttemptRef)');
        expect(functionsSource).toContain("ignoredReason");
        expect(functionsSource).toContain("recipientRef.collection('adminBilling').doc");
        expect(dbSource).toMatch(/const checkoutInvalidation = invalidatesOnlineCheckout \? \{\s*checkoutStatus: 'stale',\s*checkoutAttemptToken: deleteField\(\)/);
        expect(dbSource).toContain('if (!guardedPayment) Object.assign(transactionUpdatePayload, checkoutInvalidation)');
        expect(dbSource).toMatch(/const checkoutInvalidation = [^}]+stripeCheckoutSessionId: deleteField\(\)/);
    });

    it('does not mark the recipient fully paid when the balance grew after checkout creation', () => {
        const update = buildTeamFeePaidUpdate({
            recipient: { amountCents: 15000, paidAmountCents: 2500 },
            eventId: 'evt_456',
            receivedAt: 'now',
            session: {
                id: 'cs_456',
                amount_total: 10000,
                currency: 'usd'
            }
        });

        expect(update).toMatchObject({
            status: 'partial',
            paidAmountCents: 12500,
            amountPaidCents: 12500,
            balanceDueCents: 2500,
            checkoutStatus: 'paid',
            stripePaymentAmountCents: 10000
        });
        expect(update.receiptMetadata).toMatchObject({
            amountPaidCents: 10000,
            totalPaidCents: 12500,
            balanceDueCents: 2500
        });
    });
});

it('denies checkout for the resulting revoked link before constructing a Stripe client', async () => {
    const { buildUpdatedUserParentGrants } = require('../../functions/parent-link-removal-core.cjs');
    const { changed, ...user } = buildUpdatedUserParentGrants({
        parentOf: [{ teamId: 'team-1', playerId: 'player-1' }, { teamId: 'team-1', playerId: 'player-2' }],
        parentPlayerKeys: ['team-1::player-1', 'team-1::player-2'],
        parentTeamIds: ['team-1']
    }, 'team-1', 'player-1');
    expect(changed).toBe(true);
    const source = readFileSync(new URL('../../functions/index.js', import.meta.url), 'utf8');
    const start = source.indexOf('exports.createStripeTeamFeeCheckout =');
    const end = source.indexOf('exports.refundStripeTeamFeePayment =', start);
    const exported = {};
    const readerStart = source.indexOf('function createTeamFeeCheckoutReader(');
    const readerEnd = source.indexOf('function teamFeeCheckoutDeletes(', readerStart);
    const makeCheckout = new Function(
        'exports', 'functions', 'assertPaymentsEnabled', 'assertSensitiveEmailVerified',
        'normalizeTeamFeeCheckoutInput', 'firestore', 'buildTeamFeeRecipientRef', 'isTeamFeeCheckoutEligible',
        'buildTeamFeeCheckoutAttemptRef', 'isEligibleTeamFeePayer', 'getTeamFeeBalanceCents', 'createStripeClient',
        source.slice(readerStart, readerEnd) + source.slice(start, end)
    );
    const recipientInput = { teamId: 'team-1', batchId: 'batch-1', recipientId: 'recipient-1' };
    const snap = (data) => ({ get: async () => ({ exists: true, data: () => data }) });
    const stripeCalls = [];
    class HttpsError extends Error {
        constructor(code, message) {
            super(message);
            this.code = code;
        }
    }
    makeCheckout(
        exported,
        { https: { onCall: (handler) => handler, HttpsError } },
        () => {},
        async () => {},
        normalizeTeamFeeCheckoutInput,
        {
            doc: (path) => snap(path === 'users/parent-1' ? user : { ownerId: 'owner' }),
            runTransaction: (run) => run({ get: (ref) => ref.get() })
        },
        () => snap({
            ...recipientInput, playerId: 'player-1', playerKey: 'team-1::player-1',
            collectionMode: 'stripe', amountDueCents: 5000, status: 'unpaid'
        }),
        isTeamFeeCheckoutEligible,
        () => ({ get: async () => ({ exists: false }) }),
        isEligibleTeamFeePayer,
        getTeamFeeBalanceCents,
        () => { stripeCalls.push('create'); throw new Error('Unexpected provider access'); }
    );
    await expect(exported.createStripeTeamFeeCheckout(recipientInput, {
        auth: { uid: 'parent-1', token: { email_verified: true } }
    })).rejects.toMatchObject({ code: 'permission-denied' });
    expect(stripeCalls).toEqual([]);
});
