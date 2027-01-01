const { buildParentFeesAppUrl } = require('./app-links-core.cjs');

function normalizeString(value) {
    return String(value || '').trim();
}

const LEGACY_READABLE_TEAM_FEE_CHECKOUT_FIELDS = Object.freeze([
    'checkoutUrl',
    'checkoutURL',
    'paymentLink',
    'paymentLinkUrl',
    'paymentUrl',
    'stripeCheckoutSessionId',
    'checkoutSessionId',
    'checkoutAttemptToken',
    'checkoutAmountCents',
    'checkoutCreationPayerUid',
    'checkoutCreationAmountCents',
    'checkoutCreationRequest'
]);

const LEGACY_READABLE_TEAM_FEE_BILLING_FIELDS = Object.freeze([
    'lastPaidStripeCheckoutSessionId',
    'stripePaymentIntentId',
    'paymentIntentId',
    'stripeCustomerId',
    'stripeChargeId',
    'stripeRefundId',
    'stripeLastRefundId',
    'stripeEventId',
    'eventId',
    'receiptEmail',
    'refundedBy',
    'recordedBy',
    'adjustedBy',
    'canceledBy',
    'latestAuditActorId',
    'internalNote',
    'adminNote',
    'reason'
]);

const LEGACY_READABLE_TEAM_FEE_RECEIPT_FIELDS = Object.freeze([
    'checkoutSessionId',
    'paymentIntentId',
    'receiptEmail',
    'eventId'
]);

const LEGACY_READABLE_TEAM_FEE_LEDGER_FIELDS = Object.freeze([
    'ledgerEntries',
    'paymentLedger',
    'activity',
    'receipts',
    'payments',
    'adjustments'
]);

const LEGACY_READABLE_TEAM_FEE_LEDGER_PRIVATE_FIELDS = new Set([
    ...LEGACY_READABLE_TEAM_FEE_CHECKOUT_FIELDS,
    ...LEGACY_READABLE_TEAM_FEE_BILLING_FIELDS,
    ...LEGACY_READABLE_TEAM_FEE_RECEIPT_FIELDS
]);

const PARENT_TEAM_FEE_PRIVATE_FIELDS = new Set([
    ...LEGACY_READABLE_TEAM_FEE_CHECKOUT_FIELDS,
    ...LEGACY_READABLE_TEAM_FEE_BILLING_FIELDS,
    ...LEGACY_READABLE_TEAM_FEE_RECEIPT_FIELDS,
    'reservationId',
    'checkoutCreationReservationId',
    'checkoutCreationRequest',
    'providerRequest',
    'providerResponse',
    'providerSessionId',
    'payerUid',
    'customerData',
    'authorizationToken',
    'publicCheckoutCapability',
    'publicCheckoutCapabilityHash'
]);

function hasMeaningfulValue(value) {
    return value !== undefined && value !== null && value !== '';
}

function isLegacyTeamFeeRefundLedgerEntry(entry) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false;
    const marker = normalizeString(
        entry.type || entry.kind || entry.action || entry.category || entry.label || entry.title
    ).toLowerCase();
    return marker.includes('refund')
        || entry.refund === true
        || entry.isRefund === true
        || entry.refundAmountCents !== undefined;
}

function isLegacyReadableTeamFeeLedgerPrivateField(field, entry) {
    return LEGACY_READABLE_TEAM_FEE_LEDGER_PRIVATE_FIELDS.has(field)
        || (field === 'note' && isLegacyTeamFeeRefundLedgerEntry(entry));
}

function hasLegacyReadableTeamFeeLedgerPrivateState(value) {
    if (Array.isArray(value)) return value.some(hasLegacyReadableTeamFeeLedgerPrivateState);
    if (!value || typeof value !== 'object') return false;
    return Object.entries(value).some(([key, childValue]) => (
        (isLegacyReadableTeamFeeLedgerPrivateField(key, value) && hasMeaningfulValue(childValue))
        || hasLegacyReadableTeamFeeLedgerPrivateState(childValue)
    ));
}

function extractLegacyReadableTeamFeeLedgerPrivateState(value) {
    if (Array.isArray(value)) {
        return value.map((entry, index) => {
            const privateState = extractLegacyReadableTeamFeeLedgerPrivateState(entry);
            return privateState && Object.keys(privateState).length ? { index, ...privateState } : null;
        }).filter(Boolean);
    }
    if (!value || typeof value !== 'object') return null;
    return Object.fromEntries(Object.entries(value).flatMap(([key, childValue]) => {
        if (isLegacyReadableTeamFeeLedgerPrivateField(key, value) && hasMeaningfulValue(childValue)) {
            return [[key, childValue]];
        }
        const nestedPrivateState = extractLegacyReadableTeamFeeLedgerPrivateState(childValue);
        return nestedPrivateState && Object.keys(nestedPrivateState).length
            ? [[key, nestedPrivateState]]
            : [];
    }));
}

