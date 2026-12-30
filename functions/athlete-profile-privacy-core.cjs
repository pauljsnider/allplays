const { createHash, randomUUID } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { Timestamp } = require('firebase-admin/firestore');
const { principalHasDeletionMarker } = require('./account-deletion-core.cjs');
const { prepareAthleteMedia } = require('./athlete-profile-privacy-media.cjs');
const { AthleteMediaFailure, isAthleteMediaSegment: segment } = require('./athlete-profile-privacy-contract.cjs');

const profiles = 'athleteProfiles', operations = 'athleteProfilePrivacyOperations';
const receipts = 'athleteProfilePrivacyReceipts', leaseMs = 60_000;
const messages = {
  unauthenticated: 'Sign in to continue.',
  'permission-denied': 'You cannot change this profile.',
  'invalid-argument': 'Invalid privacy request.',
  'failed-precondition': 'Reload the saved profile and try again.',
  aborted: 'Profile changed. Reload and try again.',
  unavailable: 'Privacy change not confirmed. Reload and retry.'
};
class PrivacyFailure extends Error {}
const fail = code => { throw Object.assign(new PrivacyFailure(messages[code]), { code }); };
const invalid = () => fail('invalid-argument');
const blocked = () => fail('failed-precondition');
const conflict = () => fail('aborted');
const unavailable = () => fail('unavailable');
const map = value => value != null && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const exact = (value, ...keys) => map(value) && Reflect.ownKeys(value).length === keys.length &&
  keys.every(key => Object.hasOwn(value, key));
const uuid = value => typeof value === 'string' && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(value);
const canonicalId = value => uuid(value) && value === value.toLowerCase();
const timestamp = value => value instanceof Timestamp;
const equal = (a, b) => timestamp(a) && timestamp(b) && a.isEqual(b);
const parts = ({ seconds, nanoseconds }) => [seconds, nanoseconds];
const wire = ({ seconds, nanoseconds }) => ({ seconds, nanoseconds });
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const scope = (uid, id, created, updated) => digest([uid, id, ...parts(created), ...parts(updated)]);
const receiptKey = ({ uid, profileId, created, requestId }) => digest([uid, profileId, ...parts(created), requestId]);
const visibility = profile => Object.hasOwn(profile, 'privacy') ? profile.privacy : 'private';
const noHold = profile => !Object.hasOwn(profile, 'mediaHold');

function snapshotVersion(snapshot) {
  return timestamp(snapshot?.createTime) && timestamp(snapshot.updateTime) &&
    snapshot.createTime.valueOf() <= snapshot.updateTime.valueOf();
}

function serializePrivacyVersion(uid, profileId, snapshot) {
  if (!segment(uid) || !segment(profileId) || !snapshotVersion(snapshot)) unavailable();
  const { createTime, updateTime } = snapshot;
  return { createTime: wire(createTime), updateTime: wire(updateTime), scope: scope(uid, profileId, createTime, updateTime) };
}

function parseTime(value) {
  if (!exact(value, 'seconds', 'nanoseconds') || !Number.isSafeInteger(value.seconds) ||
      !Number.isInteger(value.nanoseconds)) invalid();
  try { return new Timestamp(value.seconds, value.nanoseconds); } catch { invalid(); }
}

function parse(data, uid) {
  if (!exact(data, 'profileId', 'privacy', 'requestId', 'expectedVersion') ||
      !segment(data.profileId) || !['private', 'public'].includes(data.privacy) || !uuid(data.requestId) ||
      !exact(data.expectedVersion, 'createTime', 'updateTime', 'scope')) invalid();
  const created = parseTime(data.expectedVersion.createTime), expected = parseTime(data.expectedVersion.updateTime);
  if (created.valueOf() > expected.valueOf() ||
      typeof data.expectedVersion.scope !== 'string' || !/^[a-f0-9]{64}$/.test(data.expectedVersion.scope)) invalid();
  return { uid, profileId: data.profileId, requestId: data.requestId.toLowerCase(), target: data.privacy,
    created, expected, scope: data.expectedVersion.scope };
}

