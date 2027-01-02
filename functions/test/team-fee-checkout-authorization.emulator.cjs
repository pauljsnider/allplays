'use strict';

// firebase emulators:exec --only firestore --project demo-checkout "node --test functions/test/team-fee-checkout-authorization.emulator.cjs"
const assert = require('node:assert/strict');
const { test, after } = require('node:test');
const { randomUUID } = require('node:crypto');
const admin = require('firebase-admin');
const { buildLegacyReadableTeamFeeCheckoutAttempt } = require('../team-fees-core.cjs');

const projectId = 'demo-checkout';
assert.equal(process.env.GCLOUD_PROJECT, projectId);
for (const key of ['FIRESTORE_EMULATOR_HOST', 'FIREBASE_EMULATOR_HUB']) {
  assert.match(process.env[key] || '', /^127\.0\.0\.1:\d+$/);
}
process.env.PAYMENTS_ENABLED = 'true';
process.env.STRIPE_SECRET_KEY = 'synthetic';
process.env.VERIFIED_EMAIL_SENSITIVE_WRITES_MODE = 'disabled';
process.env.ALLPLAYS_APP_URL = 'https://app.invalid';
const app = admin.initializeApp({ projectId });
const observer = admin.initializeApp({ projectId }, 'observer');
const db = app.firestore();
const other = observer.firestore();
const { createStripeTeamFeeCheckout } = require('../index.js');
const run = db.runTransaction.bind(db);
const stripeModule = require.resolve('stripe');
require('stripe');
const original = require.cache[stripeModule].exports;
after(async () => {
  require.cache[stripeModule].exports = original;
  await Promise.all([app.delete(), observer.delete()]);
});

const policy = 'securityPolicies/verifiedEmail';
const token = { email: 'synthetic-token', email_verified: true };
async function fixture(t, options = {}) {
  const teamId = randomUUID();
  const uid = randomUUID();
  const input = { teamId, batchId: 'fees', recipientId: 'a' };
  const team = other.doc('teams/' + teamId);
  const user = other.doc('users/' + uid);
  const a = team.collection('feeBatches/fees/feeRecipients').doc('a');
  const b = a.parent.doc('b');
  const attempt = a.collection('checkoutAttempts').doc('current');
  const audit = a.collection('audit');
  const bAttempt = b.collection('checkoutAttempts').doc('current');
  const bAudit = b.collection('audit');
  const fee = { teamId, batchId: 'fees', collectionMode: 'stripe', amountDueCents: 7500, status: 'unpaid' };
  const actor = { auth: { uid, token } };
  const pay = (ctx = actor, data = input) => createStripeTeamFeeCheckout.run(data, ctx);
  const calls = [];
  const session = {
    id: 'cs_test_a', url: 'https://checkout.stripe.com/c/pay/cs_test_a',
    status: 'open', mode: 'payment', payment_status: 'unpaid', amount_total: 7500,
    metadata: { ...input, product: 'team_fee', payerUid: uid, checkoutAmountCents: '7500',
      checkoutAttemptToken: 'test_checkout_token_01' }
  };
  const legacy = {
    checkoutStatus: 'open', checkoutUrl: session.url, stripeCheckoutSessionId: session.id,
    checkoutAttemptToken: session.metadata.checkoutAttemptToken, checkoutAmountCents: 7500
  };
  const hooks = {};
  require.cache[stripeModule].exports = class {
    constructor() {
      calls.push('client');
      this.checkout = { sessions: {
        async create(params, { idempotencyKey }) {
          calls.push('create');
          assert.deepEqual(params.metadata, { ...session.metadata, checkoutAttemptToken: params.metadata.checkoutAttemptToken });
          const stored = await (params.metadata.recipientId === 'a' ? attempt : bAttempt).get();
          assert.equal(stored.get('checkoutCreationRequest.idempotencyKey'), idempotencyKey);
          assert.deepEqual(stored.get('checkoutCreationRequest.stripeParams'), params);
          session.metadata = params.metadata;
          await hooks.create?.();
          return session;
        },
        async retrieve(id) {
          calls.push('retrieve');
          assert.equal(id, session.id);
          await hooks.retrieve?.();
          return session;
        },
        async expire(id) {
          calls.push('expire');
          assert.equal(id, session.id);
          await hooks.expire?.();
        }
      } };
    }
  };
  let count = 0;
  db.runTransaction = async (handler, opts) => {
    const n = ++count;
    let tries = 0;
    const result = await run(async tx => {
      await hooks.before?.(n, ++tries);
      const decision = await handler(tx);
      await hooks.commit?.(n, tries);
      return decision;
    }, opts);
    await hooks.after?.(n);
    return result;
  };
  const seed = other.batch();
  seed.create(team, options.team?.(uid) ?? { ownerId: uid });
  if (options.user) seed.create(user, options.user(teamId));
  seed.create(a, { ...fee, playerId: 'a', ...options.target?.(uid, teamId), ...(options.legacy && legacy), ...(options.reservation && { checkoutCreationReservationId: 'old' }) });
  seed.create(b, { ...fee, playerId: 'b' });
  if (options.current) seed.create(attempt, { ...legacy, payerUid: uid, ...(options.reservation && { reservationId: 'old' }) });
  if (options.policy) seed.create(other.doc(policy), options.policy(uid));
  await seed.commit();
  t.after(async () => {
    db.runTransaction = run;
    const refs = [a, b, team, user, attempt, bAttempt,
      ...(await audit.get()).docs.map(d => d.ref), ...(await bAudit.get()).docs.map(d => d.ref)];
    if (options.policy) refs.push(other.doc(policy));
    const cleanup = other.batch();
    for (const snap of await other.getAll(...refs)) {
      if (snap.exists) cleanup.delete(snap.ref, { lastUpdateTime: snap.updateTime });
    }
    await cleanup.commit();
    assert.ok((await other.getAll(...refs)).every(s => !s.exists));
  });
  const unchangedB = await b.get();
  return { a, b, team, user, attempt, audit, session, pay, calls, actor, hooks, input, unchangedB };
}