function sanitizeParentTeamFeeRecipient(value) {
    if (Array.isArray(value)) return value.map(sanitizeParentTeamFeeRecipient);
    if (!value || typeof value !== 'object') return value;
    if (value instanceof Date || typeof value.toDate === 'function') return value;
    return Object.fromEntries(Object.entries(value).flatMap(([key, childValue]) => (
        PARENT_TEAM_FEE_PRIVATE_FIELDS.has(key)
            ? []
            : [[key, sanitizeParentTeamFeeRecipient(childValue)]]
    )));
}

function hasLegacyReadableTeamFeeCheckoutState(recipient = {}) {
    return LEGACY_READABLE_TEAM_FEE_CHECKOUT_FIELDS.some((field) => (
        hasMeaningfulValue(recipient[field])
    ));
}

function hasLegacyReadableTeamFeeBillingState(recipient = {}) {
    if (LEGACY_READABLE_TEAM_FEE_BILLING_FIELDS.some((field) => hasMeaningfulValue(recipient[field]))) {
        return true;
    }
    const receiptMetadata = recipient.receiptMetadata;
    if (receiptMetadata && typeof receiptMetadata === 'object' && !Array.isArray(receiptMetadata)) {
        if (LEGACY_READABLE_TEAM_FEE_RECEIPT_FIELDS.some((field) => hasMeaningfulValue(receiptMetadata[field]))) {
            return true;
        }
    }
    return LEGACY_READABLE_TEAM_FEE_LEDGER_FIELDS.some((field) => (
        Array.isArray(recipient[field]) && hasLegacyReadableTeamFeeLedgerPrivateState(recipient[field])
    ));
}

function getLegacyReadableTeamFeeLedgerPrivateState(recipient = {}) {
    return Object.fromEntries(LEGACY_READABLE_TEAM_FEE_LEDGER_FIELDS.flatMap((field) => {
        if (!Array.isArray(recipient[field])) return [];
        const privateEntries = extractLegacyReadableTeamFeeLedgerPrivateState(recipient[field]);
        return privateEntries.length ? [[field, privateEntries]] : [];
    }));
}

function buildLegacyReadableTeamFeeAdminBilling({ recipient = {}, existingAdminBilling = {}, now = null } = {}) {
    const receiptMetadata = recipient.receiptMetadata && typeof recipient.receiptMetadata === 'object' && !Array.isArray(recipient.receiptMetadata)
        ? recipient.receiptMetadata
        : {};
    const legacyLedgerPrivateState = getLegacyReadableTeamFeeLedgerPrivateState(recipient);
    const legacyBilling = Object.fromEntries(Object.entries({
        type: 'legacy_readable_billing_migration',
        provider: recipient.paymentProvider || receiptMetadata.provider || 'stripe',
        stripeCheckoutSessionId: receiptMetadata.checkoutSessionId,
        lastPaidStripeCheckoutSessionId: recipient.lastPaidStripeCheckoutSessionId,
        stripePaymentIntentId: recipient.stripePaymentIntentId || recipient.paymentIntentId || receiptMetadata.paymentIntentId,
        stripeCustomerId: recipient.stripeCustomerId,
        stripeChargeId: recipient.stripeChargeId,
        stripeRefundId: recipient.stripeRefundId,
        stripeLastRefundId: recipient.stripeLastRefundId,
        stripeEventId: recipient.stripeEventId || recipient.eventId || receiptMetadata.eventId,
        receiptEmail: recipient.receiptEmail || receiptMetadata.receiptEmail,
        refundedBy: recipient.refundedBy,
        recordedBy: recipient.recordedBy,
        adjustedBy: recipient.adjustedBy,
        canceledBy: recipient.canceledBy,
        latestAuditActorId: recipient.latestAuditActorId,
        internalNote: recipient.internalNote,
        adminNote: recipient.adminNote,
        reason: recipient.reason,
        ...(Object.keys(legacyLedgerPrivateState).length ? { legacyLedgerPrivateState } : {}),
        ...(now ? { migratedAt: now, updatedAt: now } : {})
    }).filter(([, value]) => hasMeaningfulValue(value)));
    const authoritativeBilling = Object.fromEntries(
        Object.entries(existingAdminBilling).filter(([, value]) => hasMeaningfulValue(value))
    );
    return {
        ...legacyBilling,
        ...authoritativeBilling
    };
}

