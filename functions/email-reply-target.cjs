'use strict';

const DEFAULT_SUPPORT_REPLY_TO = 'support@allplays.ai';
const NON_ROUTABLE_SENDER_DOMAINS = Object.freeze(['mail.allplays.ai']);
const SIMPLE_EMAIL_PATTERN = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

function extractEmailAddress(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  const angleMatch = raw.match(/<([^<>]+)>/);
  const candidate = (angleMatch ? angleMatch[1] : raw).trim().toLowerCase();
  if (!SIMPLE_EMAIL_PATTERN.test(candidate)) return '';
  return candidate;
}

function getEmailDomain(address) {
  const normalized = extractEmailAddress(address);
  if (!normalized) return '';
  const atIndex = normalized.lastIndexOf('@');
  return atIndex >= 0 ? normalized.slice(atIndex + 1) : '';
}

function isUnroutableMaskedSender(value) {
  const domain = getEmailDomain(value);
  if (!domain) return false;
  return NON_ROUTABLE_SENDER_DOMAINS.some(
    (blocked) => domain === blocked || domain.endsWith(`.${blocked}`)
  );
}

/**
 * Resolve a deliverable reply target for outbound mail and inbound support
 * threads, skipping masked send-only @mail.allplays.ai addresses that lack MX
 * records and bounce support replies.
 */
function resolveSafeReplyTarget({
  replyTo = '',
  verifiedSender = '',
  sender = '',
  from = '',
  fallback = DEFAULT_SUPPORT_REPLY_TO
} = {}) {
  const candidates = [
    ['replyTo', replyTo],
    ['verifiedSender', verifiedSender],
    ['sender', sender],
    ['from', from]
  ];
  let maskedSenderDetected = false;
  for (const [source, candidate] of candidates) {
    const normalized = extractEmailAddress(candidate);
    if (!normalized) continue;
    if (isUnroutableMaskedSender(normalized)) {
      maskedSenderDetected = true;
      continue;
    }
    return {
      address: normalized,
      source,
      maskedSenderDetected,
      deliverable: true
    };
  }

  const normalizedFallback = extractEmailAddress(fallback);
  if (normalizedFallback && !isUnroutableMaskedSender(normalizedFallback)) {
    return {
      address: normalizedFallback,
      source: 'fallback',
      maskedSenderDetected,
      deliverable: true
    };
  }

  return {
    address: null,
    source: 'none',
    maskedSenderDetected,
    deliverable: false
  };
}

module.exports = {
  DEFAULT_SUPPORT_REPLY_TO,
  NON_ROUTABLE_SENDER_DOMAINS,
  extractEmailAddress,
  getEmailDomain,
  isUnroutableMaskedSender,
  resolveSafeReplyTarget
};