for (const [role, options] of Object.entries({
  owner: {}, global: { team: () => ({}), user: () => ({ isAdmin: true }) },
  staff: { team: () => ({ adminEmails: [' SYNTHETIC-TOKEN '] }) },
  ...Object.fromEntries(['parentUserId', 'accountUserId', 'userId'].map(field =>
    [field, { team: () => ({}), target: uid => ({ [field]: uid, playerId: '' }) }])),
  explicit: { team: () => ({}), user: () => ({ parentPlayerKeys: ['custom'] }), target: () => ({ playerKey: 'custom' }) },
  derived: { team: () => ({}), user: id => ({ parentPlayerKeys: [id + '::a'] }) },
  legacy: { legacy: true }, current: { current: true }
})) {
  test('current payer: ' + role, async t => {
    const f = await fixture(t, options);
    for (let i = 0; i < 2; i++) {
      assert.deepEqual(await f.pay(), { checkoutUrl: f.session.url, sessionId: f.session.id });
    }
    const reuse = options.legacy || options.current;
    assert.deepEqual(f.calls, ['client', reuse ? 'retrieve' : 'create', 'client', 'retrieve']);
    const stored = (await f.attempt.get()).data();
    assert.equal(stored.payerUid, f.actor.auth.uid);
    assert.equal(stored.stripeCheckoutSessionId, f.session.id);
    assert.equal(stored.checkoutAttemptToken, f.session.metadata.checkoutAttemptToken);
    assert.equal((await f.a.get()).get('checkoutUrl'), undefined);
    const audits = await f.audit.get();
    assert.equal(audits.size, reuse ? 0 : 1);
    if (!reuse) {
      assert.equal(audits.docs[0].get('actorId'), f.actor.auth.uid);
      assert.equal(audits.docs[0].id, 'stripe_checkout_' + f.session.id);
    }
    assert.ok((await f.b.get()).isEqual(f.unchangedB));
  });
}

test('authority is scoped, including explicit keys and profile-only email', async t => {
  const f = await fixture(t, {
    team: () => ({ adminEmails: ['profile-only'] }),
    user: id => ({ email: 'profile-only', parentPlayerKeys: [id + '::a', id + '::b'] }),
    target: () => ({ playerKey: 'different' })
  });
  const original = await f.a.get();
  await assert.rejects(f.pay({}), { code: 'unauthenticated' });
  await assert.rejects(f.pay(), { code: 'permission-denied' });
  assert.deepEqual(f.calls, []);
  assert.ok((await f.a.get()).isEqual(original));
  assert.equal((await f.attempt.get()).exists, false);
  assert.equal((await f.audit.get()).size, 0);
  assert.ok((await f.b.get()).isEqual(f.unchangedB));
  f.session.metadata.recipientId = 'b';
  assert.equal((await f.pay(f.actor, { ...f.input, recipientId: 'b' })).sessionId, f.session.id);
  assert.deepEqual(f.calls, ['client', 'create']);
  assert.ok((await f.a.get()).isEqual(original));
});