function profileData(snapshot, uid, id) {
  if (typeof snapshot?.exists !== 'boolean') unavailable();
  if (!snapshot.exists) blocked();
  if (!snapshotVersion(snapshot)) unavailable();
  const profile = snapshot.data();
  if (!map(profile)) unavailable();
  if (profile.parentUserId !== uid) fail('permission-denied');
  if ((Object.hasOwn(profile, 'id') && profile.id !== id) ||
      (Object.hasOwn(profile, 'mediaUploadReservation') && profile.mediaUploadReservation !== false) ||
      !map(profile.athlete) || !Array.isArray(profile.seasons) || !profile.seasons.length ||
      !Array.from(profile.seasons).every(map) || !['private', 'public'].includes(visibility(profile))) blocked();
  return profile;
}

function binding(input) {
  return { parentUserId: input.uid, profileId: input.profileId, profileCreateTime: input.created,
    requestId: input.requestId, target: input.target, expectedUpdateTime: input.expected };
}
function sameBinding(record, input) {
  return map(record) && Object.entries(binding(input)).every(([key, value]) =>
    timestamp(value) ? equal(record[key], value) : record[key] === value);
}
function receiptPriorValid(record, input) {
  return timestamp(record.priorUpdateTime) && input.expected.valueOf() <= record.priorUpdateTime.valueOf() &&
    (input.target === 'private' || equal(input.expected, record.priorUpdateTime)) &&
    record.predecessorKey === scope(input.uid, input.profileId, input.created, record.priorUpdateTime);
}
function persisted(snapshot) {
  if (typeof snapshot?.exists !== 'boolean') unavailable();
  if (!snapshot.exists) return null;
  const record = snapshot.data();
  if (!map(record) || !snapshotVersion(snapshot)) unavailable();
  return record;
}
function paired(profile, operation, input, updateTime) {
  if (!operation && noHold(profile)) return;
  if (!operation || profile.mediaHold !== true || operation.target !== 'private' ||
      !canonicalId(operation.requestId) || !canonicalId(operation.attemptId) ||
      !sameBinding(operation, { ...input, target: 'private', requestId: operation.requestId, expected: operation.expectedUpdateTime }) ||
      ![operation.expectedUpdateTime, operation.observedUpdateTime, operation.leaseExpiresAt].every(timestamp) ||
      operation.expectedUpdateTime.valueOf() < input.created.valueOf() ||
      operation.observedUpdateTime.valueOf() < operation.expectedUpdateTime.valueOf() ||
      operation.observedUpdateTime.valueOf() > updateTime.valueOf() ||
      !(operation.phase === 'binding'
        ? !Object.hasOwn(operation, 'boundUpdateTime') && equal(operation.expectedUpdateTime, operation.observedUpdateTime)
        : ['active', 'retryable'].includes(operation.phase) && timestamp(operation.boundUpdateTime) &&
          operation.boundUpdateTime.valueOf() >= operation.observedUpdateTime.valueOf() &&
          operation.boundUpdateTime.valueOf() <= updateTime.valueOf())) blocked();
}

function callable(HttpsError, handler) {
  return async (data, context) => {
    try {
      context?.rawRequest?.res?.setHeader('Cache-Control', 'private, no-store, max-age=0');
      return await handler(data, context);
    } catch (error) {
      const code = error instanceof PrivacyFailure ? error.code : 'unavailable';
      throw new HttpsError(code, messages[code]);
    }
  };
}

function principal({ auth, HttpsError, assertSensitiveWrite }, context, action) {
  const uid = context?.auth?.uid, token = context?.auth?.token;
  if (!segment(uid)) fail('unauthenticated');
  const checkAuth = async () => {
    if (typeof token?.email !== 'string' || !token.email.trim() || token.email_verified !== true) fail('permission-denied');
    let account;
    try { account = await auth.getUser(uid); } catch (error) {
      if (error?.code === 'auth/user-not-found') fail('unauthenticated');
      unavailable();
    }
    if (!account || typeof account.uid !== 'string' || typeof account.disabled !== 'boolean') unavailable();
    if (account.uid !== uid || account.disabled || account.emailVerified !== true ||
        typeof account.email !== 'string' || !account.email.trim()) fail('permission-denied');
    try { await assertSensitiveWrite(context, action); } catch (error) {
      if (error instanceof HttpsError && ['unauthenticated', 'permission-denied'].includes(error.code)) fail(error.code);
      unavailable();
    }
  };
  return { uid, checkAuth };
}

