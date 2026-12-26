const {
  ALLPLAYS_ORIGIN,
  buildRegistrationAppUrl,
  normalizeOrigin
} = require('./app-links-core.cjs');

const REGISTRATION_PAYMENT_REMINDER_CADENCE_DAYS = 3;

function normalizeFirestoreId(value, label) {
  const id = String(value || '').trim();
  if (!id || id.includes('/')) {
    throw new Error(`${label} is required.`);
  }
  return id;
}

function buildRegistrationPaymentRetryUrl(appUrl, input = {}) {
  const publicCheckoutCapability = String(input.publicCheckoutCapability || '').trim();
  if (!publicCheckoutCapability) {
    return '';
  }
  const params = new URLSearchParams({
    teamId: normalizeFirestoreId(input.teamId, 'teamId'),
    formId: normalizeFirestoreId(input.formId, 'formId'),
    retryPayment: '1',
    publicCheckoutCapability
  });
  return buildRegistrationAppUrl(params, appUrl);
}

function formatRegistrationReminderAmount(amountCents, currency = 'USD') {
  const cents = Math.max(0, Math.round(Number(amountCents || 0)));
  const normalizedCurrency = String(currency || 'USD').trim().toUpperCase() || 'USD';
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: normalizedCurrency
    }).format(cents / 100);
  } catch (error) {
    return `$${(cents / 100).toFixed(2)}`;
  }
}