for (const [phase, n, calls, options = {}] of [
  ['migration', 2, [], { legacy: true }],
  ['retrieve', 2, [], { current: true }],
  ['repair', 4, ['retrieve'], { legacy: true }],
  ['reuse', 3, ['retrieve'], { current: true }],
  ['reserve', 2, []],
  ['create', 3, []],
  ['persist', 4, ['create']],
  ['success', 5, ['create']],
  ['reconciled success', 5, ['create']],
  ['validation rollback', 4, ['create']],
  ['persistence rollback', 5, ['create']],
  ['clear', 5, ['create', 'expire']],
  ['rejection clear', 4, ['create']],
  ['expired clear', 3, ['retrieve'], { current: true, reservation: true }],
  ['after clear', 4, ['retrieve'], { current: true, reservation: true }]
]) {
  for (const failure of ['changed', 'unavailable']) {
    test(phase + ': ' + failure, async t => {
      const f = await fixture(t, options);
      if (phase === 'validation rollback' || phase === 'clear') f.session.url = 'https://invalid.test/';
      if (options.reservation) f.session.status = 'expired';
      if (phase === 'rejection clear') f.hooks.create = () => {
        throw Object.assign(Error('rejected'), { type: 'StripeInvalidRequestError', statusCode: 400 });
      };
      if (phase === 'reconciled success') f.hooks.after = i => { if (i === 4) throw Error('lost response'); };
      if (phase === 'persistence rollback') f.hooks.commit = i => { if (i === 4) throw Error('not saved'); };
      let held;
      const state = async () => [
        ...(await other.getAll(f.a, f.attempt, f.b)).map(s => s.data()),
        ...(await f.audit.get()).docs.map(d => d.data())
      ];
      f.hooks.before = async i => {
        if (i !== n) return;
        held = await state();
        if (failure === 'changed') await f.team.update({ ownerId: 'other' });
        else throw Error('read unavailable');
      };
      await assert.rejects(f.pay());
      assert.ok(held);
      assert.deepEqual(f.calls, ['client', ...calls]);
      assert.deepEqual(await state(), held);
      assert.ok((await f.b.get()).isEqual(f.unchangedB));
      if (phase.endsWith('success')) {
        assert.equal((await f.attempt.get()).get('stripeCheckoutSessionId'), f.session.id);
        assert.equal((await f.audit.get()).size, 1);
        await f.team.update({ ownerId: f.actor.auth.uid });
        assert.equal((await f.pay()).sessionId, f.session.id);
        assert.deepEqual(f.calls.slice(-2), ['client', 'retrieve']);
      }
    });
  }
}

test('SDK retries re-evaluate grants in the writing transaction', async t => {
  const f = await fixture(t);
  let retries = 0;
  f.hooks.commit = (n, tries) => {
    if (n === 2 && tries === 1) throw Object.assign(Error('retry'), { code: 10 });
  };
  f.hooks.before = async (n, tries) => {
    if (n === 2 && tries === 2) {
      retries++;
      await f.team.update({ ownerId: 'other' });
    }
  };
  await assert.rejects(f.pay(), { code: 'permission-denied' });
  assert.equal(retries, 1);
  assert.deepEqual(f.calls, ['client']);
  assert.equal((await f.attempt.get()).exists, false);
  assert.equal((await f.audit.get()).size, 0);
});

test('verification follows current mode and independent exemptions', async t => {
  const f = await fixture(t, { current: true, policy: () => ({ mode: 'enforce' }) });
  const unverified = { auth: { uid: f.actor.auth.uid, token: { ...token, email_verified: false } } };
  await assert.rejects(f.pay(unverified), { code: 'failed-precondition' });
  assert.deepEqual(f.calls, []);
  for (const claims of [{}, token, { ...unverified.auth.token, email_verification_exempt: true }]) {
    assert.equal((await f.pay({ auth: { uid: f.actor.auth.uid, token: claims } })).sessionId, f.session.id);
  }
  for (const mode of ['disabled', 'observe', 'enforce']) {
    await other.doc(policy).set({ mode, exemptUserIds: mode === 'enforce' ? [f.actor.auth.uid] : [] });
    assert.equal((await f.pay(unverified)).sessionId, f.session.id);
  }
  f.hooks.retrieve = () => other.doc(policy).set({ mode: 'enforce' });
  await assert.rejects(f.pay(unverified), { code: 'failed-precondition' });
  assert.deepEqual(f.calls, Array(7).fill(['client', 'retrieve']).flat());
  assert.equal((await f.audit.get()).size, 0);
});

