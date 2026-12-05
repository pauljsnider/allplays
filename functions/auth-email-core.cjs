'use strict';

const crypto = require('node:crypto');
const { buildAcceptInviteAppUrl, buildAppUrl } = require('./app-links-core.cjs');

const ALLPLAYS_ORIGIN = 'https://allplays.ai';
const AUTH_ROUTE_ORIGIN = 'https://allplays.local';
const AUTH_EMAIL_TYPES = Object.freeze({
  VERIFICATION: 'verification',
  PASSWORD_RESET: 'password_reset',
  SIGN_IN: 'sign_in',
  WEB_SIGN_IN: 'web_sign_in'
});

function normalizeAuthEmail(value) {
  return String(value || '').trim().toLowerCase();
}

function isValidAuthEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizeAuthEmail(value));
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function normalizeHeaderText(value) {
  return String(value || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 160);
}

// Keep verification continuations on the same origin-relative boundary used by
// the app's authentication entry point. This preserves a validated workflow
// route when the email is opened in another tab or on another device.
function normalizeVerificationNextRoute(value) {
  const route = String(value || '').trim();
  if (!route || route.length > 500 || !route.startsWith('/') || route.startsWith('//') || route.includes('\\')) {
    return '';
  }
  try {
    const url = new URL(route, AUTH_ROUTE_ORIGIN);
    if (url.origin !== AUTH_ROUTE_ORIGIN) return '';
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return '';
  }
}

function getAuthEmailActionSettings(type, continueUrl = '', origin = ALLPLAYS_ORIGIN) {
  const normalizedOrigin = String(origin || ALLPLAYS_ORIGIN).replace(/\/$/, '');
  if (type === AUTH_EMAIL_TYPES.SIGN_IN) {
    const url = new URL(String(continueUrl || ''), normalizedOrigin);
    if (url.origin !== new URL(normalizedOrigin).origin) {
      throw new Error('Email sign-in links must continue to the ALL PLAYS origin.');
    }
    return { url: url.toString(), handleCodeInApp: true };
  }
  if (type === AUTH_EMAIL_TYPES.VERIFICATION) {
    const verificationNextRoute = normalizeVerificationNextRoute(continueUrl);
    return {
      url: buildAppUrl('/verify-pending', verificationNextRoute ? { next: verificationNextRoute } : {}, normalizedOrigin),
      handleCodeInApp: false
    };
  }
  if (type === AUTH_EMAIL_TYPES.PASSWORD_RESET) {
    return {
      url: buildAppUrl('/reset-password', {}, normalizedOrigin),
      handleCodeInApp: true
    };
  }
  throw new Error('Unsupported authentication email type.');
}

function getInviteContinueUrl(code, inviteType, origin = ALLPLAYS_ORIGIN) {
  const normalizedCode = String(code || '').trim().toUpperCase();
  const normalizedType = String(inviteType || '').trim().toLowerCase();
  const type = normalizedType === 'admin_invite'
    ? 'admin'
    : normalizedType === 'parent_invite'
      ? 'parent'
      : normalizedType === 'household_invite'
        ? 'household'
        : normalizedType === 'coparent_invite'
          ? 'coparent'
        : '';
  if (!/^[A-Z0-9]{8}$/.test(normalizedCode) || !type) {
    throw new Error('A supported invite type and eight-character code are required.');
  }
  return buildAcceptInviteAppUrl(normalizedCode, type, origin);
}

function readGeneratedFirebaseAction(actionUrl) {
  let current = new URL(String(actionUrl || ''));
  for (let depth = 0; depth < 3; depth += 1) {
    const hashQuery = current.hash.includes('?') ? current.hash.slice(current.hash.indexOf('?') + 1) : '';
    const hashParams = new URLSearchParams(hashQuery);
    const mode = current.searchParams.get('mode') || hashParams.get('mode') || '';
    const oobCode = current.searchParams.get('oobCode') || hashParams.get('oobCode') || '';
    if (mode && oobCode) {
      return {
        mode,
        oobCode,
        apiKey: current.searchParams.get('apiKey') || hashParams.get('apiKey') || '',
        lang: current.searchParams.get('lang') || hashParams.get('lang') || '',
        tenantId: current.searchParams.get('tenantId') || hashParams.get('tenantId') || '',
        continueUrl: current.searchParams.get('continueUrl') || hashParams.get('continueUrl') || ''
      };
    }
    const nestedLink = current.searchParams.get('link') || current.searchParams.get('deep_link_id') || '';
    if (!nestedLink) break;
    current = new URL(nestedLink);
  }
  throw new Error('Firebase authentication action URL is missing required parameters.');
}

