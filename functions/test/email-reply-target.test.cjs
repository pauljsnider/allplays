'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  DEFAULT_SUPPORT_REPLY_TO,
  extractEmailAddress,
  isUnroutableMaskedSender,
  resolveSafeReplyTarget
} = require('../email-reply-target.cjs');
const { buildAuthEmailMailJob } = require('../auth-email-core.cjs');
const { buildTeamEmailMailJob } = require('../team-email-core.cjs');
const {
  DEFAULT_FROM,
  createResendAuthEmailDelivery
} = require('../resend-auth-email-delivery.cjs');

test('detects unroutable masked mail.allplays.ai sender addresses', () => {
  assert.equal(isUnroutableMaskedSender('ALL PLAYS <noreply@mail.allplays.ai>'), true);
  assert.equal(isUnroutableMaskedSender('masked-user+123@mail.allplays.ai'), true);
  assert.equal(isUnroutableMaskedSender('proxy@sub.mail.allplays.ai'), true);
  assert.equal(isUnroutableMaskedSender('support@allplays.ai'), false);
  assert.equal(isUnroutableMaskedSender('parent@example.com'), false);
  assert.equal(extractEmailAddress('Coach Name <Coach@Example.COM>'), 'coach@example.com');
});

test('resolves a deliverable reply target and skips masked mail.allplays.ai addresses', () => {
  const fromReplyTo = resolveSafeReplyTarget({
    replyTo: 'Parent <parent@example.com>',
    verifiedSender: 'masked@mail.allplays.ai',
    from: DEFAULT_FROM
  });
  assert.deepEqual(fromReplyTo, {
    address: 'parent@example.com',
    source: 'replyTo',
    maskedSenderDetected: false,
    deliverable: true
  });

  const maskedVerifiedWithDeliverableSender = resolveSafeReplyTarget({
    verifiedSender: 'reporter@mail.allplays.ai',
    sender: 'reporter@example.org',
    from: DEFAULT_FROM
  });
  assert.deepEqual(maskedVerifiedWithDeliverableSender, {
    address: 'reporter@example.org',
    source: 'sender',
    maskedSenderDetected: true,
    deliverable: true
  });

  const maskedOnlyFallsBackToSupport = resolveSafeReplyTarget({
    verifiedSender: 'masked-123@mail.allplays.ai',
    from: DEFAULT_FROM
  });
  assert.deepEqual(maskedOnlyFallsBackToSupport, {
    address: DEFAULT_SUPPORT_REPLY_TO,
    source: 'fallback',
    maskedSenderDetected: true,
    deliverable: true
  });

  const noDeliverableTarget = resolveSafeReplyTarget({
    verifiedSender: 'masked-123@mail.allplays.ai',
    fallback: ''
  });
  assert.deepEqual(noDeliverableTarget, {
    address: null,
    source: 'none',
    maskedSenderDetected: true,
    deliverable: false
  });
});

test('attaches deliverable support reply_to on Resend auth delivery even if masked replyTo is configured', async () => {
  const docs = new Map();
  const sends = [];
  const firestore = {
    collection(name) {
      return {
        doc(id) {
          const key = `${name}/${id}`;
          return {
            path: key,
            async create(data) { docs.set(key, { ...data }); },
            async get() { return { exists: docs.has(key), data: () => docs.get(key) }; },
            async set(data, opts) {
              docs.set(key, opts?.merge ? { ...(docs.get(key) || {}), ...data } : { ...data });
            }
          };
        }
      };
    },
    batch() {
      const ops = [];
      return {
        set(ref, data, opts) { ops.push(() => ref.set(data, opts)); },
        async commit() { for (const op of ops) await op(); }
      };
    }
  };
  const FieldValue = {
    serverTimestamp: () => 'SERVER_TS',
    increment: (n) => n,
    delete: () => 'DELETE'
  };
  const service = createResendAuthEmailDelivery({
    firestore,
    FieldValue,
    logger: { info() {}, warn() {}, error() {} },
    resend: {
      emails: {
        async send(payload) {
          sends.push(payload);
          return { data: { id: 'resend-msg-1' } };
        }
      }
    },
    replyTo: 'masked-sender@mail.allplays.ai'
  });

  await service.send({
    deliveryId: 'auth_verify_1',
    job: buildAuthEmailMailJob({
      type: 'verification',
      email: 'parent@example.com',
      actionUrl: 'https://allplays.ai/auth-action.html?mode=verifyEmail&oobCode=abc'
    })
  });

  assert.equal(sends.length, 1);
  assert.equal(sends[0].from, DEFAULT_FROM);
  assert.equal(sends[0].reply_to, DEFAULT_SUPPORT_REPLY_TO);
});

test('sets deliverable replyTo on queued auth and team email jobs', () => {
  const authJob = buildAuthEmailMailJob({
    type: 'verification',
    email: 'parent@example.com',
    actionUrl: 'https://allplays.ai/auth-action.html?mode=verifyEmail&oobCode=abc'
  });
  assert.equal(authJob.replyTo, DEFAULT_SUPPORT_REPLY_TO);

  const teamJobMasked = buildTeamEmailMailJob({
    email: 'parent@example.com',
    subject: 'Practice update',
    body: 'See you at 5pm',
    teamId: 'team-1',
    messageId: 'msg-1',
    senderUid: 'coach-1',
    replyTo: 'noreply@mail.allplays.ai'
  });
  assert.equal(teamJobMasked.replyTo, DEFAULT_SUPPORT_REPLY_TO);

  const teamJobCoach = buildTeamEmailMailJob({
    email: 'parent@example.com',
    subject: 'Practice update',
    body: 'See you at 5pm',
    teamId: 'team-1',
    messageId: 'msg-1',
    senderUid: 'coach-1',
    replyTo: 'coach@example.com'
  });
  assert.equal(teamJobCoach.replyTo, 'coach@example.com');
});