function buildLegacyReadableTeamFeeCheckoutAttempt({ recipient = {}, existingAttempt = {}, now = null } = {}) {
    const readableCheckoutUrl = [
        recipient.checkoutUrl,
        recipient.checkoutURL,
        recipient.paymentLink,
        recipient.paymentLinkUrl,
        recipient.paymentUrl
    ].find((value) => normalizeString(value));
    const authoritativeAttempt = Object.fromEntries(
        Object.entries(existingAttempt).filter(([, value]) => value !== undefined && value !== null && value !== '')
    );
    return {
        version: 1,
        ...(readableCheckoutUrl ? { checkoutUrl: readableCheckoutUrl } : {}),
        ...(recipient.checkoutStatus ? { checkoutStatus: recipient.checkoutStatus } : {}),
        ...((recipient.stripeCheckoutSessionId || recipient.checkoutSessionId) ? {
            stripeCheckoutSessionId: recipient.stripeCheckoutSessionId || recipient.checkoutSessionId
        } : {}),
        ...(recipient.checkoutAttemptToken ? { checkoutAttemptToken: recipient.checkoutAttemptToken } : {}),
        ...(recipient.checkoutAmountCents ? { checkoutAmountCents: recipient.checkoutAmountCents } : {}),
        ...(recipient.checkoutCreationReservationId ? { reservationId: recipient.checkoutCreationReservationId } : {}),
        ...(recipient.checkoutCreationPayerUid ? { payerUid: recipient.checkoutCreationPayerUid } : {}),
        ...(recipient.checkoutCreationAmountCents ? { amountCents: recipient.checkoutCreationAmountCents } : {}),
        ...(recipient.checkoutCreationRequest ? { checkoutCreationRequest: recipient.checkoutCreationRequest } : {}),
        ...(recipient.checkoutCreatedAt || recipient.checkoutCreationStartedAt || now ? {
            createdAt: recipient.checkoutCreatedAt || recipient.checkoutCreationStartedAt || now
        } : {}),
        ...(now ? { updatedAt: now } : {}),
        ...authoritativeAttempt
    };
}

function normalizeCheckoutAttemptToken(value, label = 'checkoutAttemptToken') {
    const token = normalizeString(value);
    if (!token) return '';
    if (!/^[A-Za-z0-9_-]{16,128}$/.test(token)) {
        throw new Error(`${label} is invalid.`);
    }
    return token;
}

function getValidCheckoutAttemptToken(value) {
    try {
        return normalizeCheckoutAttemptToken(value);
    } catch {
        return '';
    }
}

function normalizeTeamFeeCheckoutInput(data = {}) {
    const teamId = normalizeString(data.teamId);
    const batchId = normalizeString(data.batchId);
    const recipientId = normalizeString(data.recipientId || data.feeRecipientId);

    if (!teamId) throw new Error('Team ID is required.');
    if (!batchId) throw new Error('Fee batch ID is required.');
    if (!recipientId) throw new Error('Fee recipient ID is required.');

    return { teamId, batchId, recipientId };
}

function normalizeTeamFeeRefundInput(data = {}) {
    const input = normalizeTeamFeeCheckoutInput(data);
    const amountCents = Math.round(Number(data.amountCents ?? Number(data.amount || 0) * 100));
    const reason = normalizeString(data.reason || data.note);
    const refundRequestId = normalizeString(data.refundRequestId || data.idempotencyKey);

    if (!Number.isFinite(amountCents) || amountCents <= 0) {
        throw new Error('Refund amount must be greater than $0.');
    }
    if (refundRequestId && refundRequestId.includes('/')) {
        throw new Error('Refund request ID is invalid.');
    }

    return {
        ...input,
        amountCents,
        reason,
        ...(refundRequestId ? { refundRequestId } : {})
    };
}

function getTeamFeePaidCents(recipient = {}) {
    const paid = Number(recipient.paidAmountCents ?? recipient.amountPaidCents ?? recipient.totalPaidCents ?? recipient.paidCents ?? 0);
    return Number.isFinite(paid) ? Math.max(0, paid) : 0;
}

function getTeamFeeTotalCents(recipient = {}) {
    const total = Number(recipient.amountDueCents ?? recipient.balanceDueCents ?? recipient.adjustedAmountCents ?? recipient.amountCents ?? recipient.totalAmountCents ?? 0);
    return Number.isFinite(total) ? Math.max(0, total) : 0;
}

