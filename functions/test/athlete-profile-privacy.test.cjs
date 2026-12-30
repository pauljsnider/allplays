const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Timestamp } = require('firebase-admin/firestore');
const { HttpsError } = require('firebase-functions/v1').https;
const { createAthleteProfilePrivacyHandler, createAthleteProfilePrivacyVersionHandler, createAthletePrivacyReceiptWitness, serializePrivacyVersion } =
  require('../athlete-profile-privacy-core.cjs');

const profileId = 'profile', uid = 'owner';
const requestId = '12345678-1234-4234-8234-123456789abc';
const secondId = 'abcdefab-1234-4234-8234-123456789abc';
const profilePath = 'athleteProfiles/profile', operationPath = 'athleteProfilePrivacyOperations/profile';
const tokenKey = 'firebaseStorageDownloadTokens';
const removed = 'athlete-profile-media/owner/profile/removed';
const photo = 'athlete-profile-media/owner/profile/photo';
const stamp = nanos => new Timestamp(100, nanos);
const fault = code => Object.assign(new Error('synthetic diagnostic'), { code });

function fixture(privacy = 'public') {
  const docs = new Map(), hooks = {}, commits = [], patches = [], inventories = [];
  let revision = 1000, clock = 100000, active = 0;
  const DELETE = Symbol('delete');
  const doc = path => ({ path, id: path.split('/').at(-1) });
  function set(path, body, replace = false) {
    docs.set(path, { body, createTime: !replace && docs.get(path)?.createTime || stamp(revision++ * 1000),
      updateTime: stamp(revision++ * 1000) });
  }
  function snap(path) {
    const row = docs.get(path);
    return { ref: doc(path), id: doc(path).id, exists: !!row, createTime: row?.createTime,
      updateTime: row?.updateTime, data: () => row && { ...row.body } };
  }
  const data = path => snap(path).data();
  const firestore = { doc, collection: path => ({ where: (field, op, value) =>
    ({ limit: limit => ({ path, field, value, limit }) }) }),
    async runTransaction(fn, options) {
      const reads = new Map(), writes = [];
      const tx = { async get(ref) {
        assert.equal(writes.length, 0, 'all reads must precede writes');
        if (ref.limit) {
          const matches = [...docs.keys()].filter(path => path.startsWith(ref.path + '/') && data(path)[ref.field] === ref.value);
          return { docs: matches.slice(0, ref.limit).map(snap) };
        }
        const snapshot = snap(ref.path);
        reads.set(ref.path, snapshot.updateTime);
        return hooks.read ? hooks.read(ref, snapshot) : snapshot;
      } };
      for (const action of ['create', 'update', 'delete']) tx[action] = (ref, patch) => writes.push([action, ref.path, patch]);
      let value;
      active++;
      try { value = await fn(tx); } finally { active--; }
      if (hooks.beforeCommit) await hooks.beforeCommit(writes, options);
      for (const [path, version] of reads) if (version !== snap(path).updateTime) throw fault(10);
      for (const [action, path] of writes) {
        if (action === 'create' && docs.has(path) || action === 'update' && !docs.has(path)) throw fault(10);
      }
      for (const [action, path, patch] of writes) {
        if (action === 'delete') docs.delete(path);
        else {
          const next = { ...data(path), ...patch };
          for (const key of Object.keys(next)) if (next[key] === DELETE) delete next[key];
          set(path, next);
        }
      }
      if (writes.length) commits.push(writes);
      if (hooks.afterCommit) await hooks.afterCommit(writes, options);
      return value;
    }
  };
  function bucket(name, file) {
    const objects = new Map([file, file.replace('/profile/', '/sibling/')].map(key => [key, {
      name: key, bucket: name, generation: '2', metageneration: '1', size: '11',
      metadata: { [tokenKey]: 'original', other: 'keep' }
    }]));
    return { name, objects,
      async getFiles({ prefix }) {
        assert.equal(active, 0, 'no Storage inside Firestore transactions');
        inventories.push(name);
        const items = [...objects.values()].filter(object => object.name.startsWith(prefix)).map(o => structuredClone(o));
        const page = [items.map(metadata => ({ name: metadata.name, metadata })), null, { kind: 'storage#objects', items }];
        return hooks.list ? hooks.list(name, page) : page;
      },
      file: path => ({
        async getMetadata() { assert.equal(active, 0); return [structuredClone(objects.get(path))]; },
        async setMetadata({ metadata }, condition) {
          assert.equal(active, 0);
          await hooks.beforePatch?.(name, path);
          const row = objects.get(path);
          if (row.generation !== condition.ifGenerationMatch || row.metageneration !== condition.ifMetagenerationMatch) throw fault(412);
          row.metadata = metadata;
          row.metageneration = String(Number(row.metageneration) + 1);
          patches.push([name, path]);
          const response = structuredClone(row);
          await hooks.afterPatch?.(name, path);
          return [response];
        }
      })
    };
  }
  const primaryBucket = bucket('primary.test', photo), imageBucket = bucket('image.test', removed);
  const photoUrl = token => 'https://firebasestorage.googleapis.com/v0/b/primary.test/o/' +
    encodeURIComponent(photo) + '?alt=media&token=' + token;
  set(profilePath, { id: profileId, parentUserId: uid, athlete: {}, seasons: [{ games: 0 }],
    ...(privacy === undefined ? {} : { privacy }), profilePhotoUrl: photoUrl('original'), updatedAt: stamp(0) });
  const headers = [];
  const context = { auth: { uid, token: { email: 'synthetic', email_verified: true } },
    rawRequest: { res: { setHeader: (...args) => headers.push(args) } } };
  const account = { uid, email: 'synthetic', emailVerified: true, disabled: false };
  const deps = { firestore, auth: { getUser: id => hooks.auth ? hooks.auth(id) : { ...account, uid: id } },
    HttpsError, FieldValue: { delete: () => DELETE, serverTimestamp: () => stamp(100) },
    assertSensitiveWrite: async () => { assert.ok(headers.length); }, primaryBucket, imageBucket, clock: () => clock };
  const handler = (enabled = true) => createAthleteProfilePrivacyHandler({ ...deps, enabled });
  const witness = createAthletePrivacyReceiptWitness(deps);
  const intent = (privacy = 'private', id = requestId, path = profilePath, owner = uid) =>
    ({ profileId, privacy, requestId: id, expectedVersion: serializePrivacyVersion(owner, doc(path).id, snap(path)) });
  const receiptPaths = () => [...docs.keys()].filter(p => p.startsWith('athleteProfilePrivacyReceipts/'));
  return { docs, hooks, snap, set, data, commits, patches, inventories, headers, context, account,
    handler, deps, witness, intent, receiptPaths, photoUrl, primaryBucket, imageBucket, expire: (ms = 60000) => { clock += ms; } };
}
const result = (privacy, id = requestId) => ({ profileId, privacy, requestId: id });
const denied = code => error => error instanceof HttpsError && error.code === code &&
  error.details === undefined && !error.message.includes('diagnostic');
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
const finalWrite = writes => writes.some(([action, path, patch]) => action === 'update' && path === profilePath && 'privacy' in patch);