test('a remaining independent grant is sufficient until removed', async t => {
  const f = await fixture(t, { current: true, user: id => ({ parentPlayerKeys: [id + '::a'] }) });
  f.hooks.retrieve = () => f.team.update({ ownerId: 'other' });
  assert.equal((await f.pay()).sessionId, f.session.id);
  f.hooks.retrieve = () => f.user.update({ parentPlayerKeys: [] });
  await assert.rejects(f.pay(), { code: 'permission-denied' });
  assert.deepEqual(f.calls, ['client', 'retrieve', 'client', 'retrieve']);
  assert.equal((await f.audit.get()).size, 0);
});

for (const [label, phase, transaction, legacy] of [
  ['before reservation', 'before', 2, false],
  ['after reservation', 'after', 2, false],
  ['before first dispatch', 'before', 3, false],
  ['before migration', 'before', 2, true],
  ['after migration', 'after', 2, true],
  ['before legacy retrieval', 'before', 3, true],
  ['before payer repair', 'before', 4, true]
]) {
  test('same payer resumes overlapping checkout ' + label, async t => {
    const f = await fixture(t, { legacy });
    let second, saved;
    f.hooks[phase] = async n => {
      if (n !== transaction) return;
      second = await f.pay();
      saved = await f.attempt.get();
    };
    assert.deepEqual(await f.pay(), second);
    assert.deepEqual(second, { checkoutUrl: f.session.url, sessionId: f.session.id });
    assert.equal(f.calls.filter(call => call === 'create').length, legacy ? 0 : 1);
    assert.equal(f.calls.filter(call => call === 'retrieve').length, legacy ? 2 : 1);
    assert.ok(!f.calls.includes('expire'));
    assert.equal((await f.audit.get()).size, legacy ? 0 : 1);
    assert.ok((await f.attempt.get()).isEqual(saved));
    assert.ok((await f.b.get()).isEqual(f.unchangedB));
  });
}

async function seedOlderFee(f, field, inline) {
  let fields = { [field]: field.endsWith('Cents') ? 7500 : f.session.url };
  if (field === 'pending' || field === 'pending-string') {
    // Use the real writer's request, including the original idempotency key.
    f.hooks.create = () => { throw Object.assign(Error('uncertain'), { code: 'ETIMEDOUT' }); };
    await assert.rejects(f.pay(), /uncertain/);
    const pending = (await f.attempt.get()).data();
    fields = {
      checkoutCreationReservationId: pending.reservationId, checkoutCreationPayerUid: pending.payerUid,
      checkoutCreationAmountCents: field === 'pending-string' ? String(pending.amountCents) : pending.amountCents,
      checkoutCreationRequest: pending.checkoutCreationRequest
    };
    await f.attempt.delete();
    f.calls.length = 0;
  }
  if (inline) await f.a.update(fields);
  else await f.attempt.create(buildLegacyReadableTeamFeeCheckoutAttempt({ recipient: fields }));
  return fields.checkoutCreationRequest;
}

for (const field of ['checkoutUrl', 'checkoutURL', 'paymentLink', 'paymentLinkUrl', 'paymentUrl',
  'checkoutAmountCents', 'checkoutCreationAmountCents', 'pending', 'pending-string']) {
  for (const step of ['private', 'migration', 'reservation', 'dispatch']) {
    for (const completed of [false, true]) {
      test(`older fee: ${field} before ${step}, completed: ${completed}`, { timeout: 20000 }, async t => {
        const f = await fixture(t);
        const request = await seedOlderFee(f, field, step !== 'private');
        const held = Promise.withResolvers();
        const release = Promise.withResolvers();
        const boundary = { private: 2, migration: 2, reservation: 3, dispatch: 4 }[step];
        let reads = 0;
        let second;
        let creates = 0;
        f.hooks.create = () => {
          if (++creates !== 1 || completed) return;
          held.resolve();
          return release.promise;
        };
        f.hooks.before = async () => {
          if (++reads !== boundary) return;
          second = f.pay();
          await Promise.race([second, held.promise]);
        };
        let first;
        try {
          first = await f.pay();
        } finally {
          release.resolve();
          if (second) await second;
        }
        assert.deepEqual(first, { checkoutUrl: f.session.url, sessionId: f.session.id });
        assert.deepEqual(await second, first);
        assert.equal(creates, completed ? 1 : 2);
        const saved = await f.attempt.get();
        if (request) assert.deepEqual(saved.get('checkoutCreationRequest'), request);
        assert.equal(saved.get('stripeCheckoutSessionId'), first.sessionId);
        assert.deepEqual(await f.pay(), first);
        assert.ok((await f.attempt.get()).isEqual(saved));
        assert.equal((await f.audit.get()).size, 1);
        assert.ok(!f.calls.includes('expire'));
        assert.ok((await f.b.get()).isEqual(f.unchangedB));
      });
    }
  }
}