function getTeamFeeRefundedCents(recipient = {}) {
    const explicitRefunded = Number(recipient.refundedAmountCents ?? recipient.amountRefundedCents ?? recipient.totalRefundedCents);
    if (Number.isFinite(explicitRefunded) && explicitRefunded >= 0) {
        return Math.round(explicitRefunded);
    }

    const ledger = Array.isArray(recipient.paymentLedger) ? recipient.paymentLedger : Array.isArray(recipient.ledgerEntries) ? recipient.ledgerEntries : [];
    return ledger.reduce((total, entry) => {
        if (entry?.type !== 'stripe_refund' && entry?.type !== 'online_refund') return total;
        const status = normalizeString(entry.status || 'succeeded').toLowerCase();
        if (status === 'failed' || status === 'canceled' || status === 'cancelled') return total;
        const amount = Number(entry.refundAmountCents ?? entry.amountCents ?? 0);
        return total + (Number.isFinite(amount) ? Math.abs(Math.round(amount)) : 0);
    }, 0);
}

function getTeamFeeRefundableCents(recipient = {}) {
    return getTeamFeePaidCents(recipient);
}

function getTeamFeeBalanceCents(recipient = {}) {
    const explicitBalance = recipient.balanceDueCents ?? recipient.remainingBalanceCents;
    if (explicitBalance !== undefined && explicitBalance !== null && explicitBalance !== '') {
        const balance = Number(explicitBalance);
        return Number.isFinite(balance) ? Math.max(0, balance) : 0;
    }

    return Math.max(0, getTeamFeeTotalCents(recipient) - getTeamFeePaidCents(recipient));
}

function isOnlineTeamFeeCollection(recipient = {}) {
    const collectionMode = normalizeString(recipient.collectionMode).toLowerCase();
    return ['online_stripe', 'stripe', 'stripe_checkout', 'online'].includes(collectionMode);
}

function isTeamFeeCheckoutEligible(recipient = {}) {
    if (!isOnlineTeamFeeCollection(recipient)) return false;

    const status = normalizeString(recipient.status || 'unpaid').toLowerCase();
    if (status === 'paid' || status === 'canceled' || status === 'cancelled') return false;
    return getTeamFeeBalanceCents(recipient) > 0;
}

function collectParentContactUserIds(parents = []) {
    return (Array.isArray(parents) ? parents : [])
        .map((parent) => normalizeString(parent?.userId || parent?.uid || parent?.parentUserId || parent?.guardianUserId))
        .filter(Boolean);
}

function getTeamFeeRecipientTargetUserIds(recipient = {}, player = {}, privateProfile = {}) {
    const directUserIds = [
        recipient.parentUserId,
        recipient.accountUserId,
        recipient.userId,
        player.parentUserId,
        player.guardianUserId,
        privateProfile.parentUserId,
        privateProfile.guardianUserId
    ].map((value) => normalizeString(value)).filter(Boolean);
    const parentUserIds = [
        ...collectParentContactUserIds(player.parents),
        ...collectParentContactUserIds(player.privateProfileParents),
        ...collectParentContactUserIds(privateProfile.parents)
    ];

    return [...new Set([...directUserIds, ...parentUserIds])];
}

// Timestamps and display fields can change without changing the payment.
function sameTeamFeeCheckout(current, expected) {
    const { isDeepStrictEqual } = require('node:util');
    const identity = ({ recipient, attempt, amountCents }) => [
        amountCents,
        recipient.playerId, recipient.playerKey, recipient.parentUserId, recipient.accountUserId, recipient.userId,
        recipient.checkoutCreationReservationId, recipient.checkoutStatus,
        ...LEGACY_READABLE_TEAM_FEE_CHECKOUT_FIELDS.map(field => recipient[field]),
        attempt && [
            attempt.reservationId, attempt.payerUid, attempt.amountCents, attempt.checkoutCreationRequest,
            attempt.stripeCheckoutSessionId, attempt.checkoutStatus, attempt.checkoutAttemptToken,
            attempt.checkoutAmountCents, attempt.checkoutUrl
        ]
    ];
    return isDeepStrictEqual(identity(current), identity(expected));
}