test('T1 exact owner and fresh verification are required before an inventory or write', async () => {
  const f = fixture(), send = f.handler(), input = f.intent();
  await assert.rejects(send(input, { ...f.context, auth: undefined }), denied('unauthenticated'));
  for (const role of ['parent', 'coach', 'assistant', 'player', 'helper', 'newcomer', 'admin']) {
    await assert.rejects(send(input, { ...f.context, auth: { ...f.context.auth, uid: role, token: {
      ...f.context.auth.token, role } } }), denied('permission-denied'));
  }
  for (const change of [{ emailVerified: false }, { disabled: true }, { email: '' }, { uid: 'another' }]) {
    f.hooks.auth = () => ({ ...f.account, ...change });
    await assert.rejects(send(input, f.context), denied('permission-denied'));
  }
  for (const [code, expected] of [['auth/user-not-found', 'unauthenticated'], ['permission-denied', 'unavailable']]) {
    f.hooks.auth = () => { throw fault(code); };
    await assert.rejects(send(input, f.context), denied(expected));
  }
  assert.ok(f.headers.every(([key, value]) => key === 'Cache-Control' && value === 'private, no-store, max-age=0'));
  assert.deepEqual([f.inventories.length, f.commits.length], [0, 0]);
});

test('T2 exact intent and both complete inventories precede a hold', async () => {
  const f = fixture(), send = f.handler(), input = f.intent();
  for (const change of [{ expectedUpdatedAt: null }, { privacy: 'draft' }, { requestId: 'wrong' },
    { profileId: 'a/b' }, { profileId: 'a'.repeat(129) },
    { expectedVersion: { ...input.expectedVersion, updateTime: { seconds: 100, nanoseconds: 1e9 } } }]) {
    await assert.rejects(send({ ...input, ...change }, f.context), denied('invalid-argument'));
  }
  f.hooks.list = (bucket, page) => bucket === 'image.test' ? [page[0], null, { ...page[2], nextPageToken: 'lost' }] : page;
  await assert.rejects(send(input, f.context), denied('unavailable'));
  assert.deepEqual(f.inventories, ['primary.test', 'image.test']);
  assert.deepEqual([f.commits.length, f.patches.length], [0, 0]);
});

