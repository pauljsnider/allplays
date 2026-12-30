'use strict';

const { createHash, randomBytes } = require('node:crypto');
const { normalizeEmail, isEmailEnabledContact } = require('./team-email-core.cjs');
const { FieldValue } = require('firebase-admin/firestore');
const { createInMemoryRateLimiter } = require('./rate-limit.cjs');

const endpoint = 'https://us-central1-game-flow-c6311.cloudfunctions.net/unsubscribeParentMarketing';
const digest = value => createHash('sha256').update(value).digest('hex');
const validId = value => typeof value === 'string' && !!value.trim() && !value.includes('/') &&
  !['.', '..'].includes(value) && Buffer.byteLength(value) <= 1500;

function renderMail(input, token, deliveryId) {
  const link = 'https://allplays.ai/unsubscribe.html#' + token;
  const address = input.postalAddress.trim();
  const escaped = address.replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
  const reason = 'You received this review because your player was on the team this season.';
  const label = 'Unsubscribe from ALL PLAYS marketing emails';
  const footer = `<div style="padding:20px;text-align:center;font:13px/1.6 Arial,sans-serif;color:#475569">${reason}<br><a style="color:#4338ca" href="${link}">${label}</a><br>ALL PLAYS · ${escaped}</div>`;
  return {
    from: 'ALL PLAYS <info@mail.allplays.ai>',
    replyTo: 'info@allplays.ai',
    to: [input.email],
    headers: {
      'List-Unsubscribe': `<${endpoint}?token=${token}>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
      'Resend-Idempotency-Key': deliveryId
    },
    message: {
      subject: input.subject,
      text: `${input.text}\n\n${reason}\n${label}: ${link}\nALL PLAYS · ${address}`,
      html: input.html.replace(/<\/body\s*>/i, closing => footer + closing)
    }
  };
}

// Admin-only. Reserve the exact, single-recipient extension job and its opt-out
// capability atomically. The extension owns delivery and retries from this point.
async function queueParentReview(db, input, { dryRun = true, getUser } = {}) {
  const { teamId, playerId, campaign, subject, text, html, postalAddress, consentReference } = input;
  const email = normalizeEmail(input.email);
  if (![teamId, playerId, campaign].every(validId) || typeof input.email !== 'string' ||
      !email || /[,;<>:"\\\[\]()]/.test(email) ||
      ![subject, text, html, postalAddress, consentReference].every(v => typeof v === 'string' && v.trim()) ||
      /[\r\n]/.test(subject) || !/<\/body\s*>/i.test(html)) throw new Error('Invalid review or missing consent evidence');

  const addressKey = digest(email);
  const deliveryId = 'review-' + digest(JSON.stringify([campaign, teamId, playerId, email]));
  const receipt = db.doc('parentReviewDeliveries/' + deliveryId);
  const preference = db.doc('parentMarketingPreferences/' + addressKey);
  const player = db.doc(`teams/${teamId}/players/${playerId}`);
  const token = randomBytes(32).toString('base64url');
  const requestHash = digest(JSON.stringify([subject, text, html, postalAddress, consentReference]));

  return db.runTransaction(async tx => {
    const [prior, prefs, roster, profile] = await tx.getAll(receipt, preference, player, player.collection('private').doc('profile'));
    if (prior.exists) {
      if (prior.get('requestHash') !== requestHash) throw new Error('Conflicting review for this delivery');
      return 'already-queued';
    }
    if (prefs.get('marketingEnabled') === false) return 'suppressed';
    if (!roster.exists || roster.get('active') === false) return 'ineligible';
    const pending = await tx.get(db.collection('pendingParentContacts').where('emailLower', '==', email));
    if (pending.docs.some(d => d.get('marketingEnabled') === false)) return 'suppressed';
    const matches = pending.docs.map(d => d.data()).filter(c => c.teamId === teamId && c.playerId === playerId && c.status === 'pending');
    const linked = [roster, profile].flatMap(d => d.get('parents') || [])
      .filter(c => c && normalizeEmail(c.email) === email);
    if ([...matches, ...linked].some(c => !isEmailEnabledContact(c) || c.marketingEnabled === false)) return 'ineligible';
    const enabled = matches.some(c => c.emailEnabled === true && normalizeEmail(c.email) === email);
    if (!enabled) {
      const parent = linked.find(c => validId(c.userId) && [undefined, 'accepted', 'active'].includes(c.status));
      if (!parent) return 'ineligible';
      const account = await getUser(parent.userId);
      if (account.disabled || !account.emailVerified || normalizeEmail(account.email) !== email) return 'ineligible';
      const user = await tx.get(db.doc('users/' + parent.userId));
      if (!user.get('parentOf')?.some(p => p.teamId === teamId && p.playerId === playerId)) return 'ineligible';
    }
    if (dryRun !== false) return 'eligible';
    const relation = { teamId, playerId };
    tx.set(preference, { relationships: FieldValue.arrayUnion(relation) }, { merge: true });
    tx.create(receipt, { ...relation, campaign, requestHash, consentReference, addressKey, createdAt: FieldValue.serverTimestamp() });
    tx.create(db.doc('parentMarketingTokens/' + digest(token)), { email, deliveryId });
    tx.create(db.doc('mail/' + deliveryId), renderMail({ ...input, email }, token, deliveryId));
    return 'queued';
  });
}

async function unsubscribe(db, token) {
  return db.runTransaction(async tx => {
    const binding = await tx.get(db.doc('parentMarketingTokens/' + digest(token)));
    if (!binding.exists) return false;
    const { email, deliveryId } = binding.data();
    const ref = db.doc('parentMarketingPreferences/' + digest(email));
    const prefs = await tx.get(ref);
    const pending = await tx.get(db.collection('pendingParentContacts').where('emailLower', '==', email));
    const change = {
      marketingEnabled: false,
      marketingUnsubscribedAt: prefs.get('marketingUnsubscribedAt') || FieldValue.serverTimestamp()
    };
    if (prefs.get('marketingEnabled') !== false) tx.set(ref, { ...change, deliveryId }, { merge: true });
    for (const row of pending.docs) {
      if (row.get('marketingEnabled') !== false) tx.update(row.ref, change);
    }
    return true;
  });
}

const limit = createInMemoryRateLimiter({ windowMs: 60000, maxRequests: 120 });

async function handleUnsubscribe(db, req, res) {
  res.set('Cache-Control', 'no-store');
  res.set('Access-Control-Allow-Origin', 'https://allplays.ai');
  if (req.method !== 'POST') return res.set('Allow', 'POST').status(405).end();
  if (!limit(req).allowed) return res.status(429).end();
  if (!req.rawBody?.length || req.rawBody.length > 4096) return res.status(400).end();
  let token;
  try {
    // RFC 8058 clients may submit either multipart or URL-encoded forms.
    const form = await new Response(req.rawBody, { headers: { 'Content-Type': req.headers['content-type'] } }).formData();
    const oneClick = form.get('List-Unsubscribe') === 'One-Click';
    token = oneClick ? req.query.token : form.get('confirm');
    if ([...form].length !== 1 || typeof token !== 'string' || !/^[\w-]{43}$/.test(token)) return res.status(400).end();
  } catch {
    return res.status(400).end();
  }
  try {
    return res.status(await unsubscribe(db, token) ? 204 : 404).end();
  } catch {
    return res.status(503).end();
  }
}

module.exports = { queueParentReview, handleUnsubscribe };