function createAthleteProfilePrivacyVersionHandler({ firestore, auth, HttpsError, assertSensitiveWrite }) {
  return callable(HttpsError, async (data, context) => {
    const { uid, checkAuth } = principal({ auth, HttpsError, assertSensitiveWrite }, context, 'read-athlete-profile-privacy-version');
    await checkAuth();
    if (!exact(data, 'profileId') || !segment(data.profileId)) invalid();
    const { profileId } = data;
    return firestore.runTransaction(async tx => {
      const [snap, op, deleting] = await Promise.all([
        tx.get(firestore.doc(profiles + '/' + profileId)),
        tx.get(firestore.doc(operations + '/' + profileId)),
        principalHasDeletionMarker(tx, firestore, uid, { requireDefinite: true })
      ]);
      await checkAuth();
      if (deleting) blocked();
      const profile = profileData(snap, uid, profileId);
      paired(profile, persisted(op), { uid, profileId, created: snap.createTime }, snap.updateTime);
      return { profileId, privacy: visibility(profile), expectedVersion: serializePrivacyVersion(uid, profileId, snap) };
    }, { readOnly: true });
  });
}

function createAthleteProfilePrivacyHandler({
  firestore, auth, FieldValue, HttpsError, assertSensitiveWrite, primaryBucket, imageBucket,
  getBuckets = () => ({ primaryBucket, imageBucket }),
  clock = Date.now, enabled = false
}) {
  return callable(HttpsError, async (data, context) => {
    const { uid, checkAuth } = principal({ auth, HttpsError, assertSensitiveWrite }, context, 'change-athlete-profile-privacy');
    await checkAuth();
    const input = parse(data, uid), { profileId, target, created, expected, requestId } = input;
    const profileRef = firestore.doc(profiles + '/' + profileId), opRef = firestore.doc(operations + '/' + profileId);
    const receiptRef = firestore.doc(receipts + '/' + receiptKey(input));
    const now = () => Timestamp.fromMillis(clock());
    const live = (deadline, at = now()) => timestamp(deadline) && at.valueOf() < deadline.valueOf();
    const lease = at => Timestamp.fromMillis(at.toMillis() + leaseMs);
    const response = { profileId, privacy: target, requestId };

    async function read(tx) {
      const [snap, opSnap, receiptSnap, deleting] = await Promise.all([
        tx.get(profileRef), tx.get(opRef), tx.get(receiptRef),
        principalHasDeletionMarker(tx, firestore, uid, { requireDefinite: true })
      ]);
      if (deleting) blocked();
      const profile = profileData(snap, uid, profileId);
      if (!equal(snap.createTime, created) || input.scope !== scope(uid, profileId, created, expected)) conflict();
      const op = persisted(opSnap), receipt = persisted(receiptSnap);
      paired(profile, op, input, snap.updateTime);
      return { snap, profile, opSnap, op, receipt };
    }

    function classify({ snap, profile, op, receipt }) {
      if (receipt) {
        if (op || !sameBinding(receipt, input) || receipt.status !== 'committed' ||
            !receiptPriorValid(receipt, input) || visibility(profile) !== target) conflict();
        if (!Object.hasOwn(receipt, 'committedProfileUpdateTime')) unavailable();
        if (!equal(snap.updateTime, receipt.committedProfileUpdateTime) ||
            receipt.priorUpdateTime.valueOf() >= snap.updateTime.valueOf()) conflict();
        return true;
      }
      if (op) {
        if (target !== 'private') blocked();
        if (op.phase !== 'retryable' && live(op.leaseExpiresAt)) conflict();
        if (op.requestId === requestId) {
          if (!sameBinding(op, input) || !equal(snap.updateTime, op.boundUpdateTime)) conflict();
        } else if (!equal(snap.updateTime, expected)) conflict();
      } else {
        if (enabled !== true || (target === 'public' && visibility(profile) !== 'private')) blocked();
        if (!equal(snap.updateTime, expected)) conflict();
      }
      return false;
    }

    const transact = (fn, options) => firestore.runTransaction(fn, options);
    const initial = await transact(async tx => {
      const state = await read(tx);
      await checkAuth();
      return { ...state, replay: classify(state) };
    });
    if (initial.replay) return response;
    const pinned = state => {
      if (!equal(state.snap.updateTime, initial.snap.updateTime) || !!state.op !== !!initial.op ||
          (state.op && !equal(state.opSnap.updateTime, initial.opSnap.updateTime)) || state.receipt) conflict();
    };
    const prepare = profile => media(async () => prepareAthleteMedia({
      ...await getBuckets(), uid, profileId, profile, privacy: target
    }));
    let prepared = await prepare(initial.profile);
    const attemptId = randomUUID();
    let claimed = false, finalizing = false, retired = false;

    const fenced = (state, phase) => {
      if (state.receipt || state.op?.attemptId !== attemptId || !sameBinding(state.op, input) ||
          state.op.phase !== phase || !live(state.op.leaseExpiresAt) ||
          (phase === 'active' && !equal(state.snap.updateTime, state.op.boundUpdateTime))) conflict();
    };
    const current = fn => transact(async tx => {
      const state = await read(tx);
      await checkAuth();
      fenced(state, 'active');
      return fn(tx, state);
    });

    try {
      if (target === 'private') {
        await transact(async tx => {
          const state = await read(tx);
          pinned(state);
          const previous = state.op && state.op.requestId !== requestId ? {
            ...input, requestId: state.op.requestId, expected: state.op.expectedUpdateTime
          } : null;
          const previousRef = previous && firestore.doc(receipts + '/' + receiptKey(previous));
          if (previous && persisted(await tx.get(previousRef))) conflict();
          await checkAuth();
          classify(state);
          const operation = { ...binding(input), observedUpdateTime: state.snap.updateTime, attemptId,
            leaseExpiresAt: lease(now()), phase: state.op ? 'active' : 'binding' };
          if (state.op) {
            tx.update(opRef, { ...operation, boundUpdateTime: state.snap.updateTime });
            if (previous) tx.create(previousRef, { ...binding(previous), status: 'superseded' });
          } else {
            tx.update(profileRef, { mediaHold: true });
            tx.create(opRef, operation);
          }
        });
        claimed = true;
        if (!initial.op) await transact(async tx => {
          const state = await read(tx);
          await checkAuth();
          fenced(state, 'binding');
          if (!equal(state.op.observedUpdateTime, initial.snap.updateTime) ||
              !isDeepStrictEqual(state.profile, { ...initial.profile, mediaHold: true })) conflict();
          tx.update(opRef, { phase: 'active', boundUpdateTime: state.snap.updateTime });
        });
        prepared = await prepare(await current((_tx, state) => state.profile));
        let fenceFailure;
        try {
          prepared = await media(() => prepared.rotate(async () => {
            try {
              const [old, renewed] = await current((tx, state) => {
                const at = now(), old = state.op.leaseExpiresAt, next = lease(at);
                if (!live(old, at)) conflict();
                tx.update(opRef, { leaseExpiresAt: next });
                return [old, next];
              });
              const at = now();
              if (!live(old, at) || !live(renewed, at)) conflict();
              return true;
            } catch (error) { retired = true; fenceFailure = error; throw error; }
          }));
        } catch (error) { throw fenceFailure || error; }
        await current(() => {});
      }
      if (await media(() => prepared.recheck()) !== true) unavailable();
      finalizing = true;
      await transact(async tx => {
        const state = await read(tx);
        await checkAuth();
        if (target === 'private') fenced(state, 'active');
        else { pinned(state); classify(state); }
        const priorUpdateTime = state.snap.updateTime;
        tx.update(profileRef, { ...prepared.mediaPatch, privacy: target, updatedAt: FieldValue.serverTimestamp(),
          ...(target === 'private' ? { mediaHold: FieldValue.delete() } : {}) });
        if (target === 'private') tx.delete(opRef);
        tx.create(receiptRef, { ...binding(input), priorUpdateTime,
          predecessorKey: scope(uid, profileId, created, priorUpdateTime),
          status: 'committed', committedAt: FieldValue.serverTimestamp() });
      }, { maxAttempts: 1 });
      return response;
    } catch (error) {
      // A rejected final RPC can have committed; no new writer may act on that response.
      if (claimed && !finalizing && !retired) {
        try { await current(tx => tx.update(opRef, { phase: 'retryable' })); } catch { /* retain the pair */ }
      }
      throw error;
    }
  });
}