for (const applied of [false, true]) test('T3 partial rotation keeps a paired hold and retries from fresh versions, applied=' + applied, async () => {
  const f = fixture(), input = f.intent(), send = f.handler();
  f.hooks[applied ? 'afterPatch' : 'beforePatch'] = name => { if (name === 'image.test') throw fault(503); };
  await assert.rejects(send(input, f.context), denied('unavailable'));
  assert.ok(f.data(operationPath).boundUpdateTime.isEqual(f.snap(profilePath).updateTime));
  assert.deepEqual([f.data(profilePath).privacy, f.data(profilePath).mediaHold, f.data(profilePath).profilePhotoUrl],
    ['public', true, f.photoUrl('original')]);
  delete f.hooks[applied ? 'afterPatch' : 'beforePatch'];
  assert.deepEqual(await f.handler(false)(input, f.context), result('private'));
  const saved = f.data(profilePath), metadata = f.primaryBucket.objects.get(photo).metadata;
  assert.ok(saved.profilePhotoUrl === f.photoUrl(metadata[tokenKey]) && metadata[tokenKey] !== 'original');
  assert.deepEqual([saved.privacy, saved.mediaHold, saved.seasons[0].games, metadata.other, f.data(operationPath)],
    ['private', undefined, 0, 'keep', undefined]);
  assert.equal(f.imageBucket.objects.get(removed).metageneration, applied ? '3' : '2');
});

test('T4 lease equality permits takeover while stale dispatch cannot overwrite the successor', async () => {
  const f = fixture(), input = f.intent(), held = deferred(), release = deferred();
  f.hooks.beforePatch = async () => { held.resolve(); await release.promise; };
  const old = f.handler()(input, f.context);
  const stopped = assert.rejects(old, denied('aborted'));
  await Promise.race([held.promise, old]);
  await assert.rejects(f.handler()(input, f.context), denied('aborted'));
  f.expire();
  delete f.hooks.beforePatch;
  const fresh = f.intent('private', secondId);
  assert.deepEqual(await f.handler(false)(fresh, f.context), result('private', secondId));
  release.resolve();
  await stopped;
  assert.equal(f.patches.length, 2);
  await assert.rejects(f.handler()(input, f.context), denied('aborted'));
});