function escapeHtml(value) {
  return String(value || '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[char]));
}

function sanitizeRegistrationPaymentRetryUrl(
  value,
  appUrl = ALLPLAYS_ORIGIN,
  { teamId = '', formId = '' } = {}
) {
  const trimmedValue = String(value || '').trim();
  if (!trimmedValue || trimmedValue.length > 2048 || /[\s<>"'`\\\u0000-\u001f\u007f]/.test(trimmedValue)) {
    return '';
  }
  try {
    const expectedOrigin = normalizeOrigin(appUrl || ALLPLAYS_ORIGIN);
    const parsedUrl = new URL(trimmedValue);
    if (!['https:', 'http:'].includes(parsedUrl.protocol)) return '';
    if (parsedUrl.username || parsedUrl.password) return '';
    if (parsedUrl.origin !== expectedOrigin) return '';
    if (parsedUrl.pathname !== '/app/' || parsedUrl.search) return '';

    const rawHash = parsedUrl.hash.replace(/^#/, '');
    if (!rawHash || rawHash.startsWith('//') || rawHash.includes('\\')) return '';
    const [hashRoute, hashQuery = ''] = rawHash.split('?', 2);
    if (hashRoute !== '/registration') return '';

    const params = new URLSearchParams(hashQuery);
    if (params.get('retryPayment') !== '1') return '';
    const urlTeamId = String(params.get('teamId') || '').trim();
    const urlFormId = String(params.get('formId') || '').trim();
    const capability = String(params.get('publicCheckoutCapability') || '').trim();
    if (!urlTeamId || !urlFormId || !capability) return '';

    const expectedTeamId = String(teamId || '').trim();
    const expectedFormId = String(formId || '').trim();
    if (expectedTeamId && urlTeamId !== expectedTeamId) return '';
    if (expectedFormId && urlFormId !== expectedFormId) return '';

    // Round-trip through the sole producer to reject duplicate or extra route parameters.
    const canonical = buildRegistrationPaymentRetryUrl(expectedOrigin, {
      teamId: urlTeamId, formId: urlFormId, publicCheckoutCapability: capability
    });
    return trimmedValue === canonical ? canonical : '';
  } catch (error) {
    return '';
  }
}

function buildRegistrationPaymentReminderMailDocId({ teamId, formId, registrationId, eventId, sequence = 'initial' } = {}) {
  const parts = [teamId, formId, registrationId, eventId, sequence]
    .map((part) => String(part || '').trim().replace(/[^\w.-]+/g, '_').slice(0, 120))
    .filter(Boolean);
  return `registrationPayment_${parts.join('_')}`.slice(0, 500);
}

function buildQueuedReminderAuditEntry({ kind = 'initial', eventId = '', mailDocId = '', queuedAtIso = '' } = {}) {
  return {
    kind,
    eventId: String(eventId || '').trim() || null,
    mailDocId: String(mailDocId || '').trim() || null,
    queuedAt: String(queuedAtIso || '').trim() || null
  };
}

function buildRegistrationPaymentReminderMessage({
  programName = 'your registration',
  amountDueCents = 0,
  currency = 'USD',
  retryUrl = '',
  appUrl = ALLPLAYS_ORIGIN,
  teamId = '',
  formId = '',
  reminderLabel = 'We could not process your registration payment.'
} = {}) {
  const safeProgramName = String(programName || 'your registration').trim() || 'your registration';
  const amountLabel = formatRegistrationReminderAmount(amountDueCents, currency);
  const safeRetryUrl = sanitizeRegistrationPaymentRetryUrl(retryUrl, appUrl, { teamId, formId });
  return {
    subject: `Payment reminder: ${safeProgramName}`,
    text: [
      reminderLabel,
      '',
      `Program: ${safeProgramName}`,
      `Amount due: ${amountLabel}`,
      '',
      safeRetryUrl ? `Retry payment: ${safeRetryUrl}` : '',
      '',
      'If your payment has already gone through, you can ignore this email.'
    ].filter(Boolean).join('\n'),
    html: `<p>${escapeHtml(reminderLabel)}</p>
<p><strong>Program:</strong> ${escapeHtml(safeProgramName)}<br />
<strong>Amount due:</strong> ${escapeHtml(amountLabel)}</p>
${safeRetryUrl ? `<p><a href="${escapeHtml(safeRetryUrl)}" style="display:inline-block;padding:10px 14px;border-radius:8px;background:#4f46e5;color:#fff;text-decoration:none;font-weight:700;">Retry payment</a></p>` : ''}
<p>If your payment has already gone through, you can ignore this email.</p>`
  };
}

function buildRegistrationFailedPaymentReminderState({
  registration = {},
  input = {},
  recipientEmail = '',
  eventId = '',
  appUrl = '',
  queuedAtIso = '',
  mailDocId = '',
  cadenceDays = REGISTRATION_PAYMENT_REMINDER_CADENCE_DAYS
} = {}) {
  const amountDueCents = Math.max(0, Math.round(Number(
    registration.feeSnapshot?.finalAmountDueCents ?? registration.feeAmountCents ?? 0
  )));
  const nextReminderAt = new Date(Date.parse(String(queuedAtIso || new Date().toISOString())) + cadenceDays * 24 * 60 * 60 * 1000).toISOString();
  return {
    status: 'active',
    cadenceDays,
    reminderCount: 1,
    recipientEmail: String(recipientEmail || '').trim().toLowerCase() || null,
    amountDueCents,
    currency: String(registration.currency || 'USD').trim().toUpperCase() || 'USD',
    retryUrl: buildRegistrationPaymentRetryUrl(appUrl, {
      teamId: input.teamId,
      formId: input.formId,
      publicCheckoutCapability: input.publicCheckoutCapability || ''
    }),
    lastEventId: String(eventId || '').trim() || null,
    firstQueuedAt: queuedAtIso,
    lastQueuedAt: queuedAtIso,
    nextReminderAt,
    lastMailId: String(mailDocId || '').trim() || null,
    lastReminderKind: 'initial',
    lastAudit: buildQueuedReminderAuditEntry({
      kind: 'initial',
      eventId,
      mailDocId,
      queuedAtIso
    })
  };
}

function getVerifiedRegistrationReminder(registration, checkoutAttempt) {
  // The registration is only an index for the due query. Historical rows, even
  // those with a private retry URL, predate this webhook-only delivery record.
  const reminder = checkoutAttempt.paymentReminder;
  if (checkoutAttempt.checkoutStatus !== 'payment_failed'
      || !reminder?.lastEventId || reminder.lastEventId !== checkoutAttempt.stripeEventId
      || reminder.lastEventId !== registration.paymentReminder?.lastEventId
      || !reminder.nextReminderAt || reminder.nextReminderAt !== registration.paymentReminder?.nextReminderAt
      || !Number.isSafeInteger(reminder.reminderCount) || reminder.reminderCount < 0
      || !reminder.recipientEmail) return null;
  return reminder;
}

function shouldStopRegistrationPaymentReminders(registration = {}) {
  const paymentStatus = String(registration.paymentStatus || '').trim().toLowerCase();
  const status = String(registration.status || '').trim().toLowerCase();
  return paymentStatus === 'paid' ||
    paymentStatus === 'checkout_cancelled' ||
    paymentStatus === 'checkout_canceled' ||
    paymentStatus === 'checkout_expired' ||
    ['cancelled', 'canceled', 'closed'].includes(status);
}

module.exports = {
  REGISTRATION_PAYMENT_REMINDER_CADENCE_DAYS,
  buildQueuedReminderAuditEntry,
  buildRegistrationFailedPaymentReminderState,
  buildRegistrationPaymentReminderMailDocId,
  buildRegistrationPaymentReminderMessage,
  buildRegistrationPaymentRetryUrl,
  formatRegistrationReminderAmount,
  getVerifiedRegistrationReminder,
  sanitizeRegistrationPaymentRetryUrl,
  shouldStopRegistrationPaymentReminders
};