async function media(run) {
  try { return await run(); } catch (error) {
    if (error instanceof AthleteMediaFailure && ['failed-precondition', 'aborted'].includes(error.code)) fail(error.code);
    unavailable();
  }
}

function createAthletePrivacyReceiptWitness({ firestore }) {
  return async function witness({ before, after }) {
    const profileId = before?.id, path = profiles + '/' + profileId;
    const created = before?.createTime, prior = before?.updateTime, successor = after?.updateTime;
    if (!segment(profileId) || before.ref?.path !== path || after?.ref?.path !== path ||
        before.exists !== true || after.exists !== true || !snapshotVersion(before) || !snapshotVersion(after) ||
        !equal(created, after.createTime) || prior.valueOf() >= successor.valueOf()) return;
    const uid = before.data()?.parentUserId;
    if (!segment(uid)) return;
    let target;
    try {
      const previous = profileData(before, uid, profileId), next = profileData(after, uid, profileId);
      target = visibility(next);
      if (!noHold(next) || !(target === 'private' ? previous.mediaHold === true
        : noHold(previous) && visibility(previous) === 'private' && Object.hasOwn(next, 'privacy'))) return;
    } catch (error) { if (error instanceof PrivacyFailure) return; throw error; }
    const predecessorKey = scope(uid, profileId, created, prior);
    try {
      await firestore.runTransaction(async tx => {
        const matches = await tx.get(firestore.collection(receipts).where('predecessorKey', '==', predecessorKey).limit(2));
        if (matches.docs.length !== 1) return;
        const [snap] = matches.docs, record = persisted(snap);
        if (!record || record.status !== 'committed' || Object.hasOwn(record, 'committedProfileUpdateTime') ||
            !canonicalId(record.requestId) || !timestamp(record.expectedUpdateTime) ||
            created.valueOf() > record.expectedUpdateTime.valueOf() || !equal(record.priorUpdateTime, prior)) return;
        const input = { uid, profileId, created, target, requestId: record.requestId, expected: record.expectedUpdateTime };
        if (!sameBinding(record, input) || !receiptPriorValid(record, input) ||
            snap.ref.path !== receipts + '/' + receiptKey(input)) return;
        const [current, op, deleting] = await Promise.all([
          tx.get(firestore.doc(path)), tx.get(firestore.doc(operations + '/' + profileId)),
          principalHasDeletionMarker(tx, firestore, uid, { requireDefinite: true })
        ]);
        if (deleting || persisted(op) || current?.exists !== true || !equal(current.createTime, created) ||
            !equal(current.updateTime, successor)) return;
        const profile = profileData(current, uid, profileId);
        if (noHold(profile) && visibility(profile) === target) tx.update(snap.ref, { committedProfileUpdateTime: successor });
      });
    } catch { throw new Error(messages.unavailable); }
  };
}

module.exports = { createAthleteProfilePrivacyHandler, createAthleteProfilePrivacyVersionHandler, createAthletePrivacyReceiptWitness, serializePrivacyVersion };