function readInviteContextFromContinueUrl(continueUrl, origin) {
  if (!continueUrl) return {};
  try {
    const url = new URL(continueUrl);
    if (url.origin !== new URL(origin).origin || !/^\/app\/?$/.test(url.pathname)) return {};
    const [route, query = ''] = url.hash.replace(/^#/, '').split('?', 2);
    if (route !== '/accept-invite') return {};
    const params = new URLSearchParams(query);
    return {
      code: params.get('code') || '',
      type: params.get('type') || ''
    };
  } catch {
    return {};
  }
}

function readVerificationNextRouteFromContinueUrl(continueUrl, origin) {
  if (!continueUrl) return '';
  try {
    const url = new URL(continueUrl);
    if (url.origin !== new URL(origin).origin || !/^\/app\/?$/.test(url.pathname)) return '';
    const [route, query = ''] = url.hash.replace(/^#/, '').split('?', 2);
    if (route !== '/verify-pending') return '';
    return normalizeVerificationNextRoute(new URLSearchParams(query).get('next'));
  } catch {
    return '';
  }
}

function buildCanonicalAuthActionUrl(actionUrl, type, origin = ALLPLAYS_ORIGIN) {
  const action = readGeneratedFirebaseAction(actionUrl);
  const expectedModes = {
    [AUTH_EMAIL_TYPES.VERIFICATION]: new Set(['verifyEmail', 'recoverEmail']),
    [AUTH_EMAIL_TYPES.PASSWORD_RESET]: new Set(['resetPassword']),
    [AUTH_EMAIL_TYPES.SIGN_IN]: new Set(['signIn'])
  };
  if (!expectedModes[type]?.has(action.mode)) {
    throw new Error('Firebase authentication action mode does not match the email type.');
  }

  const actionParams = {
    mode: action.mode,
    oobCode: action.oobCode,
    apiKey: action.apiKey,
    lang: action.lang,
    tenantId: action.tenantId
  };
  if (type === AUTH_EMAIL_TYPES.SIGN_IN) {
    return buildAppUrl('/accept-invite', {
      ...readInviteContextFromContinueUrl(action.continueUrl, origin),
      ...actionParams
    }, origin);
  }
  const verificationNextRoute = type === AUTH_EMAIL_TYPES.VERIFICATION
    ? readVerificationNextRouteFromContinueUrl(action.continueUrl, origin)
    : '';
  return buildAppUrl('/reset-password', {
    ...actionParams,
    next: verificationNextRoute || (type === AUTH_EMAIL_TYPES.VERIFICATION ? '/verify-pending' : '')
  }, origin);
}

function buildAuthEmailMessage({ type, actionUrl, displayName = '', contextLabel = '' } = {}) {
  const url = String(actionUrl || '').trim();
  if (!Object.values(AUTH_EMAIL_TYPES).includes(type) || !url.startsWith('https://')) {
    throw new Error('A supported authentication email type and secure action URL are required.');
  }

  const name = String(displayName || '').trim();
  const normalizedContextLabel = normalizeHeaderText(contextLabel);
  const greeting = name ? `Hi ${name},` : 'Hello,';
  const safeGreeting = escapeHtml(greeting);
  const safeUrl = escapeHtml(url);
  const safeContext = escapeHtml(normalizedContextLabel);

  let subject;
  let heading;
  let intro;
  let buttonLabel;
  let expirationCopy;

  if (type === AUTH_EMAIL_TYPES.VERIFICATION) {
    subject = 'Verify your ALL PLAYS email';
    heading = 'Verify your email';
    intro = 'Confirm this email address to finish setting up your ALL PLAYS account.';
    buttonLabel = 'Verify email';
    expirationCopy = 'If you did not create or update this account, you can ignore this email.';
  } else if (type === AUTH_EMAIL_TYPES.PASSWORD_RESET) {
    subject = 'Reset your ALL PLAYS password';
    heading = 'Reset your password';
    intro = 'We received a request to reset the password for your ALL PLAYS account.';
    buttonLabel = 'Reset password';
    expirationCopy = 'If you did not request a password reset, you can ignore this email.';
  } else if (type === AUTH_EMAIL_TYPES.WEB_SIGN_IN) {
    subject = 'Sign in to ALL PLAYS';
    heading = 'Sign in to your account';
    intro = 'Open this link in your browser, confirm your email, and choose Continue to sign in.';
    buttonLabel = 'Continue to sign in';
    expirationCopy = 'Complete sign-in in the app within 15 minutes. This link can be used once. If you did not request it, ignore this email. Your password stays unchanged.';
  } else {
    subject = normalizedContextLabel ? `You're invited to ${normalizedContextLabel} on ALL PLAYS` : "You're invited to ALL PLAYS";
    heading = "You're invited to ALL PLAYS";
    intro = normalizedContextLabel
      ? `Use this secure sign-in link to accept your invitation to ${normalizedContextLabel}.`
      : 'Use this secure sign-in link to accept your invitation.';
    buttonLabel = 'Accept invitation';
    expirationCopy = 'This link can be used only for the email address that received it.';
  }

  const text = [
    greeting,
    '',
    intro,
    normalizedContextLabel && type === AUTH_EMAIL_TYPES.SIGN_IN ? `Invitation: ${normalizedContextLabel}` : '',
    '',
    `${buttonLabel}: ${url}`,
    '',
    expirationCopy
  ].filter((line, index, lines) => line || (index > 0 && lines[index - 1] !== '')).join('\n');

  const html = `
    <div style="font-family:Arial,sans-serif;line-height:1.5;color:#111827;max-width:560px;margin:0 auto">
      <div style="font-size:13px;font-weight:700;letter-spacing:.08em;color:#4f46e5;margin-bottom:18px">ALL PLAYS</div>
      <h1 style="font-size:26px;line-height:1.2;margin:0 0 16px">${escapeHtml(heading)}</h1>
      <p>${safeGreeting}</p>
      <p>${escapeHtml(intro)}</p>
      ${safeContext && type === AUTH_EMAIL_TYPES.SIGN_IN ? `<p><strong>Invitation:</strong> ${safeContext}</p>` : ''}
      <p style="margin:26px 0"><a href="${safeUrl}" style="display:inline-block;padding:12px 18px;border-radius:8px;background:#4f46e5;color:#ffffff;text-decoration:none;font-weight:700">${escapeHtml(buttonLabel)}</a></p>
      <p style="font-size:13px;color:#4b5563">${escapeHtml(expirationCopy)}</p>
      <p style="font-size:12px;color:#6b7280;word-break:break-all">If the button does not work, copy and paste this link:<br>${safeUrl}</p>
    </div>
  `.trim();

  return { subject, text, html };
}

function buildAuthEmailMailDocId(type, email, now = Date.now(), randomValue = '') {
  const normalizedEmail = normalizeAuthEmail(email);
  const suffix = String(randomValue || crypto.randomBytes(6).toString('hex')).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24);
  const recipientHash = crypto.createHash('sha256').update(normalizedEmail).digest('hex').slice(0, 16);
  return `auth_${String(type || '').replace(/[^a-z_]/g, '').slice(0, 24)}_${recipientHash}_${Number(now)}_${suffix}`;
}

function buildAuthEmailRateLimitId(type, email, scope = '') {
  return crypto.createHash('sha256')
    .update(`${String(type || '').trim()}:${normalizeAuthEmail(email)}:${String(scope || '').trim()}`)
    .digest('hex');
}

const { DEFAULT_SUPPORT_REPLY_TO } = require('./email-reply-target.cjs');

function buildAuthEmailMailJob({ type, email, actionUrl, displayName = '', contextLabel = '', uid = null, inviteCodeId = null, now = new Date() } = {}) {
  const normalizedEmail = normalizeAuthEmail(email);
  if (!isValidAuthEmail(normalizedEmail)) {
    throw new Error('A valid authentication email recipient is required.');
  }
  const message = buildAuthEmailMessage({ type, actionUrl, displayName, contextLabel });
  return {
    to: [normalizedEmail],
    replyTo: DEFAULT_SUPPORT_REPLY_TO,
    message,
    createdAt: now,
    metadata: {
      type: `auth_${type}`,
      authUserId: uid || null,
      inviteCodeId: inviteCodeId || null,
      provider: 'resend'
    }
  };
}

module.exports = {
  ALLPLAYS_ORIGIN,
  AUTH_EMAIL_TYPES,
  buildCanonicalAuthActionUrl,
  buildAuthEmailMailDocId,
  buildAuthEmailMailJob,
  buildAuthEmailMessage,
  buildAuthEmailRateLimitId,
  getAuthEmailActionSettings,
  getInviteContinueUrl,
  isValidAuthEmail,
  normalizeAuthEmail,
  normalizeVerificationNextRoute
};