test('T5 hold-preserving edits require fresh intent; deletion never resurrects a profile', async () => {
  const f = fixture(), input = f.intent(), send = f.handler();
  f.hooks.beforePatch = () => { throw fault(503); };
  await assert.rejects(send(input, f.context), denied('unavailable'));
  f.set(profilePath, { ...f.data(profilePath), seasons: [{ games: 1 }] });
  await assert.rejects(send(input, f.context), denied('aborted'));
  const recovery = f.intent('private', secondId);
  delete f.hooks.beforePatch;
  f.hooks.beforeCommit = writes => { if (finalWrite(writes)) f.docs.delete(profilePath); };
  await assert.rejects(send(recovery, f.context), denied('unavailable'));
  assert.equal(f.data(profilePath), undefined);
  assert.equal(f.receiptPaths().length, 1, 'only the supersession survives');
});

for (const privacy of ['private', 'public']) test('T6/T7 unknown final reply requires an exact witnessed version: ' + privacy, async () => {
  const f = fixture(privacy === 'private' ? 'public' : 'private'), input = f.intent(privacy);
  let predecessor, attempts = 0;
  f.hooks.beforeCommit = (writes, options) => {
    if (!finalWrite(writes)) return;
    attempts++;
    assert.equal(options.maxAttempts, 1);
    predecessor = f.snap(profilePath);
  };
  f.hooks.afterCommit = writes => { if (finalWrite(writes)) throw fault(10); };
  await assert.rejects(f.handler()(input, f.context), denied('unavailable'));
  assert.equal(attempts, 1);
  const after = f.snap(profilePath), reconcile = f.handler(false);
  await assert.rejects(reconcile(input, f.context), denied('unavailable'));
  assert.equal(f.data(operationPath), undefined);
  assert.equal(f.receiptPaths().length, 1);
  const n = f.commits.length;
  await f.witness({ before: predecessor, after });
  await f.witness({ before: predecessor, after });
  assert.deepEqual(await reconcile(input, f.context), result(privacy));
  assert.equal(f.commits.length, n + 1);
  f.set(profilePath, after.data());
  await assert.rejects(reconcile(input, f.context), denied('aborted'));
});

test('T8 publish requires a fresh private intent; stale saved aliases cannot publish', async () => {
  const f = fixture('private'), send = f.handler(), stale = f.intent('public');
  f.set(profilePath, { ...f.data(profilePath) });
  await assert.rejects(send(stale, f.context), denied('aborted'));
  await assert.rejects(f.handler(false)(f.intent('public'), f.context), denied('failed-precondition'));
  const metadata = f.primaryBucket.objects.get(photo).metadata;
  metadata[tokenKey] = 'replacement';
  await assert.rejects(send(f.intent('public'), f.context), denied('failed-precondition'));
  f.set(profilePath, { ...f.data(profilePath), profilePhotoUrl: f.photoUrl('replacement') });
  assert.deepEqual(await send(f.intent('public'), f.context), result('public'));
  assert.equal(f.patches.length, 0);
});

test('T2 missing audit timestamp is allowed, but invalid records and deletion reads are not', async () => {
  for (const change of [{ mediaHold: false }, { mediaUploadReservation: null }, { mediaUploadReservation: true },
    { privacy: null }, { seasons: [] }, { seasons: [null] }, { id: 'other' }]) {
    const f = fixture();
    f.set(profilePath, { ...f.data(profilePath), ...change });
    await assert.rejects(f.handler()(f.intent(), f.context), denied('failed-precondition'));
    assert.deepEqual([f.inventories.length, f.commits.length], [0, 0]);
  }
  for (const [marker, incomplete] of [['accountDeletionRequests', false], ['accountDeletionAudit', false],
    ['accountDiamondPrivateNoteAuthDeleteBarriers', false], ['accountDeletionRequests', true]]) {
    const f = fixture();
    let seen = false;
    f.hooks.read = (ref, snap) => {
      if (!ref.path.startsWith(marker + '/')) return snap;
      seen = true;
      return incomplete ? null : { ...snap, exists: true };
    };
    await assert.rejects(f.handler()(f.intent(), f.context), denied(incomplete ? 'unavailable' : 'failed-precondition'));
    assert.ok(seen);
    assert.deepEqual([f.inventories.length, f.commits.length], [0, 0]);
  }
  const f = fixture();
  const { privacy, updatedAt, ...legacy } = f.data(profilePath);
  f.set(profilePath, legacy);
  const foreign = { ...f.intent('public'), expectedVersion: f.intent('public', requestId, profilePath, 'other').expectedVersion };
  await assert.rejects(f.handler()(foreign, f.context), denied('aborted'));
  assert.deepEqual(await f.handler()({ ...f.intent('public'), requestId: requestId.toUpperCase() }, f.context), result('public'));
});