function isEligibleTeamFeePayer({ team = {}, user = {}, uid = '', email = '', recipient = {} } = {}) {
    if (!uid) return false;
    if (team.ownerId && team.ownerId === uid) return true;
    if (user.isAdmin === true) return true;

    // Email-based authority must come from the caller's current Auth token.
    const normalizedEmail = normalizeString(email).toLowerCase();
    const adminEmails = Array.isArray(team.adminEmails) ? team.adminEmails : [];
    if (normalizedEmail && adminEmails.some((adminEmail) => normalizeString(adminEmail).toLowerCase() === normalizedEmail)) {
        return true;
    }

    if (getTeamFeeRecipientTargetUserIds(recipient).includes(uid)) {
        return true;
    }

    const teamId = normalizeString(recipient.teamId || team.id);
    const playerId = normalizeString(recipient.playerId);
    const playerKey = normalizeString(recipient.playerKey || (teamId && playerId ? `${teamId}::${playerId}` : ''));
    const parentPlayerKeys = Array.isArray(user.parentPlayerKeys) ? user.parentPlayerKeys : [];

    return Boolean(playerKey && parentPlayerKeys.includes(playerKey));
}

function buildTeamFeeCheckoutUrls(appUrl, { teamId, batchId, recipientId }) {
    const params = new URLSearchParams({
        feePayment: '1',
        teamId,
        batchId,
        recipientId
    });
    const successParams = new URLSearchParams(params);
    successParams.set('checkout', 'success');
    const cancelParams = new URLSearchParams(params);
    cancelParams.set('checkout', 'cancelled');
    return {
        successUrl: buildParentFeesAppUrl(successParams, appUrl),
        cancelUrl: buildParentFeesAppUrl(cancelParams, appUrl)
    };
}

function buildTeamFeeCheckoutMetadata({ teamId, batchId, recipientId, payerUid, checkoutAttemptToken = '', checkoutAmountCents = 0 }) {
    const metadata = {
        product: 'team_fee',
        teamId,
        batchId,
        recipientId,
        payerUid
    };

    const normalizedToken = normalizeCheckoutAttemptToken(checkoutAttemptToken);
    if (normalizedToken) {
        metadata.checkoutAttemptToken = normalizedToken;
    }

    const amountCents = Math.round(Number(checkoutAmountCents || 0));
    if (Number.isFinite(amountCents) && amountCents > 0) {
        metadata.checkoutAmountCents = String(amountCents);
    }

    return metadata;
}

function getCanonicalStripeCheckoutUrl(value) {
    if (typeof value !== 'string' || !value || value !== value.trim()) return null;

    try {
        const destination = new URL(value);
        if (
            destination.protocol !== 'https:' ||
            destination.hostname !== 'checkout.stripe.com' ||
            destination.username ||
            destination.password ||
            destination.port ||
            !destination.pathname ||
            destination.pathname === '/'
        ) {
            return null;
        }
        return destination;
    } catch {
        return null;
    }
}

function isCanonicalStripeCheckoutUrl(value) {
    return Boolean(getCanonicalStripeCheckoutUrl(value));
}

function getTeamFeeCheckoutReuseFailure({ recipient = {}, session = {}, input = {}, amountCents = 0, payerUid = '' } = {}) {
    const recipientUrl = getCanonicalStripeCheckoutUrl(recipient.checkoutUrl);
    if (!recipientUrl) return 'checkout_url_invalid';

    const sessionUrl = getCanonicalStripeCheckoutUrl(session.url);
    if (!sessionUrl) return 'checkout_session_url_invalid';
    if (recipientUrl.href !== sessionUrl.href) return 'checkout_url_mismatch';

    const recipientSessionId = normalizeString(recipient.stripeCheckoutSessionId);
    const sessionId = normalizeString(session.id);
    if (!recipientSessionId || !sessionId || recipientSessionId !== sessionId) return 'checkout_session_mismatch';
    if (recipient.checkoutStatus !== 'open') return 'checkout_recipient_not_open';
    if (session.status !== 'open') return 'checkout_session_not_open';
    if (session.mode !== 'payment') return 'checkout_session_mode_mismatch';
    if (session.payment_status !== 'unpaid') return 'checkout_session_not_unpaid';

    const recipientToken = getValidCheckoutAttemptToken(recipient.checkoutAttemptToken);
    if (!recipientToken) return 'checkout_attempt_invalid';
    const sessionToken = getValidCheckoutAttemptToken(session.metadata?.checkoutAttemptToken);
    if (!sessionToken || recipientToken !== sessionToken) return 'checkout_attempt_mismatch';

    const expectedAmountCents = Math.round(Number(amountCents));
    const recipientAmountCents = Math.round(Number(recipient.checkoutAmountCents));
    const sessionAmountCents = Math.round(Number(session.amount_total));
    const metadataAmountCents = Math.round(Number(session.metadata?.checkoutAmountCents));
    if (
        !Number.isFinite(expectedAmountCents) || expectedAmountCents <= 0 ||
        !Number.isFinite(recipientAmountCents) || recipientAmountCents <= 0 ||
        !Number.isFinite(sessionAmountCents) || sessionAmountCents <= 0 ||
        !Number.isFinite(metadataAmountCents) || metadataAmountCents <= 0 ||
        recipientAmountCents !== expectedAmountCents ||
        sessionAmountCents !== expectedAmountCents ||
        metadataAmountCents !== expectedAmountCents
    ) {
        return 'checkout_amount_mismatch';
    }

    const metadata = session.metadata || {};
    if (metadata.product !== 'team_fee') return 'checkout_product_mismatch';
    if (normalizeString(metadata.teamId) !== normalizeString(input.teamId)) return 'checkout_team_mismatch';
    if (normalizeString(metadata.batchId) !== normalizeString(input.batchId)) return 'checkout_batch_mismatch';
    if (normalizeString(metadata.recipientId) !== normalizeString(input.recipientId)) return 'checkout_recipient_mismatch';
    const expectedPayerUid = normalizeString(payerUid);
    if (expectedPayerUid && normalizeString(recipient.payerUid) !== expectedPayerUid) return 'checkout_payer_mismatch';
    if (expectedPayerUid && normalizeString(metadata.payerUid) !== expectedPayerUid) return 'checkout_payer_mismatch';

    return '';
}