for (const change of ['request', 'payer', 'expired']) {
  test('older fee: preserve concurrent checkout on incompatible ' + change, async t => {
    const f = await fixture(t);
    await seedOlderFee(f, 'pending', true);
    let reads = 0;
    let saved;
    f.hooks.create = undefined;
    f.hooks.before = async () => {
      if (++reads !== 2) return;
      await f.pay();
      if (change === 'expired') f.session.status = 'expired';
      else await f.attempt.update(change === 'payer' ? { payerUid: 'other' } :
        { 'checkoutCreationRequest.stripeParams.cancel_url': 'https://changed.invalid' });
      saved = await other.getAll(f.a, f.attempt);
    };
    await assert.rejects(f.pay(), { code: change === 'expired' ? 'failed-precondition' : 'aborted' });
    assert.deepEqual(f.calls, ['client', 'client', 'create', ...(change === 'expired' ? ['retrieve'] : [])]);
    assert.ok((await other.getAll(f.a, f.attempt)).every((doc, i) => doc.isEqual(saved[i])));
    assert.equal((await f.audit.get()).size, 1);
    assert.ok((await f.b.get()).isEqual(f.unchangedB));
  });
}

test('a reservation read by a second tab can complete before it reserves', async t => {
  const f = await fixture(t, { team: () => ({}), target: uid => ({ parentUserId: uid }) });
  const held = [Promise.withResolvers(), Promise.withResolvers()];
  const release = [Promise.withResolvers(), Promise.withResolvers()];
  f.hooks.before = async n => {
    if (n !== 3 && n !== 5) return;
    const i = n === 3 ? 0 : 1;
    held[i].resolve();
    await release[i].promise;
  };
  const first = f.pay();
  let second;
  try {
    await Promise.race([held[0].promise, first]);
    second = f.pay();
    await Promise.race([held[1].promise, second]);
    release[0].resolve();
    const checkout = await first;
    const saved = await f.attempt.get();
    release[1].resolve();
    assert.deepEqual(checkout, { checkoutUrl: f.session.url, sessionId: f.session.id });
    assert.deepEqual(await second, checkout);
    assert.deepEqual(await f.pay(), checkout);
    assert.deepEqual(f.calls.filter(call => call !== 'client'), ['create', 'retrieve', 'retrieve']);
    assert.equal((await f.audit.get()).size, 1);
    assert.ok((await f.attempt.get()).isEqual(saved));
    assert.ok((await f.b.get()).isEqual(f.unchangedB));
  } finally {
    release.forEach(gate => gate.resolve());
    await Promise.allSettled([first, second]);
  }
});

test('overlapping Pay orders match sequential checkout for the same fee', async t => {
  const gates = [
    ['before', 2, false], ['after', 2, false], ['before', 3, false],
    ['before', 2, true], ['after', 2, true], ['before', 3, true], ['before', 4, true]
  ];
  for (const [phase, boundary, legacy] of gates) {
    for (const order of ['first', 'second', 'together']) {
      for (const tabs of [2, 3, 4]) {
        for (const delay of [0, 7, 23, 53]) {
          await t.test(`${legacy ? 'legacy' : 'new'} ${phase} ${boundary} / ${order} / ${tabs} tabs / ${delay}ms`,
            { timeout: 20000 }, async sub => {
              const f = await fixture(sub, { legacy });
              const held = [Promise.withResolvers(), Promise.withResolvers()];
              const release = [Promise.withResolvers(), Promise.withResolvers()];
              const pause = async i => {
                held[i].resolve();
                await release[i].promise;
              };
              if (phase === 'after') f.hooks.after = n => n === boundary ? pause(0) : undefined;
              f.hooks.before = n => {
                if (phase === 'before' && n === boundary) return pause(0);
                if (n === boundary + 1) return pause(1);
              };
              const work = [];
              const pay = () => {
                const result = f.pay();
                work.push(result);
                result.catch(() => {}); // Keep early rejection observable through the original promise.
                return result;
              };
              try {
                const first = pay();
                await Promise.race([held[0].promise, first]);
                const second = pay();
                await Promise.race([held[1].promise, second]);
                if (delay) await new Promise(resolve => setTimeout(resolve, delay));
                if (order === 'first') {
                  release[0].resolve();
                  await first;
                }
                if (order === 'second') {
                  release[1].resolve();
                  await second;
                }
                release.forEach(gate => gate.resolve());
                for (let i = 2; i < tabs; i++) pay();
                const results = await Promise.all(work);
                const saved = await f.attempt.get();
                const sequential = await f.pay();
                assert.deepEqual(sequential, { checkoutUrl: f.session.url, sessionId: f.session.id });
                for (const result of results) assert.deepEqual(result, sequential);
                assert.equal((await f.audit.get()).size, legacy ? 0 : 1);
                assert.ok(!f.calls.includes('expire'));
                assert.ok((await f.attempt.get()).isEqual(saved));
                assert.ok((await f.b.get()).isEqual(f.unchangedB));
              } finally {
                release.forEach(gate => gate.resolve());
                await Promise.allSettled(work);
              }
            });
        }
      }
    }
  }
});