test('T1/T4 fresh Auth failure after claim cannot renew, patch or release', async () => {
  const f = fixture();
  f.hooks.list = (name, page) => {
    if (f.data(operationPath)?.phase === 'active') f.hooks.auth = () => ({ ...f.account, disabled: true });
    return page;
  };
  await assert.rejects(f.handler()(f.intent(), f.context), denied('permission-denied'));
  assert.equal(f.data(profilePath).mediaHold, true);
  assert.equal(f.data(operationPath).phase, 'active');
  assert.equal(f.commits.length, 2);
  assert.equal(f.patches.length, 0);
});

test('T3/T4 a zero-inventory crash before binding requires fresh private intent', async () => {
  const f = fixture();
  f.primaryBucket.objects.clear();
  f.imageBucket.objects.clear();
  const { profilePhotoUrl, updatedAt, ...saved } = f.data(profilePath);
  f.set(profilePath, saved);
  const input = f.intent();
  f.hooks.afterCommit = writes => { if (writes.some(([action, path]) => action === 'create' && path === operationPath)) throw fault(503); };
  await assert.rejects(f.handler()(input, f.context), denied('unavailable'));
  assert.equal(f.data(operationPath).phase, 'binding');
  assert.equal(f.data(operationPath).boundUpdateTime, undefined);
  f.expire();
  await assert.rejects(f.handler(false)(input, f.context), denied('aborted'));
  assert.deepEqual(await f.handler(false)(f.intent('private', secondId), f.context), result('private', secondId));
  assert.ok(!('mediaHold' in f.data(profilePath)));
  assert.equal(f.patches.length, 0);
});

test('T4 a renewal that returns at the old deadline does not dispatch', async () => {
  const f = fixture();
  let advanced = false;
  f.hooks.list = (_name, page) => {
    if (!advanced && f.data(operationPath)?.phase === 'active') { advanced = true; f.expire(1000); }
    return page;
  };
  f.hooks.afterCommit = writes => {
    if (writes.some(([action, path, patch]) => action === 'update' && path === operationPath &&
        Object.keys(patch).length === 1 && 'leaseExpiresAt' in patch)) f.expire(59000);
  };
  await assert.rejects(f.handler()(f.intent(), f.context), denied('aborted'));
  assert.equal(f.data(profilePath).mediaHold, true);
  assert.equal(f.data(operationPath).phase, 'active');
  assert.equal(f.patches.length, 0);
});

test('T6 ambiguous final rejection before acceptance leaves a live, unchanged hold', async () => {
  const f = fixture(), input = f.intent(), send = f.handler();
  let attempts = 0;
  f.hooks.beforeCommit = (writes, options) => {
    if (finalWrite(writes)) {
      attempts++;
      assert.equal(options.maxAttempts, 1);
      throw fault(10);
    }
  };
  await assert.rejects(send(input, f.context), denied('unavailable'));
  assert.equal(attempts, 1);
  assert.equal(f.patches.length, 2);
  assert.equal(f.data(operationPath).phase, 'active');
  assert.equal(f.data(profilePath).privacy, 'public');
  assert.equal(f.receiptPaths().length, 0);
  f.expire();
  delete f.hooks.beforeCommit;
  assert.deepEqual(await send(input, f.context), result('private'));
});