function getNewTeamFeeCheckoutSessionFailure({ session = {}, input = {}, checkoutAttemptToken = '', amountCents = 0, payerUid = '' } = {}) {
    if (!normalizeString(session.id)) return 'checkout_session_missing';
    if (!isCanonicalStripeCheckoutUrl(session.url)) return 'checkout_url_invalid';

    return getTeamFeeCheckoutReuseFailure({
        recipient: {
            checkoutUrl: session.url,
            stripeCheckoutSessionId: session.id,
            checkoutAttemptToken,
            checkoutStatus: 'open',
            checkoutAmountCents: amountCents,
            payerUid
        },
        session,
        input,
        amountCents,
        payerUid
    });
}

function canReuseTeamFeeCheckoutSession(recipient = {}, amountCents = 0) {
    return Boolean(
        isCanonicalStripeCheckoutUrl(recipient.checkoutUrl) &&
        recipient.stripeCheckoutSessionId &&
        getValidCheckoutAttemptToken(recipient.checkoutAttemptToken) &&
        recipient.checkoutStatus === 'open' &&
        Number(recipient.checkoutAmountCents) === Number(amountCents)
    );
}

function getTeamFeeCheckoutGuardFailure({ recipient = {}, checkoutAttempt = recipient, session = {} } = {}) {
    const activeSessionId = normalizeString(checkoutAttempt.stripeCheckoutSessionId);
    const sessionId = normalizeString(session.id);
    if (!activeSessionId || !sessionId || activeSessionId !== sessionId) {
        return 'checkout_session_mismatch';
    }

    const recipientToken = getValidCheckoutAttemptToken(checkoutAttempt.checkoutAttemptToken);
    const sessionToken = getValidCheckoutAttemptToken(session.metadata?.checkoutAttemptToken);
    const isLegacyCheckoutSession = !recipientToken && !sessionToken;
    if (!isLegacyCheckoutSession && (!recipientToken || !sessionToken || recipientToken !== sessionToken)) {
        return 'checkout_attempt_mismatch';
    }

    const sessionAmountCents = getTeamFeeStripePaidAmountCents({ checkoutAttempt, session });
    const expectedCheckoutAmountCents = Math.round(Number(checkoutAttempt.checkoutAmountCents || checkoutAttempt.amountCents || 0));
    if (!Number.isFinite(sessionAmountCents) || sessionAmountCents <= 0) {
        return 'checkout_amount_missing';
    }
    if (!Number.isFinite(expectedCheckoutAmountCents) || expectedCheckoutAmountCents <= 0 || sessionAmountCents !== expectedCheckoutAmountCents) {
        return 'checkout_amount_mismatch';
    }
    if (sessionAmountCents !== getTeamFeeBalanceCents(recipient)) {
        return 'balance_mismatch';
    }

    return '';
}

function shouldApplyTeamFeeCheckoutSession({ recipient = {}, checkoutAttempt = recipient, session = {} } = {}) {
    return !getTeamFeeCheckoutGuardFailure({ recipient, checkoutAttempt, session });
}