for (const firstCompletes of [false, true]) {
  test('overlapping checkouts converge, first completes: ' + firstCompletes, async t => {
    const f = await fixture(t);
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    let i = 0;
    f.hooks.create = async () => {
      if (++i === 1) {
        entered.resolve();
        await release.promise;
      }
    };
    const first = f.pay();
    await Promise.race([entered.promise, first]);
    try {
      await f.team.update({ adminEmails: ['other-admin'] });
      await assert.rejects(f.pay({ auth: { uid: 'other', token: { ...token, email: 'other-admin' } } }),
        { code: 'failed-precondition' });
      if (firstCompletes) {
        release.resolve();
        await first;
      }
      const second = await f.pay();
      release.resolve();
      assert.deepEqual(await first, second);
      assert.deepEqual(f.calls, ['client', 'create', 'client', 'client', firstCompletes ? 'retrieve' : 'create']);
      assert.equal((await f.audit.get()).size, 1);
      assert.equal((await f.attempt.get()).get('payerUid'), f.actor.auth.uid);
      assert.ok((await f.b.get()).isEqual(f.unchangedB));
    } finally {
      release.resolve();
      await first;
    }
  });
}

for (const [label, change] of [
  ['target', f => f.a.update({ playerId: 'other' })],
  ['balance', f => f.a.update({ balanceDueCents: 10 })],
  ['status', f => f.a.update({ status: 'paid' })],
  ['request', f => f.attempt.update({ 'checkoutCreationRequest.stripeParams.cancel_url': 'changed' })],
  ['generation', f => f.attempt.update({ reservationId: 'new' })]
]) {
  test('rechecks ' + label + ' after provider work', async t => {
    const f = await fixture(t);
    let held;
    f.hooks.create = async () => {
      await change(f);
      held = await other.getAll(f.a, f.attempt);
    };
    await assert.rejects(f.pay(), { code: label === 'status' ? 'failed-precondition' : 'aborted' });
    assert.deepEqual(f.calls, ['client', 'create']);
    const saved = await other.getAll(f.a, f.attempt);
    assert.ok(saved.every((doc, index) => doc.isEqual(held[index])));
    assert.equal((await f.audit.get()).size, 0);
    assert.ok((await f.b.get()).isEqual(f.unchangedB));
  });
}

test('rollback requires matching provider evidence', async t => {
  const f = await fixture(t);
  f.hooks.create = () => { f.session.metadata = { ...f.session.metadata, payerUid: 'different' }; };
  await assert.rejects(f.pay(), { code: 'internal' });
  assert.deepEqual(f.calls, ['client', 'create']);
  assert.equal((await f.attempt.get()).get('payerUid'), f.actor.auth.uid);
  assert.equal((await f.audit.get()).size, 0);
});

test('committed work remains intact before rollback dispatch', async t => {
  const f = await fixture(t);
  f.hooks.commit = i => { if (i === 4) throw Error('not saved'); };
  f.hooks.before = async i => {
    if (i !== 5) return;
    const result = await f.pay();
    assert.equal(result.sessionId, f.session.id);
  };
  await assert.rejects(f.pay(), /not saved/);
  assert.deepEqual(f.calls, ['client', 'create', 'client', 'create']);
  assert.equal((await f.attempt.get()).get('stripeCheckoutSessionId'), f.session.id);
  assert.equal((await f.audit.get()).size, 1);
});