test('T7 out-of-order events, ambiguous matches and recreation do not witness replay', async () => {
  const f = fixture('private'), input = f.intent('public'), before = f.snap(profilePath);
  await f.handler()(input, f.context);
  const after = f.snap(profilePath), [receipt] = f.receiptPaths();
  const duplicate = receipt + '-duplicate';
  f.set(duplicate, f.data(receipt));
  await f.witness({ before, after });
  assert.equal(f.data(receipt).committedProfileUpdateTime, undefined);
  f.docs.delete(duplicate);
  f.set(profilePath, after.data());
  for (const event of [{ before: after, after: f.snap(profilePath) }, { before, after }]) await f.witness(event);
  assert.equal(f.data(receipt).committedProfileUpdateTime, undefined);
  f.set(profilePath, after.data(), true);
  await f.witness({ before, after });
  assert.equal(f.data(receipt).committedProfileUpdateTime, undefined);
  await assert.rejects(f.handler()(input, f.context), denied('aborted'));
});

test('T8 changed inventory and a field-preserving edit during finalization leave private untouched', async () => {
  const changed = fixture('private');
  let checks = 0;
  changed.hooks.list = (name, page) => {
    if (name === 'primary.test' && ++checks === 2) {
      const object = changed.primaryBucket.objects.get(photo);
      object.metageneration = '2';
      const copy = structuredClone(object);
      return [[{ name: photo, metadata: copy }], null, { kind: 'storage#objects', items: [copy] }];
    }
    return page;
  };
  await assert.rejects(changed.handler()(changed.intent('public'), changed.context), denied('aborted'));
  assert.deepEqual([changed.data(profilePath).privacy, changed.commits.length, changed.patches.length], ['private', 0, 0]);

  const edited = fixture('private'), input = edited.intent('public');
  edited.hooks.beforeCommit = writes => {
    if (finalWrite(writes)) edited.set(profilePath, { ...edited.data(profilePath), seasons: [{ games: 1 }] });
  };
  await assert.rejects(edited.handler()(input, edited.context), denied('unavailable'));
  assert.deepEqual([edited.data(profilePath).privacy, edited.data(profilePath).seasons[0].games, edited.commits.length],
    ['private', 1, 0]);
});

test('version reports precise Admin metadata for legacy finalized records without writes', async () => {
  const f = fixture();
  const { id, updatedAt, privacy, ...legacy } = f.data(profilePath);
  f.set(profilePath, { ...legacy, mediaUploadReservation: false });
  const read = createAthleteProfilePrivacyVersionHandler(f.deps);
  assert.deepEqual(await read({ profileId }, f.context), {
    profileId, privacy: 'private', expectedVersion: f.intent().expectedVersion
  });
  for (const fields of [{ privacy: null }, { mediaUploadReservation: true },
    { mediaUploadReservation: 0 }, { mediaHold: true }]) {
    f.set(profilePath, { ...legacy, ...fields });
    await assert.rejects(read({ profileId }, f.context), denied('failed-precondition'));
  }
  assert.deepEqual(f.headers.at(-1), ['Cache-Control', 'private, no-store, max-age=0']);
  assert.deepEqual([f.commits.length, f.inventories.length], [0, 0]);
});

test('version rechecks Auth after reads, fails closed on incomplete state and accepts a bound hold', async () => {
  const f = fixture(), input = f.intent();
  const read = createAthleteProfilePrivacyVersionHandler(f.deps);
  await assert.rejects(read({ profileId, extra: true }, f.context), denied('invalid-argument'));
  await assert.rejects(read({ profileId }), denied('unauthenticated'));
  const other = { ...f.context, auth: { ...f.context.auth, uid: 'unrelated' } };
  await assert.rejects(read({ profileId }, other), denied('permission-denied'));
  f.hooks.read = (ref, snapshot) => ref.path === operationPath ? {} : snapshot;
  await assert.rejects(read({ profileId }, f.context), denied('unavailable'));
  delete f.hooks.read;
  let checks = 0;
  f.hooks.auth = () => ({ ...f.account, disabled: ++checks > 1 });
  await assert.rejects(read({ profileId }, f.context), denied('permission-denied'));
  delete f.hooks.auth;
  f.hooks.beforePatch = () => { throw fault(503); };
  await assert.rejects(f.handler()(input, f.context), denied('unavailable'));
  assert.deepEqual(await read({ profileId }, f.context), {
    profileId, privacy: 'public', expectedVersion: f.intent().expectedVersion
  });
});