function shouldMarkTeamFeePaidFromEvent(event = {}) {
    const session = event?.data?.object || {};
    const metadata = session.metadata || {};
    const isPaidCheckoutEvent = (
        (event.type === 'checkout.session.completed' && session.payment_status === 'paid') ||
        event.type === 'checkout.session.async_payment_succeeded'
    );
    return isPaidCheckoutEvent &&
        metadata.product === 'team_fee' &&
        Boolean(metadata.teamId && metadata.batchId && metadata.recipientId);
}

function shouldRecordTeamFeeCheckoutNotPaidFromEvent(event = {}) {
    const session = event?.data?.object || {};
    const metadata = session.metadata || {};
    return ['checkout.session.expired', 'checkout.session.async_payment_failed'].includes(event.type) &&
        metadata.product === 'team_fee' &&
        Boolean(metadata.teamId && metadata.batchId && metadata.recipientId);
}

function getTeamFeeStripePaidAmountCents({ recipient = {}, checkoutAttempt = recipient, session = {} } = {}) {
    const sessionAmount = Number(session.amount_total ?? session.amount_paid ?? session.amount_subtotal);
    if (Number.isFinite(sessionAmount) && sessionAmount > 0) {
        return Math.round(sessionAmount);
    }

    if (checkoutAttempt.stripeCheckoutSessionId && session.id && checkoutAttempt.stripeCheckoutSessionId === session.id) {
        const checkoutAmount = Number(checkoutAttempt.checkoutAmountCents || checkoutAttempt.amountCents);
        if (Number.isFinite(checkoutAmount) && checkoutAmount > 0) {
            return Math.round(checkoutAmount);
        }
    }

    return 0;
}

function buildTeamFeeAdminBillingMetadata({ type, provider = 'stripe', data = {} } = {}) {
    return {
        type,
        provider,
        ...data
    };
}

function getTeamFeeStripePaymentRefs(...sources) {
    const pending = [...sources];
    while (pending.length > 0) {
        const source = pending.shift();
        if (!source) continue;
        if (Array.isArray(source)) {
            pending.unshift(...source);
            continue;
        }
        if (typeof source !== 'object') continue;

        const paymentIntentId = normalizeString(source.stripePaymentIntentId || source.paymentIntentId);
        const chargeId = normalizeString(source.stripeChargeId || source.chargeId || source.stripeLatestChargeId);
        if (paymentIntentId || chargeId) {
            return { paymentIntentId, chargeId };
        }

    }

    return { paymentIntentId: '', chargeId: '' };
}

const TEAM_FEE_FINANCIAL_FIELDS = [
    'status',
    'amountCents',
    'amountDueCents',
    'adjustedAmountCents',
    'balanceDueCents',
    'remainingBalanceCents',
    'amountPaidCents',
    'paidAmountCents',
    'amountRefundedCents',
    'refundedAmountCents'
];

function getChangedTeamFeeFinancialFields(previous = {}, next = {}) {
    return TEAM_FEE_FINANCIAL_FIELDS.filter((field) => (
        Object.prototype.hasOwnProperty.call(next, field)
        && !Object.is(previous[field], next[field])
    ));
}

function buildTeamFeeStripeRefundUpdate({ recipient = {}, paymentBilling = {}, refund = {}, amountCents = 0, actorId = '', reason = '', refundedAt, ledgerRefundedAt = refundedAt }) {
    const refundAmountCents = Math.round(Number(amountCents || refund.amount || 0));
    const previousPaidCents = getTeamFeePaidCents(recipient);
    const previousRefundedCents = getTeamFeeRefundedCents(recipient);
    const paidAmountCents = Math.max(0, previousPaidCents - refundAmountCents);
    const refundedAmountCents = previousRefundedCents + refundAmountCents;
    const balanceDueCents = Math.max(0, getTeamFeeTotalCents(recipient) - paidAmountCents);
    const status = paidAmountCents <= 0 ? 'unpaid' : balanceDueCents > 0 ? 'partial' : 'paid';
    const refundStatus = normalizeString(refund.status || 'pending').toLowerCase() || 'pending';
    const paymentRefs = getTeamFeeStripePaymentRefs(paymentBilling);

    return {
        status,
        paidAmountCents,
        amountPaidCents: paidAmountCents,
        balanceDueCents,
        remainingBalanceCents: balanceDueCents,
        refundedAmountCents,
        amountRefundedCents: refundedAmountCents,
        lastRefundedAt: refundedAt,
        updatedAt: refundedAt,
        checkoutStatus: 'stale',
        checkoutAttemptToken: null,
        checkoutUrl: null,
        paymentLink: null,
        stripeCheckoutSessionId: null,
        checkoutAmountCents: null,
        paymentProvider: 'stripe',
        hasAdminBilling: true,
        stripeLastRefundStatus: refundStatus,
        ledgerEntries: [{
            type: 'stripe_refund',
            amountCents: refundAmountCents,
            refundAmountCents,
            status: refundStatus,
            refundedAt: ledgerRefundedAt
        }],
        adminBilling: buildTeamFeeAdminBillingMetadata({
            type: 'stripe_refund',
            data: {
                stripeRefundId: refund.id || null,
                stripePaymentIntentId: typeof refund.payment_intent === 'string' ? refund.payment_intent : (paymentRefs.paymentIntentId || null),
                stripeChargeId: typeof refund.charge === 'string' ? refund.charge : (paymentRefs.chargeId || null),
                refundAmountCents,
                status: refundStatus,
                reason: normalizeString(reason),
                refundedBy: actorId || null,
                refundedAt: ledgerRefundedAt,
                updatedAt: refundedAt
            }
        })
    };
}