test('default-off registration never resolves storage for reads or fresh transitions', async () => {
  const f = fixture();
  const { registerAthleteProfilePrivacy } = require('../athlete-profile-privacy-callable.cjs');
  const registrations = {
    https: { HttpsError, onCall: fn => fn },
    runWith(options) {
      assert.deepEqual(options, { failurePolicy: true });
      return { firestore: { document(path) {
        assert.equal(path, 'athleteProfiles/{profileId}');
        return { onUpdate: fn => fn };
      } } };
    }
  };
  const handlers = registerAthleteProfilePrivacy(registrations, {
    ...f.deps, getBuckets: () => assert.fail('bucket resolution before classification')
  });
  assert.deepEqual(Object.keys(handlers).sort(), [
    'getAthleteProfilePrivacyVersion', 'updateAthleteProfilePrivacy', 'witnessAthleteProfilePrivacyCommit'
  ]);
  await handlers.getAthleteProfilePrivacyVersion({ profileId }, f.context);
  for (const target of ['public', 'private']) {
    for (const stored of ['public', 'private']) {
      f.set(profilePath, { ...f.data(profilePath), privacy: stored });
      await assert.rejects(handlers.updateAthleteProfilePrivacy(f.intent(target), f.context), denied('failed-precondition'));
    }
  }
  await assert.rejects(handlers.updateAthleteProfilePrivacy({ ...f.intent(), enabled: true }, f.context), denied('invalid-argument'));
  assert.deepEqual([f.commits.length, f.inventories.length], [0, 0]);
});

test('staged exports register only the default-off feature and the witness', () => {
  const { readFileSync } = require('node:fs');
  const entry = readFileSync(require.resolve('../index.js'), 'utf8');
  assert.match(entry, /const ATHLETE_PROFILE_PRIVACY_REGISTERED = false;/);
  const wiring = entry.slice(entry.indexOf('const ATHLETE_PROFILE_PRIVACY_ENABLED'), entry.indexOf('exports.witnessAthleteProfilePrivacyCommit') + 140);
  assert.match(wiring, /const ATHLETE_PROFILE_PRIVACY_ENABLED = false;/);
  assert.match(wiring, /enabled: ATHLETE_PROFILE_PRIVACY_ENABLED\b/);
  assert.match(wiring, /getBuckets: \(\) => \(\{/);
  assert.doesNotMatch(wiring, /process\.env\.(?:ATHLETE_PROFILE_PRIVACY|.*ENABLED)|fixture|\.\/test\//i);
  for (const name of ['getAthleteProfilePrivacyVersion', 'updateAthleteProfilePrivacy', 'witnessAthleteProfilePrivacyCommit']) {
    assert.ok(wiring.includes('exports.' + name + ' = athletePrivacyFunctions.' + name));
  }
  for (const path of ['../athlete-profile-privacy-callable.cjs', '../athlete-profile-privacy-core.cjs']) {
    const source = readFileSync(require.resolve(path), 'utf8');
    assert.doesNotMatch(source, /require\([^)]*(?:fixture|\.\/test\/)/i);
  }
});

test('the activation handoff separates local editor evidence from installed proof', () => {
  const { readFileSync } = require('node:fs');
  const doc = readFileSync(require.resolve('../../docs/security/athlete-profile-privacy-server.md'), 'utf8');
  for (const editor of ['Static builder', 'React app source']) {
    assert.match(doc, new RegExp('^\\| ' + editor + '.*(?:cleanup|deleted)', 'm'));
  }
  for (const platform of ['iOS', 'Android']) {
    assert.match(doc, new RegExp('^\\| ' + platform +
      ' \\| `ai\\.allplays\\.lite`, source default only.* \\| NOT TESTED; supported inventory unknown \\| BLOCKED \\|$', 'm'));
  }
  assert.match(doc, /Installed builds and activation checklist \(#6189\)/);
});