function buildTeamFeePaidUpdate({ recipient = {}, checkoutAttempt = recipient, session = {}, eventId, receivedAt }) {
    const existingPaidCents = getTeamFeePaidCents(recipient);
    const stripePaidAmountCents = getTeamFeeStripePaidAmountCents({ recipient, checkoutAttempt, session });
    const paidAmountCents = existingPaidCents + stripePaidAmountCents;
    const balanceDueCents = Math.max(0, getTeamFeeTotalCents(recipient) - paidAmountCents);

    return {
        status: balanceDueCents > 0 ? 'partial' : 'paid',
        paidAmountCents,
        amountPaidCents: paidAmountCents,
        balanceDueCents,
        checkoutStatus: 'paid',
        checkoutAttemptToken: null,
        checkoutUrl: null,
        paymentLink: null,
        paymentProvider: 'stripe',
        stripeCheckoutSessionId: null,
        stripePaymentAmountCents: stripePaidAmountCents,
        hasAdminBilling: true,
        paidAt: receivedAt,
        updatedAt: receivedAt,
        receiptMetadata: {
            provider: 'stripe',
            amountPaidCents: stripePaidAmountCents,
            totalPaidCents: paidAmountCents,
            balanceDueCents,
            currency: session.currency || 'usd'
        },
        adminBilling: buildTeamFeeAdminBillingMetadata({
            type: 'stripe_checkout_paid',
            data: {
                stripeCheckoutSessionId: session.id || null,
                stripePaymentIntentId: typeof session.payment_intent === 'string' ? session.payment_intent : null,
                stripeCustomerId: typeof session.customer === 'string' ? session.customer : null,
                receiptEmail: session.customer_details?.email || session.customer_email || null,
                stripeEventId: eventId,
                amountPaidCents: stripePaidAmountCents,
                totalPaidCents: paidAmountCents,
                balanceDueCents,
                currency: session.currency || 'usd',
                paidAt: receivedAt,
                updatedAt: receivedAt
            }
        })
    };
}

module.exports = {
    LEGACY_READABLE_TEAM_FEE_CHECKOUT_FIELDS,
    LEGACY_READABLE_TEAM_FEE_BILLING_FIELDS,
    LEGACY_READABLE_TEAM_FEE_RECEIPT_FIELDS,
    LEGACY_READABLE_TEAM_FEE_LEDGER_FIELDS,
    PARENT_TEAM_FEE_PRIVATE_FIELDS,
    isLegacyReadableTeamFeeLedgerPrivateField,
    hasLegacyReadableTeamFeeCheckoutState,
    hasLegacyReadableTeamFeeBillingState,
    buildLegacyReadableTeamFeeCheckoutAttempt,
    buildLegacyReadableTeamFeeAdminBilling,
    sanitizeParentTeamFeeRecipient,
    normalizeTeamFeeCheckoutInput,
    normalizeTeamFeeRefundInput,
    getTeamFeePaidCents,
    getTeamFeeTotalCents,
    getTeamFeeBalanceCents,
    getTeamFeeRefundedCents,
    getTeamFeeRefundableCents,
    isOnlineTeamFeeCollection,
    isTeamFeeCheckoutEligible,
    isEligibleTeamFeePayer,
    sameTeamFeeCheckout,
    getTeamFeeRecipientTargetUserIds,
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
};
