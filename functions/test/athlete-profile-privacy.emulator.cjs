'use strict';

const assert = require('node:assert/strict');
const { before, test } = require('node:test');
const { randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { stripTypeScriptTypes } = require('node:module');
const { bucketNames, projectId, host, ports, isolatedAdmin, removeSeasonFixtures, canonicalUrl, loopbackUrl } = require('./athlete-profile-privacy-local.cjs');
const adminApp = isolatedAdmin();
const db = adminApp.firestore();
const { initializeApp, deleteApp } = require('firebase/app');
const { getAuth, connectAuthEmulator, signInWithEmailAndPassword } = require('firebase/auth');
const { getFunctions, connectFunctionsEmulator, httpsCallable } = require('firebase/functions');
const fs = require('firebase/firestore');
const st = require('firebase/storage');
fs.setLogLevel('error');

before(async () => {
  const response = await fetch('http://' + host + ':4502/emulators');
  assert.equal(response.ok, true);
  const running = await response.json();
  for (const [service, port] of Object.entries(ports)) {
    assert.equal(running[service]?.host, host);
    assert.equal(running[service]?.port, port);
  }
});

function setup(t) {
  const identities = [], apps = [], docs = [], objects = [], ownedProfiles = [];
  t.after(async () => {
    await Promise.all(apps.map(deleteApp));
    for (const file of objects) await file.delete({ ignoreNotFound: true });
    // The entire demo backend is disposable. Delete only this case's refs.
    for (const [doc, uid, created] of ownedProfiles) await db.runTransaction(async tx => {
      const current = await tx.get(doc);
      if (current.exists && current.data().parentUserId === uid && current.createTime.isEqual(created)) tx.delete(doc);
    });
    for (const doc of docs.reverse()) await doc.delete();
    for (const uid of identities) await adminApp.auth().deleteUser(uid);
  });
  const ref = path => {
    const doc = db.doc(path);
    docs.push(doc);
    return doc;
  };
  async function client(options) {
    const uid = randomUUID();
    const app = initializeApp({ projectId, apiKey: 'local-only', appId: 'local-only' }, uid);
    apps.push(app);
    const auth = getAuth(app), firestore = fs.getFirestore(app), fn = getFunctions(app);
    connectAuthEmulator(auth, 'http://' + host + ':' + ports.auth, { disableWarnings: true });
    fs.connectFirestoreEmulator(firestore, host, ports.firestore);
    connectFunctionsEmulator(fn, host, ports.functions);
    const storage = bucketNames.map(bucket => {
      const service = st.getStorage(app, 'gs://' + bucket);
      st.connectStorageEmulator(service, host, ports.storage);
      return service;
    });
    if (options) {
      const email = uid + '@fixture.invalid', password = 'fixture-only';
      await adminApp.auth().createUser({ uid, email, password, emailVerified: true, ...options });
      identities.push(uid);
      await signInWithEmailAndPassword(auth, email, password);
    }
    return { uid, auth, firestore, storage, async signInAs(target) {
      await signInWithEmailAndPassword(auth, target.uid + '@fixture.invalid', 'fixture-only');
    }, async call(name, payload) {
      return (await httpsCallable(fn, name, { timeout: 30000 })(payload)).data;
    } };
  }
  async function profile(parent, fields = {}) {
    const id = randomUUID(), row = ref('athleteProfiles/' + id);
    await row.create({ parentUserId: parent.uid, athlete: {}, seasons: [{ games: 0 }], privacy: 'public', ...fields });
    return row;
  }
  async function upload(actor, profile, index, name, bytes) {
    const path = 'athlete-profile-media/' + actor.uid + '/' + profile.id + '/' + name;
    const file = adminApp.storage().bucket(bucketNames[index]).file(path);
    objects.push(file);
    const object = st.ref(actor.storage[index], path);
    await st.uploadBytes(object, bytes, {
      contentType: name.endsWith('.png') ? 'image/png' : 'video/mp4', customMetadata: { control: 'untouched' }
    });
    return { path, file, object, url: canonicalUrl(await st.getDownloadURL(object)), bytes };
  }
  return { ref, client, profile, upload, ownedProfile: (...entry) => ownedProfiles.push(entry) };
}

const version = (actor, profile) => actor.call('getAthleteProfilePrivacyVersion', { profileId: profile.id });
const transition = (actor, input, name = 'updateAthleteProfilePrivacy') => actor.call(name, input);
const intent = (profile, privacy, expectedVersion) => ({ profileId: profile.id, requestId: randomUUID(), privacy, expectedVersion });
const denied = code => ({ code: 'functions/' + code });
const stamp = t => ({ seconds: t.seconds, nanoseconds: t.nanoseconds });
const operation = row => db.doc('athleteProfilePrivacyOperations/' + row.id);
const receipts = row => db.collection('athleteProfilePrivacyReceipts').where('profileId', '==', row.id);
const short = { timeout: 90000 };

async function eventual(read) {
  const until = Date.now() + 10000;
  do {
    const result = await read();
    if (result) return result;
    await new Promise(resolve => setTimeout(resolve, 150));
  } while (Date.now() < until);
  assert.fail('Expected emulator event did not settle');
}

test('T1–T2 real callable contract, privacy-safe failure envelopes and owner-only version', short, async t => {
  const world = setup(t), owner = await world.client({}), guest = await world.client();
  const unrelated = await world.client({}), unverified = await world.client({ emailVerified: false });
  const row = await world.profile(owner, { mediaUploadReservation: false });
  const snap = await row.get(), current = await version(owner, row);
  assert.deepEqual(current, { profileId: row.id, privacy: 'public', expectedVersion: {
    updateTime: stamp(snap.updateTime), createTime: stamp(snap.createTime), scope: current.expectedVersion.scope
  } });
  assert.match(current.expectedVersion.scope, /^[a-f0-9]{64}$/);
  const input = intent(row, 'private', current.expectedVersion);
  for (const [actor, code] of [[guest, 'unauthenticated'], [unrelated, 'permission-denied'], [unverified, 'permission-denied']]) {
    await assert.rejects(version(actor, row), denied(code));
    await assert.rejects(transition(actor, input), denied(code));
  }
  for (const privacy of ['private', 'public']) {
    await assert.rejects(transition(owner, { ...input, privacy }), denied('failed-precondition'));
  }
  await assert.rejects(transition(owner, { ...input, enabled: true }), denied('invalid-argument'));
  const token = await owner.auth.currentUser.getIdToken();
  const response = await fetch('http://' + host + ':' + ports.functions + '/' + projectId +
    '/us-central1/getAthleteProfilePrivacyVersion', {
    method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ data: { profileId: row.id, extra: true } })
  });
  assert.equal(response.status, 400);
  assert.equal(response.headers.get('cache-control'), 'private, no-store, max-age=0');
  assert.deepEqual(await response.json(), {
    error: { status: 'INVALID_ARGUMENT', message: 'Invalid privacy request.' }
  });
  assert.ok((await row.get()).updateTime.isEqual(snap.updateTime));
  assert.equal((await operation(row).get()).exists, false);
  assert.equal((await receipts(row).get()).size, 0);
  for (const patch of [{ privacy: null }, { mediaUploadReservation: true }, { mediaUploadReservation: 0 }, { mediaHold: true }]) {
    await row.set({ ...snap.data(), ...patch });
    await assert.rejects(version(owner, row), denied('failed-precondition'));
  }
  await row.set({ parentUserId: owner.uid, athlete: {}, seasons: [{ games: 0 }] });
  assert.equal((await version(owner, row)).privacy, 'private');
  await world.ref('accountDeletionRequests/' + owner.uid).create({ status: 'queued' });
  await assert.rejects(version(owner, row), denied('failed-precondition'));
});

async function assertScopedMediaAccess(owner, nonowners, fixtures, { held = false } = {}) {
  for (const { index, media } of fixtures) {
    const ownerObject = st.ref(owner.storage[index], media.path);
    assert.deepEqual(new Uint8Array(await st.getBytes(ownerObject)), media.bytes);
    assert.equal((await st.getMetadata(ownerObject)).fullPath === media.path, true);
    for (const actor of nonowners) {
      const object = st.ref(actor.storage[index], media.path);
      await assert.rejects(st.getBytes(object), { code: 'storage/unauthorized' });
      await assert.rejects(st.getMetadata(object), { code: 'storage/unauthorized' });
    }
    if (held) await assert.rejects(st.deleteObject(ownerObject), { code: 'storage/unauthorized' });
  }
}

test('T3–T4/T6 both buckets: fail-closed adapter, private recovery, version witness and real deletion', short, async t => {
  const world = setup(t), owner = await world.client({}), guest = await world.client();
  const other = await world.client({}), row = await world.profile(owner), control = await world.profile(owner);
  const photo = await world.upload(owner, row, 0, 'photo.png', Uint8Array.of(1, 2, 3));
  const clip = await world.upload(owner, row, 1, 'clip.mp4', Uint8Array.of(4, 5, 6));
  const sibling = await world.upload(owner, control, 0, 'photo.png', Uint8Array.of(7, 8, 9));
  const removed = await world.upload(owner, row, 1, 'removed.mp4', Uint8Array.of(10, 11, 12));
  const fixtures = [{ index: 0, media: photo }, { index: 1, media: clip }, { index: 1, media: removed }];
  const [siblingBefore] = await sibling.file.getMetadata();
  const key = 'firebaseStorageDownloadTokens';
  await row.update({
    profilePhotoUrl: photo.url, profilePhotoPath: 'primary://' + photo.path,
    clips: [clip, removed].map(media => ({ url: media.url, storagePath: media.path, source: 'upload' }))
  });
  await fs.updateDoc(fs.doc(owner.firestore, row.path), {
    clips: [{ url: clip.url, storagePath: clip.path, source: 'upload' }]
  });
  for (const { media } of fixtures) assert.equal((await fetch(loopbackUrl(media.url))).ok, true);
  const privateIntent = intent(row, 'private', (await version(owner, row)).expectedVersion);
  await assert.rejects(transition(owner, privateIntent, 'startUnmodifiedFixture'), denied('unavailable'));
  assert.equal((await operation(row).get()).data()?.phase, 'retryable');
  const held = (await row.get()).data();
  assert.equal(held.mediaHold, true);
  assert.equal(held.privacy, 'public');
  assert.equal(held.profilePhotoUrl === photo.url, true);
  assert.equal((await receipts(row).get()).size, 0);
  assert.equal((await version(owner, row)).privacy, 'public');
  for (const actor of [owner, other]) {
    await assert.rejects(fs.getDocFromServer(fs.doc(actor.firestore, operation(row).path)), { code: 'permission-denied' });
  }
  await assertScopedMediaAccess(owner, [guest, other], fixtures, { held: true });
  const [partial] = await photo.file.getMetadata();
  assert.equal(partial.metadata[key].split(',').length, 2);
  const olds = [photo.url, clip.url, removed.url];
  for (const token of partial.metadata[key].split(',')) {
    const url = new URL(photo.url);
    url.searchParams.set('token', token);
    olds.push(url.href);
  }
  await assert.rejects(transition(other, privateIntent, 'recoverFixture'), denied('permission-denied'));
  const fault = world.ref('privacyTestGates/' + row.id);
  await fault.create({ failSecondary: true });
  await assert.rejects(transition(owner, privateIntent, 'recoverFixture'), denied('unavailable'));
  assert.equal((await row.get()).data().mediaHold, true);
  assert.equal((await operation(row).get()).data()?.phase, 'retryable');
  assert.equal((await receipts(row).get()).size, 0);
  const [rotatedFirst] = await photo.file.getMetadata();
  const previousPartial = new URL(photo.url);
  previousPartial.searchParams.set('token', rotatedFirst.metadata[key]);
  olds.push(previousPartial.href);
  await fault.update({ failSecondary: false });
  const response = await transition(owner, privateIntent, 'recoverFixture');
  assert.deepEqual(response, { profileId: row.id, requestId: privateIntent.requestId, privacy: 'private' });
  const committed = await row.get();
  assert.equal(Object.hasOwn(committed.data(), 'mediaHold'), false);
  assert.equal((await operation(row).get()).exists, false);
  const receipt = await eventual(async () => (await receipts(row).get()).docs[0]?.data()?.committedProfileUpdateTime);
  assert.deepEqual(stamp(receipt), stamp(committed.updateTime));
  assert.deepEqual(await transition(owner, privateIntent), response);
  const assertOldLinksDenied = async () => {
    for (const url of olds) assert.equal((await fetch(loopbackUrl(url))).ok, false);
  };
  await assertOldLinksDenied();
  await assertScopedMediaAccess(owner, [guest, other], fixtures);
  for (const [url, media] of [[committed.data().profilePhotoUrl, photo], [committed.data().clips[0].url, clip]]) {
    const reply = await fetch(loopbackUrl(url));
    assert.equal(reply.ok, true);
    assert.deepEqual(new Uint8Array(await reply.arrayBuffer()), media.bytes);
    const [metadata] = await media.file.getMetadata();
    assert.equal(metadata.metadata.control, 'untouched');
    assert.equal(metadata.metadata[key].split(',').length, 1);
    assert.deepEqual(new Uint8Array(await st.getBytes(media.object)), media.bytes);
  }
  assert.deepEqual((await sibling.file.getMetadata())[0], siblingBefore);
  const publicRows = fs.query(fs.collection(other.firestore, 'athleteProfiles'),
    fs.where('parentUserId', '==', owner.uid), fs.where('privacy', '==', 'public'));
  assert.deepEqual((await fs.getDocsFromServer(publicRows)).docs.map(s => s.id), [control.id]);
  const social = readFileSync(require.resolve('../../apps/app/src/lib/socialService.ts'), 'utf8');
  const native = new Function('isNativeRuntime', 'nativeFirestoreRequest', 'decodeNativeFirestoreDocument',
    stripTypeScriptTypes(social.slice(social.indexOf('async function loadPublicAthleteProfileDocuments('),
      social.indexOf('function collectPrivateProfileTeamIds('))) + '\nreturn loadPublicAthleteProfileDocuments;')(
    () => true, async (path, options) => {
      assert.equal(path, ':runQuery');
      const auth = await other.auth.currentUser.getIdToken();
      const endpoint = 'http://' + host + ':' + ports.firestore + '/v1/projects/' + projectId + '/databases/(default)/documents' + path;
      const response = await fetch(endpoint, { ...options,
        headers: { Authorization: 'Bearer ' + auth, 'Content-Type': 'application/json' } });
      assert.equal(response.ok, true);
      return response.json();
    }, document => document?.name?.split('/').at(-1));
  assert.deepEqual(await native(owner.uid), [control.id]);
  await fs.updateDoc(fs.doc(owner.firestore, row.path), {
    privacy: 'private', athlete: { name: 'Same-state edit' }, updatedAt: fs.serverTimestamp()
  });
  const edited = (await row.get()).data();
  assert.ok(edited.profilePhotoUrl === committed.data().profilePhotoUrl);
  assert.ok(edited.clips[0].url === committed.data().clips[0].url);
  assert.deepEqual((await fs.getDocsFromServer(publicRows)).docs.map(s => s.id), [control.id]);
  assert.deepEqual(await native(owner.uid), [control.id]);
  await assertOldLinksDenied();
  await assertScopedMediaAccess(owner, [guest, other], fixtures);

  const publish = intent(row, 'public', (await version(owner, row)).expectedVersion);
  await assert.rejects(transition(owner, publish), denied('failed-precondition'));
  assert.equal((await transition(owner, publish, 'startFixture')).privacy, 'public');
  const published = (await row.get()).data();
  assert.ok(published.profilePhotoUrl === committed.data().profilePhotoUrl);
  assert.ok(published.clips[0].url === committed.data().clips[0].url);
  await fs.deleteDoc(fs.doc(owner.firestore, row.path));
  await eventual(async () => (await receipts(row).get()).empty);
  assert.equal((await control.get()).exists, true);
});

test('T6 held deletion and same-ID recreation survive old event delivery', short, async t => {
  const world = setup(t), owner = await world.client({});
  const row = await world.profile(owner, { privacy: 'private' }), control = await world.profile(owner);
  const original = await row.get(), untouched = await control.get();
  const controls = world.ref('privacyTestGates/' + row.id);
  await controls.create({ captureWitness: true, repeatCleanup: true });
  try {
    const publish = intent(row, 'public', (await version(owner, row)).expectedVersion);
    await transition(owner, publish, 'startFixture');
    await eventual(async () => (await controls.get()).data()?.deferredWitness);
    const media = await world.upload(owner, row, 0, 'photo.png', Uint8Array.of(1, 2));
    await fs.updateDoc(fs.doc(owner.firestore, row.path), {
      profilePhotoUrl: media.url, profilePhotoPath: 'primary://' + media.path
    });
    const interrupted = intent(row, 'private', (await version(owner, row)).expectedVersion);
    await assert.rejects(transition(owner, interrupted, 'startUnmodifiedFixture'), denied('unavailable'));
    assert.equal((await operation(row).get()).data()?.phase, 'retryable');
    assert.equal((await row.get()).data().mediaHold, true);
    const clientRow = fs.doc(owner.firestore, row.path);
    await fs.deleteDoc(clientRow);
    await eventual(async () => (await controls.get()).data()?.cleanupDone);
    assert.equal((await operation(row).get()).exists, false);
    assert.equal((await receipts(row).get()).size, 0);

    await fs.setDoc(clientRow, { ...original.data(), athlete: { name: 'Recreated' } });
    const recreated = await row.get();
    assert.ok(!recreated.createTime.isEqual(original.createTime));
    await assert.rejects(transition(owner, interrupted, 'recoverFixture'), denied('aborted'));
    await controls.update({ releaseCleanup: true });
    await eventual(async () => (await controls.get()).data()?.duplicateDone);
    assert.ok((await row.get()).updateTime.isEqual(recreated.updateTime));
    assert.ok((await control.get()).updateTime.isEqual(untouched.updateTime));
    assert.equal((await operation(row).get()).exists, false);
    assert.equal((await receipts(row).get()).size, 0);
  } finally {
    await controls.update({ releaseCleanup: true, repeatCleanup: false });
  }
});

test('T5 real final Commit loses acknowledgement in both directions; only the genuine current event confirms', short, async t => {
  const world = setup(t), owner = await world.client({});
  for (const target of ['private', 'public']) {
    const row = await world.profile(owner, {
      privacy: target === 'private' ? 'public' : 'private',
      bio: { achievements: 'a'.repeat(target === 'private' ? 220000 : 400000) }
    });
    const gate = world.ref('privacyTestGates/' + row.id);
    await gate.create({ holdWitness: true, release: false });
    const change = intent(row, target, (await version(owner, row)).expectedVersion);
    await assert.rejects(transition(owner, change, 'loseCommitFixture'), denied('unavailable'));
    const event = await eventual(async () => {
      const data = (await gate.get()).data();
      return data?.after && data;
    });
    assert.equal(event.accepted, 1);
    assert.ok(event.sends >= 1);
    assert.ok(event.eventBytes > 400000);
    const committed = await row.get();
    assert.equal(committed.data().privacy, target);
    const rows = await receipts(row).get();
    assert.equal(rows.size, 1);
    assert.ok(event.sends <= 2, 'unexpected SDK Commit resend count');
    const pending = rows.docs[0];
    assert.deepEqual(event.before, stamp(pending.data().priorUpdateTime));
    assert.deepEqual(event.after, stamp(committed.updateTime));
    assert.equal(Object.hasOwn(pending.data(), 'committedProfileUpdateTime'), false);
    await assert.rejects(transition(owner, change), denied('unavailable'));
    await gate.update({ release: true });
    const proof = await eventual(async () => (await pending.ref.get()).data()?.committedProfileUpdateTime);
    assert.deepEqual(stamp(proof), stamp(committed.updateTime));
    const output = await transition(owner, change);
    assert.deepEqual(output, { profileId: row.id, privacy: target, requestId: change.requestId });
    assert.ok((await row.get()).updateTime.isEqual(committed.updateTime));
    await fs.updateDoc(fs.doc(owner.firestore, row.path), { privacy: target, updatedAt: fs.serverTimestamp() });
    assert.ok(!(await row.get()).updateTime.isEqual(committed.updateTime));
    await assert.rejects(transition(owner, change), denied('aborted'));
    assert.equal((await receipts(row).get()).size, 1);
    await fs.deleteDoc(fs.doc(owner.firestore, row.path));
    await eventual(async () => (await receipts(row).get()).empty);
  }
});

function uiMedia(profile, editor) {
  const src = filename => readFileSync(require.resolve('../../' + filename), 'utf8');
  const slice = (text, first, last) => text.slice(text.indexOf(first), text.indexOf(last));
  const builder = slice(src('athlete-profile-builder.html'), 'function hydrateProfileState(', 'async function loadBuilder(');
  const publicMedia = slice(src('athlete-profile.html'), 'function renderClipMedia(', 'function renderClips(');
  const normalize = url => typeof url === 'string' && url.startsWith('https:') ? url : null;
  const render = new Function('normalizeAthleteProfileClipUrl', 'escapeHtml', publicMedia + '\nreturn renderClipMedia;')(
    normalize, text => String(text).replaceAll('&', '&amp;'));
  if (editor === 'builder') {
    return new Function('profile', 'render', `
      let currentProfile, profilePhotoState, pendingProfilePhotoFile, pendingClipFiles, linkedProfilePhotoUrl;
      const releaseProfilePhotoPreview = () => {}, renderProfilePhoto = () => {}, clearClipList = () => {},
        ensureClipPlaceholder = () => {}, renderGameClipList = () => {};
      const fragments = [], renderClipCard = clip => fragments.push(render(clip));
      ${builder}
      hydrateProfileState(profile);
      return { photo: profilePhotoState?.url ?? linkedProfilePhotoUrl, fragments };`)(profile, render);
  }
  const player = src('apps/app/src/pages/PlayerDetail.tsx');
  const headshot = slice(player, 'const persistedPrivacy = existing?', 'const headshotLabel = headshotFile');
  const share = slice(player, 'const normalizedShareUrl = String(data.athleteProfile.shareUrl', 'const canPreviewPublishedPublicProfile');
  const apps = slice(player, 'function getPersistedPublicProfileUrl(', 'function createAthleteProfileClipId(');
  return new Function('profile', 'render', 'isPersistedPublicProfileReady', 'getPersistedPublicProfileUrl',
    'hasPersistedPrivateProfileShareUrl', `
    const existing = profile, data = { player: {}, athleteProfile: { shareUrl: 'https://example.invalid/share' } },
      privacy = profile.privacy, headshotFile = null, resetHeadshot = false, saving = false, hasUnsavedPublishChanges = false;
    const useMemo = f => f();
    ${headshot}
    ${share}
    return { photo: headshotPreviewUrl, fragments: profile.clips.map(render), share: persistedPublicProfileReady };`)(
      profile, render, ...new Function(stripTypeScriptTypes(apps).replace(/^export /gm, '')
        + '\nreturn [isPersistedPublicProfileReady, getPersistedPublicProfileUrl, hasPersistedPrivateProfileShareUrl];')());
}

// Attach settlement handling before waiting for a gate: early rejection must
// fail the test immediately rather than strand it until the runner timeout.
function pausedOperation(action) {
  const entered = Promise.withResolvers(), released = Promise.withResolvers();
  const settled = Promise.resolve().then(() => action(async () => {
    entered.resolve();
    await released.promise;
  })).then(value => ({ ok: true, value }), error => ({ ok: false, error }));
  return {
    release: released.resolve,
    settled,
    wait: () => Promise.race([
      entered.promise,
      settled.then(() => { throw new Error('Editor operation settled before reaching its test gate'); })
    ])
  };
}

for (const editor of ['builder', 'app']) {
  for (const switched of [false, true]) test('T7–T8 ' + editor + (switched
    ? ' delayed SDK read and save reject after account/profile switch'
    : ' SDK editor create, interrupted rotation, fresh reopen and same-state edit'), short, async t => {
    const world = setup(t), owner = await world.client({}), visitor = await world.client();
    const { bindAthleteSdkWriters } = await import('../../tests/support/athlete-profile-sdk-writer.js');
    const link = { teamId: randomUUID(), playerId: randomUUID() };
    const user = { uid: owner.uid, parentOf: [link], parentPlayerKeys: [link.teamId + '::' + link.playerId] };
    const team = 'teams/' + link.teamId;
    await world.ref(team).create({ ownerId: owner.uid });
    await world.ref(team + '/players/' + link.playerId).create({ name: 'Synthetic' });
    await world.ref('users/' + owner.uid).create({ parentOf: user.parentOf, parentPlayerKeys: user.parentPlayerKeys });
    const draft = { privacy: 'public', athlete: { name: 'Synthetic' }, bio: {}, clips: [], selectedSeasonKeys: user.parentPlayerKeys };
    const photo = new File([Uint8Array.of(1, 3, 5)], 'photo.png', { type: 'image/png' });
    const clip = new File([Uint8Array.of(2, 4, 6)], 'clip.mp4', { type: 'video/mp4' });
    const writer = bindAthleteSdkWriters({
      context: { firestore: () => owner.firestore, storage: () => owner.storage[0] },
      uid: owner.uid, firestore: fs, firebaseStorage: st, translateDownloadUrl: canonicalUrl, imageStorage: owner.storage[1]
    });
    const submit = async (draft, profileId, pending, sdk = writer) => {
      if (editor === 'app') return (await sdk.saveParentAthleteProfileDraft({
        user, ...link, profileId, draft,
        ...(pending ? { profilePhotoFile: photo, highlightClipUploads: [{ id: 'fixture-clip', file: clip }] } : {})
      })).profile;
      if (pending) {
        await sdk.reserveAthleteProfileMediaOwnership(owner.uid, profileId, { isNewProfile: true });
        const image = await sdk.uploadAthleteProfileMedia(owner.uid, profileId, photo, { kind: 'profile-photo' });
        const video = await sdk.uploadAthleteProfileMedia(owner.uid, profileId, clip, { kind: 'clip' });
        draft = { ...draft, profilePhoto: image, clips: [{ ...video, id: 'fixture-clip', source: 'upload' }] };
      }
      return sdk.saveAthleteProfile(owner.uid, draft, { profileId, isNewProfile: pending });
    };
    const saved = await submit(draft, editor === 'builder' ? randomUUID() : undefined, true);
    const row = db.doc('athleteProfiles/' + saved.id);
    t.after(async () => {
      for (const path of [saved.profilePhotoPath, saved.clips[0].storagePath]) {
        assert.ok(path.startsWith('primary://athlete-profile-media/' + owner.uid + '/' + row.id + '/'));
        await adminApp.storage().bucket(bucketNames[0]).file(path.slice('primary://'.length)).delete({ ignoreNotFound: true });
      }
    });
    const snap = await row.get();
    world.ownedProfile(row, owner.uid, snap.createTime);
    assert.equal(snap.data().seasons[0].gamesPlayed, 0);
    assert.equal(Object.hasOwn(snap.data(), 'mediaUploadReservation'), false);
    assert.equal(snap.data().clips[0].storagePath === saved.clips[0].storagePath, true);
    const reads = pausedOperation(pause => bindAthleteSdkWriters({
      context: { firestore: () => owner.firestore, storage: () => owner.storage[0] },
      uid: owner.uid, firestore: fs, firebaseStorage: st,
      afterRead: async ref => {
        if (ref.path !== row.path) return;
        await pause();
        if (switched) throw new Error('Synthetic late read rejection');
      }
    }).getAthleteProfile(row.id));
    let writes;
    try {
      await reads.wait();
      const heldPublicRead = (await fs.getDocFromServer(fs.doc(visitor.firestore, row.path))).data();
      const oldDraft = {
        ...draft, profilePhoto: {
          url: saved.profilePhotoUrl, storagePath: saved.profilePhotoPath, mimeType: saved.profilePhotoMimeType
        }, clips: saved.clips
      };
      writes = pausedOperation(pause => submit(oldDraft, row.id, false, bindAthleteSdkWriters({
        context: { firestore: () => owner.firestore, storage: () => owner.storage[0] },
        uid: owner.uid, firestore: fs, firebaseStorage: st,
        beforeSet: ref => ref.path === row.path ? pause() : undefined
      })));
      await writes.wait();
      const input = intent(row, 'private', (await version(owner, row)).expectedVersion);
      await assert.rejects(transition(owner, input, 'startUnmodifiedFixture'), denied('unavailable'));
      await transition(owner, input, 'recoverFixture');
      if (!switched) reads.release();
      const before = await version(owner, row);
      const fresh = await writer.getAthleteProfile(row.id);
      const reopened = await fs.getDocFromServer(fs.doc(owner.firestore, row.path));
      assert.equal(reopened.metadata.hasPendingWrites, false);
      assert.equal(reopened.metadata.fromCache, false);
      assert.deepEqual(await version(owner, row), before);
      assert.deepEqual(before.expectedVersion.updateTime, stamp((await row.get()).updateTime));
      assert.equal(fresh.privacy, 'private');
      const displayed = uiMedia(fresh, editor);
      assert.ok(displayed.photo === fresh.profilePhotoUrl);
      assert.ok(displayed.fragments[0].includes(fresh.clips[0].url.replaceAll('&', '&amp;')));
      if (editor === 'app') assert.equal(displayed.share, false);
      const capturedReads = [heldPublicRead];
      if (!switched) {
        const outcome = await reads.settled;
        assert.equal(outcome.ok, true);
        capturedReads.push(outcome.value);
      }
      for (const captured of capturedReads) {
        assert.equal(captured.privacy, 'public');
        const staleUi = uiMedia(captured, editor);
        assert.ok(staleUi.photo === captured.profilePhotoUrl);
        assert.ok(staleUi.fragments[0].includes(captured.clips[0].url.replaceAll('&', '&amp;')));
        assert.equal((await fetch(loopbackUrl(captured.profilePhotoUrl))).ok, false);
        assert.equal((await fetch(loopbackUrl(captured.clips[0].url))).ok, false);
      }
      await assert.rejects(fs.getDocFromServer(fs.doc(visitor.firestore, row.path)), { code: 'permission-denied' });
      await submit({
        ...draft, privacy: fresh.privacy, profilePhoto: {
          url: fresh.profilePhotoUrl, storagePath: fresh.profilePhotoPath, mimeType: fresh.profilePhotoMimeType
        }, clips: fresh.clips
      }, row.id, false);
      const edited = (await row.get()).data();
      assert.equal(edited.profilePhotoPath === fresh.profilePhotoPath, true);
      assert.equal(edited.profilePhotoUrl === fresh.profilePhotoUrl, true);
      assert.equal(edited.clips[0].url === fresh.clips[0].url, true);
      assert.equal(edited.clips[0].storagePath === fresh.clips[0].storagePath, true);
      assert.equal(edited.privacy, 'private');
      assert.equal(edited.seasons[0].gamesPlayed, 0);
      assert.deepEqual((await writer.listAthleteProfilesForParent(owner.uid)).map(profile => profile.id), [row.id]);
      if (switched) {
        const next = await world.client({}), nextRow = await world.profile(next, { privacy: 'private' });
        const currentSnapshot = await nextRow.get(), priorEdit = await row.get();
        await owner.signInAs(next);
        const currentRef = fs.doc(owner.firestore, nextRow.path);
        const current = await fs.getDocFromServer(currentRef);
        assert.equal(current.data().parentUserId, next.uid);
        reads.release();
        writes.release();
        const [read, write] = await Promise.all([reads.settled, writes.settled]);
        assert.equal(read.error?.message, 'Synthetic late read rejection');
        assert.equal(write.error?.code, 'permission-denied');
        assert.ok((await fs.getDocFromServer(currentRef)).data().parentUserId === next.uid);
        assert.ok((await nextRow.get()).updateTime.isEqual(currentSnapshot.updateTime));
        await owner.signInAs(owner);
        const readback = await fs.getDocFromServer(fs.doc(owner.firestore, row.path));
        assert.equal(readback.data().privacy, 'private');
        assert.ok(readback.data().profilePhotoUrl === fresh.profilePhotoUrl);
        assert.ok(readback.data().clips[0].url === fresh.clips[0].url);
        assert.ok((await row.get()).updateTime.isEqual(priorEdit.updateTime));
      } else {
        // Existing stale direct saves still block activation; this is local evidence only.
        writes.release();
        assert.equal((await writes.settled).ok, true);
        const late = (await row.get()).data();
        assert.equal(late.privacy, 'public');
        assert.ok(late.profilePhotoUrl === saved.profilePhotoUrl);
        assert.ok(late.clips[0].url === saved.clips[0].url);
      }
    } finally {
      reads.release();
      writes?.release();
      await Promise.all([reads.settled, writes?.settled]);
    }
    await fs.deleteDoc(fs.doc(owner.firestore, row.path));
    await eventual(async () => (await receipts(row).get()).empty);
  });
}

test('T7 real projection finalizes and edits an SDK reservation; hold and account deletion also refuse replay', short, async t => {
  const { getAthleteProfileProjectionRequestHash } = require('../athlete-profile-projection-core.cjs');
  const records = seasonFixtures(t), world = setup(t), owner = await world.client({});
  const { bindAthleteSdkWriters } = await import('../../tests/support/athlete-profile-sdk-writer.js');
  const writer = bindAthleteSdkWriters({
    context: { firestore: () => owner.firestore, storage: () => owner.storage[0] },
    uid: owner.uid, firestore: fs, firebaseStorage: st
  });
  const row = world.ref('athleteProfiles/' + randomUUID());
  await writer.reserveAthleteProfileMediaOwnership(owner.uid, row.id, { isNewProfile: true });
  assert.equal((await row.get()).data().mediaUploadReservation, true);
  await assert.rejects(version(owner, row), denied('failed-precondition'));
  const teamId = randomUUID(), playerId = randomUUID();
  await records.create('users/' + owner.uid, {
    parentOf: [{ teamId, playerId }], parentTeamIds: [teamId], parentPlayerKeys: [teamId + '::' + playerId]
  });
  await records.create('teams/' + teamId, { ownerId: owner.uid });
  await records.create('teams/' + teamId + '/players/' + playerId, {});
  const data = {
    athlete: { name: 'Synthetic', headline: 'Initial' }, bio: {}, privacy: 'private',
    clips: [], gameClips: [], seasons: [{
      seasonKey: teamId + '::' + playerId, teamId, playerId, teamName: 'Fixture', playerName: 'Synthetic',
      playerPhotoUrl: null, gamesPlayed: 0, totalTimeMs: 0, statTotals: {}, gameClips: []
    }],
    careerSummary: { gamesPlayed: 0, totalMinutes: 0, statTotals: {}, statAverages: {} },
    profilePhotoUrl: null, profilePhotoPath: null, profilePhotoMimeType: null,
    profilePhotoSizeBytes: null, profilePhotoUploadedAtMs: null
  };
  const request = profile => ({
    profileId: row.id, mutationId: randomUUID(), profile,
    requestHash: getAthleteProfileProjectionRequestHash(row.id, profile)
  });
  const send = input => owner.call('saveAthleteProfileProjection', input);
  await send(request(data));
  const initial = await row.get();
  assert.equal(initial.data().privacy, 'private');
  assert.equal(Object.hasOwn(initial.data(), 'mediaUploadReservation'), false);
  assert.equal(initial.data().seasons[0].gamesPlayed, 0);
  const edit = request({ ...data, athlete: { ...data.athlete, headline: 'Edited' } });
  const outcome = await send(edit);
  assert.deepEqual(await send(edit), outcome);
  const edited = await row.get();
  assert.equal(edited.data().athlete.headline, 'Edited');
  assert.ok(initial.createTime.isEqual(edited.createTime));
  const blocking = world.ref(operation(row).path);
  await blocking.create({});
  await assert.rejects(send(edit), denied('failed-precondition'));
  await blocking.delete();
  await world.ref('accountDeletionRequests/' + owner.uid).create({ status: 'queued' });
  await assert.rejects(send(edit), denied('failed-precondition'));
  assert.ok((await row.get()).updateTime.isEqual(edited.updateTime));
});

function seasonFixtures(t) {
  const owned = new Map(), pending = new Set(), uploads = new Map();
  t.after(async () => {
    await Promise.allSettled([...pending]);
    for (const [file, generation] of uploads) {
      try {
        const [current] = await file.getMetadata();
        // The emulator can ignore the request precondition. Do not target an observed replacement.
        if (current.generation === generation) await file.delete({ ifGenerationMatch: generation });
      } catch (error) {
        if (![404, 412].includes(Number(error.code))) throw error;
      }
    }
    await removeSeasonFixtures(db, owned);
  });
  return {
    async create(path, data) {
      const ref = db.doc(path);
      const { writeTime } = await ref.create(data);
      owned.set(path, { created: writeTime, version: writeTime });
      return ref;
    },
    async createMany(entries) {
      for (let i = 0; i < entries.length; i += 200) {
        const part = entries.slice(i, i + 200);
        const batch = db.batch();
        for (const [path, data] of part) batch.create(db.doc(path), data);
        const result = await batch.commit();
        part.forEach(([path], index) => {
          const { writeTime } = result[index];
          owned.set(path, { created: writeTime, version: writeTime });
        });
      }
    },
    async patch(ref, fields) {
      const record = owned.get(ref.path);
      record.version = (await ref.update(fields, { lastUpdateTime: record.version })).writeTime;
    },
    async remove(ref) {
      await ref.delete({ lastUpdateTime: owned.get(ref.path).version });
      owned.delete(ref.path);
    },
    async observe(ref, verify) {
      const snapshot = await ref.get();
      verify(snapshot);
      const previous = owned.get(ref.path);
      if (previous) assert.ok(snapshot.createTime.isEqual(previous.created), 'fixture was replaced');
      owned.set(ref.path, { created: snapshot.createTime, version: snapshot.updateTime });
      return snapshot;
    },
    observeUpload(path, generation) {
      assert.ok(generation);
      uploads.set(adminApp.storage().bucket(bucketNames[0]).file(path), generation);
    },
    async upload(actor, profile, filename) {
      const path = 'athlete-profile-media/' + actor.uid + '/' + profile.id + '/' + filename;
      const file = adminApp.storage().bucket(bucketNames[0]).file(path);
      const bytes = Buffer.from([1, 2, 3]);
      await assert.rejects(file.getMetadata(), { code: 404 });
      await file.save(bytes, { resumable: false, preconditionOpts: { ifGenerationMatch: 0 }, contentType: 'video/mp4' });
      const [meta] = await file.getMetadata();
      uploads.set(file, meta.generation);
      return { file, generation: meta.generation, path, bytes };
    },
    call(actor, endpoint, input) {
      const result = actor.call(endpoint, input);
      pending.add(result);
      result.then(() => pending.delete(result), () => pending.delete(result));
      return result;
    }
  };
}

const linkedKey = row => row.teamId + '::' + row.playerId;
const fixtureSeason = pair => ({ ...pair, seasonKey: linkedKey(pair), gamesPlayed: 0, gameClips: [] });
const seasonEditorPayload = (seasons, updates = {}) => ({
  athlete: { name: 'Synthetic', headline: 'Initial' }, bio: { position: '' }, privacy: 'private',
  seasons, clips: [], gameClips: seasons.flatMap(row => row.gameClips || []),
  careerSummary: { gamesPlayed: 0 }, profilePhotoUrl: null, profilePhotoPath: null,
  profilePhotoMimeType: null, profilePhotoSizeBytes: null, profilePhotoUploadedAtMs: null, ...updates
});
const optionsFor = (client, profile) => client.call('getAthleteSeasonOptions', profile ? { profileId: profile.id } : {});
const editRequest = (profile, seasons, baseline = null, updates) => ({
  profileId: profile.id, baseline, selection: seasons.map(({ teamId, playerId }) => ({ teamId, playerId })),
  profile: seasonEditorPayload(seasons, updates)
});
const { getAthleteProfileProjectionRequestHash, getAthleteProfileProjectionMutationRecord } =
  require('../athlete-profile-projection-core.cjs');
function projectionRequest(ref, profile) {
  return { profileId: ref.id, profile, mutationId: randomUUID(), requestHash: getAthleteProfileProjectionRequestHash(ref.id, profile) };
}
const seasonCode = reason => error => error.code === 'functions/failed-precondition' && error.details?.reason === reason;

test('Season T1/T2 real callable options and saves match team and player SDK read grants', short, async t => {
  const records = seasonFixtures(t), world = setup(t), owner = await world.client({});
  const guest = await world.client(), unrelated = await world.client({});
  const pair = { teamId: randomUUID(), playerId: randomUUID() };
  const team = await records.create('teams/' + pair.teamId, { ownerId: unrelated.uid });
  const player = await records.create(team.path + '/players/' + pair.playerId, {});
  const links = await records.create('users/' + owner.uid, { parentOf: [pair] });
  const saved = await records.create('athleteProfiles/' + randomUUID(), { ...seasonEditorPayload([fixtureSeason(pair)]), parentUserId: owner.uid });
  const unknown = db.doc('athleteProfiles/' + randomUUID());
  const read = ref => fs.getDocFromServer(fs.doc(owner.firestore, ref.path));
  for (const { indexes, setting, publicTeam, restricted, linked, manager, readable, playerReadable, available } of [
    { indexes: {}, readable: false, playerReadable: false },
    { indexes: { parentTeamIds: [pair.teamId], parentPlayerKeys: [linkedKey(pair)] }, readable: true, playerReadable: true, available: true },
    { indexes: { parentTeamIds: { [pair.teamId]: false }, parentPlayerKeys: { [linkedKey(pair)]: false } }, setting: false, readable: true, playerReadable: true, available: false },
    { indexes: { parentTeamIds: { [pair.teamId]: true }, parentPlayerKeys: { other: true } }, setting: true, readable: true, playerReadable: false },
    { indexes: { parentTeamIds: [pair.teamId] }, setting: null, publicTeam: true, readable: true, playerReadable: true, available: true },
    { indexes: { parentTeamIds: [pair.teamId] }, setting: 'false', publicTeam: true, restricted: true, readable: true, playerReadable: false },
    { indexes: { parentTeamIds: [pair.teamId] }, linked: false, readable: true, playerReadable: false },
    { indexes: {}, manager: true, restricted: true, readable: true, playerReadable: true, available: true }
  ]) {
    const target = db.doc('athleteProfiles/' + randomUUID());
    const newProfile = editRequest(target, [fixtureSeason(pair)]);
    await records.patch(team, { ownerId: manager ? owner.uid : unrelated.uid, isPublic: publicTeam === true,
      athleteProfilesEnabled: setting === undefined ? require('firebase-admin/firestore').FieldValue.delete() : setting });
    await records.patch(player, { medicalNotes: restricted ? null : require('firebase-admin/firestore').FieldValue.delete() });
    const field = require('firebase-admin/firestore').FieldValue;
    await records.patch(links, { parentOf: linked === false ? [{ teamId: pair.teamId, childId: pair.playerId }] : [pair],
      parentTeamIds: indexes.parentTeamIds ?? field.delete(), parentPlayerKeys: indexes.parentPlayerKeys ?? field.delete() });
    for (const [ref, permitted] of [[team, readable], [player, playerReadable]]) {
      if (permitted) assert.equal((await read(ref)).exists(), true);
      else await assert.rejects(read(ref), { code: 'permission-denied' });
    }
    const expected = linked === false ? [] : [{ ...pair, linked: true, retained: false,
      status: !readable ? 'unavailable' : setting === false ? 'off' : 'available' }];
    assert.deepEqual(await optionsFor(owner), { baseline: null, options: expected });
    if (available) {
      await records.call(owner, 'saveParentAthleteProfile', newProfile);
      await records.observe(target, snap => assert.deepEqual(snap.data().seasons, newProfile.profile.seasons));
    } else {
      await assert.rejects(records.call(owner, 'saveParentAthleteProfile', newProfile), linked === false
        ? denied('permission-denied') : seasonCode(readable && playerReadable ? 'season-off' : 'season-unavailable'));
      assert.equal((await target.get()).exists, false);
    }
  }
  for (const client of [guest, unrelated]) {
    await assert.rejects(optionsFor(client, saved), denied(client === guest ? 'unauthenticated' : 'permission-denied'));
    await assert.rejects(records.call(client, 'saveParentAthleteProfile', editRequest(saved, [fixtureSeason(pair)])),
      denied(client === guest ? 'unauthenticated' : 'permission-denied'));
  }
  await assert.rejects(optionsFor(owner, unknown), denied('permission-denied'));
  const opened = await optionsFor(owner, saved);
  assert.deepEqual(opened.baseline.selection, [pair]);
  assert.deepEqual(opened.options, [{ ...pair, linked: true, retained: true, status: 'available' }]);
});

async function demoLinkedTeam(records, teamFields = {}) {
  const pair = { teamId: randomUUID(), playerId: randomUUID() };
  const team = await records.create('teams/' + pair.teamId, { ownerId: randomUUID(), ...teamFields });
  const player = await records.create(team.path + '/players/' + pair.playerId, {});
  return { pair, team, player, season: fixtureSeason(pair) };
}
const relationshipFields = (...pairs) => ({
  parentOf: pairs, parentTeamIds: pairs.map(({ teamId }) => teamId), parentPlayerKeys: pairs.map(linkedKey)
});

test('Season T2/T4/T6 both SDK writers keep exact snapshots, clips and media across Off, edits and refusal', { timeout: 150000 }, async t => {
  const records = seasonFixtures(t), world = setup(t), owner = await world.client({}), guest = await world.client();
  const a = await demoLinkedTeam(records), b = await demoLinkedTeam(records);
  const links = await records.create('users/' + owner.uid, relationshipFields(a.pair, b.pair));
  const field = require('firebase-admin/firestore').FieldValue;
  for (const projection of [false, true]) {
    await records.patch(a.team, { athleteProfilesEnabled: false });
    const id = randomUUID();
    const compatibleReservation = { parentUserId: owner.uid, mediaUploadReservation: true, updatedAt: field.serverTimestamp() };
    const row = await records.create('athleteProfiles/' + id, projection
      ? compatibleReservation
      : { ...compatibleReservation, privacy: 'private', createdAt: field.serverTimestamp() });
    const reservation = await row.get();
    await assert.rejects(optionsFor(owner, row), denied('permission-denied'));
    const upload = await records.upload(owner, row, 'clip.mp4');
    const clips = Array.from({ length: 10 }, (_, i) => ({
      title: String(i), source: i === 0 ? 'upload' : 'external', mediaType: 'video',
      url: 'https://example.test/video/' + i, ...(i === 0 && { storagePath: upload.path })
    }));
    const make = (seasons, baseline, patch) => {
      const ordinary = editRequest(row, seasons, baseline, { clips, ...patch });
      return projection ? projectionRequest(row, ordinary.profile) : ordinary;
    };
    const receipt = request => db.doc(getAthleteProfileProjectionMutationRecord(request).path);
    const send = request => records.call(owner, projection ? 'saveAthleteProfileProjection' : 'saveParentAthleteProfile', request);
    const succeeded = async request => {
      const result = await send(request);
      if (projection) {
        assert.equal(result.profile.id, row.id);
        await records.observe(receipt(request), snap => assert.equal(snap.get('requestHash'), request.requestHash));
      } else assert.deepEqual(result, { profileId: row.id });
      return records.observe(row, snap => {
        assert.deepEqual(snap.get('seasons'), request.profile.seasons);
        assert.deepEqual(snap.get('clips'), request.profile.clips);
        assert.equal(snap.get('mediaUploadReservation'), undefined);
        assert.equal(snap.get('parentUserId'), owner.uid);
      });
    };
    const rejected = async (request, expected, previous) => {
      await assert.rejects(send(request), expected);
      assert.ok((await row.get()).updateTime.isEqual(previous.updateTime));
      if (projection) assert.equal((await receipt(request).get()).exists, false);
      const [metadata] = await upload.file.getMetadata(), [bytes] = await upload.file.download();
      assert.equal(metadata.generation, upload.generation);
      assert.deepEqual(bytes, upload.bytes);
    };
    const fresh = () => optionsFor(owner, row).then(value => value.baseline);
    for (const key of ['createdAt', 'updatedAt']) {
      await records.patch(row, { [key]: 'not-a-timestamp' });
      const malformed = await row.get();
      await rejected(make([b.season], null), denied(projection ? 'failed-precondition' : 'aborted'), malformed);
      assert.deepEqual((await row.get()).data(), malformed.data());
      await records.patch(row, { [key]: reservation.get(key) ?? field.delete() });
    }
    await rejected(make([a.season, b.season], null), seasonCode('season-off'), await row.get());
    const initial = await succeeded(make([b.season], null));
    assert.ok(initial.get('createdAt').isEqual(initial.get('updatedAt')));
    assert.ok(initial.get('createdAt').toMillis() >= reservation.get('updatedAt').toMillis());
    const opened = await fresh();
    const offset = { teamId: b.pair.teamId, gameId: 'synthetic-game', startMs: 0, endMs: null };
    const headline = { name: 'Synthetic', headline: 'Mixed edit' };
    for (const [season, summary] of [
      [b.season, { gamesPlayed: { value: 5 } }],
      [b.season, { totalMinutes: 'bad' }],
      [b.season, { statTotals: { points: [] } }],
      [b.season, { statAverages: { points: 'bad' } }],
      [{ ...b.season, gamesPlayed: false }],
      [{ ...b.season, totalTimeMs: 'bad' }],
      [{ ...b.season, statTotals: { points: '1' } }],
      ...['startMs', 'endMs'].map(key => [{ ...b.season, gameClips: [{ ...offset, [key]: 'bad' }] }])
    ]) {
      await rejected(make([season], opened, { athlete: headline, ...(summary && { careerSummary: summary }) }),
        denied('invalid-argument'), initial);
    }
    await assert.rejects(fs.getDocFromServer(fs.doc(guest.firestore, row.path)), { code: 'permission-denied' });
    await records.patch(a.team, { athleteProfilesEnabled: true });
    const add = make([a.season, b.season], await fresh(), { profilePhotoUrl: 'https://example.test/photo', profilePhotoPath: upload.path,
      profilePhotoMimeType: 'image/png', profilePhotoSizeBytes: 0, profilePhotoUploadedAtMs: 0 });
    if (projection) add.mutationId = '__save__';
    const added = await succeeded(add);
    assert.ok(added.get('createdAt').isEqual(initial.get('createdAt')));
    await records.patch(a.team, { athleteProfilesEnabled: false });
    if (projection) {
      const beforeReplay = await receipt(add).get();
      const replay = await send(add);
      assert.ok((await receipt(add).get()).updateTime.isEqual(beforeReplay.updateTime));
      assert.equal(replay.profile.profileProjectionMutationId, add.mutationId);
      assert.ok((await row.get()).updateTime.isEqual(added.updateTime));
    }
    const other = await records.create('athleteProfiles/' + randomUUID(), compatibleReservation);
    const foreignSnapshot = await other.get();
    const otherRequest = editRequest(other, [a.season, b.season]);
    await assert.rejects(send(projection ? projectionRequest(other, otherRequest.profile) : otherRequest), seasonCode('season-off'));
    assert.ok((await other.get()).updateTime.isEqual(foreignSnapshot.updateTime));

    await records.patch(links, relationshipFields(b.pair));
    const authorized = await fresh();
    const changedA = { ...a.season, gamesPlayed: 7 };
    await rejected(make([changedA, b.season], authorized), seasonCode('season-unavailable'), added);
    await rejected(make([a.season, b.season], authorized, { clips: [...clips, clips[0]] }), denied('invalid-argument'), added);
    const retained = make([a.season, b.season], authorized, { privacy: projection ? 'private' : 'public',
      athlete: { name: 'Synthetic', headline: '' } });
    const edited = await succeeded(retained);
    assert.equal(edited.get('profilePhotoUrl'), null);
    assert.equal(edited.get('profilePhotoPath'), null);
    assert.equal(edited.get('profilePhotoSizeBytes'), null);
    if (projection) await assert.rejects(send(add), denied('failed-precondition'));
    else {
      const read = await fs.getDocFromServer(fs.doc(guest.firestore, row.path));
      assert.deepEqual(read.data().seasons, retained.profile.seasons);
      await assert.rejects(send(retained), denied('aborted'));
    }
    await records.patch(links, relationshipFields(a.pair, b.pair));
    const clear = make([b.season], await fresh(), { clips: [] });
    const removed = await succeeded(clear);
    await rejected(make([a.season, b.season], await fresh()), seasonCode('season-off'), removed);
    await records.patch(a.team, { athleteProfilesEnabled: true });
    await succeeded(make([a.season, b.season], await fresh()));
    if (!projection) {
      for (const counterpart of [field.delete(), null, upload.path]) {
        await records.patch(row, { profilePhotoUrl: 'https://example.test/photo', profilePhotoPath: counterpart });
        const cleared = await succeeded(make([a.season, b.season], await fresh()));
        assert.equal(cleared.get('profilePhotoUrl'), null);
        assert.equal(cleared.get('profilePhotoPath'), null);
      }
    }
    const timedSeason = { ...b.season, totalTimeMs: null, playingTimeComplete: false, gameClips: [offset] };
    const timed = await succeeded(make([a.season, timedSeason], await fresh(), {
      careerSummary: {
      gamesPlayed: 0, totalMinutes: null, playingTimeComplete: false, statTotals: { points: 0 }, statAverages: { points: '0.0' }
    } }));
    assert.deepEqual(timed.get('gameClips'), [offset]);
    assert.equal(timed.get('careerSummary.totalMinutes'), null);
    assert.equal((await upload.file.getMetadata())[0].generation, upload.generation);
  }
});

test('Season T3/T4/T6 ordinary saves preserve opaque rows, edit a bound hold and reconcile an uncertain commit', { timeout: 150000 }, async t => {
  const records = seasonFixtures(t), world = setup(t), owner = await world.client({}), guest = await world.client();
  const { pair, season } = await demoLinkedTeam(records);
  await records.create('users/' + owner.uid, relationshipFields(pair));
  const row = await records.create('athleteProfiles/' + randomUUID(), {
    ...seasonEditorPayload([season, { seasonKey: 'ambiguous::old::row', totals: { value: 0 } }]),
    parentUserId: owner.uid, mediaHold: true, profilePhotoPath: 'historical/photo', updatedAt: null
  });
  const operation = await records.create('athleteProfilePrivacyOperations/' + row.id, { parentUserId: owner.uid });
  const opening = await optionsFor(owner, row);
  assert.deepEqual(opening.baseline.updatedAt, { state: 'null' });
  assert.deepEqual(opening.baseline.selection, [pair, { savedIndex: 1 }]);
  const prior = await row.get();
  const edit = { ...editRequest(row, prior.get('seasons'), opening.baseline, { privacy: 'public',
    athlete: { name: 'Synthetic', headline: 'Updated' }, profilePhotoUploadedAtMs: 0 }),
    selection: opening.baseline.selection };
  await assert.rejects(records.call(owner, 'saveParentAthleteProfile', edit), denied('failed-precondition'));
  await records.patch(operation, { boundUpdateTime: require('firebase-admin/firestore').Timestamp.fromMillis(10) });
  const gate = await records.create('privacyTestGates/' + row.id, { uid: owner.uid, fault: 'lose' });
  const lost = await records.call(owner, 'seasonSaveFaultFixture', { projection: false, payload: edit }).then(
    result => ({ result }), error => ({ error }));
  if (lost.error) assert.ok(['functions/unavailable', 'functions/aborted'].includes(lost.error.code), lost.error.code);
  else assert.deepEqual(lost.result, { profileId: row.id });
  await records.observe(gate, snap => assert.equal(snap.get('accepted'), 1));
  const written = await records.observe(row, snap => {
    assert.equal(snap.get('mediaHold'), true);
    assert.equal(snap.get('profilePhotoPath'), null);
    assert.equal(snap.get('profilePhotoUrl'), null);
    assert.equal(snap.get('profilePhotoUploadedAtMs'), 0);
    assert.equal(snap.get('athlete.headline'), 'Updated');
    assert.deepEqual(snap.get('seasons'), edit.profile.seasons);
    assert.ok(snap.createTime.isEqual(prior.createTime));
  });
  assert.equal((await fs.getDocFromServer(fs.doc(guest.firestore, row.path))).data().privacy, 'public');
  await assert.rejects(records.call(owner, 'saveParentAthleteProfile', edit), denied('aborted'));
  const reopened = await optionsFor(owner, row);
  assert.deepEqual(reopened.baseline.updateTime, stamp(written.updateTime));
  assert.deepEqual(reopened.baseline.selection, opening.baseline.selection);
  await records.call(owner, 'saveParentAthleteProfile', editRequest(row, [season], reopened.baseline, { privacy: 'public' }));
  await records.observe(row, snap => assert.deepEqual(snap.get('seasons'), [season]));
  await fs.deleteDoc(fs.doc(owner.firestore, row.path));
  assert.equal((await row.get()).exists, false);
});

test('Season T5 both real Admin transactions retry fresh permission, source, version and verification reads', { timeout: 240000 }, async t => {
  const records = seasonFixtures(t), world = setup(t), owner = await world.client({ emailVerified: false });
  const policy = await records.create('securityPolicies/verifiedEmail', { mode: 'observe' });
  for (const projection of [false, true]) {
    for (const scenario of ['no-change', 'failed-commit', 'link', 'access', 'player', 'off', 'removal', 'privacy',
      'operation', 'hold', 'deletion', 'policy', 'exemption', 'read-failure', 'disabled']) {
      const a = await demoLinkedTeam(records), b = await demoLinkedTeam(records);
      const full = relationshipFields(a.pair, b.pair);
      const linkRef = db.doc('users/' + owner.uid);
      const links = (await linkRef.get()).exists
        ? (await records.patch(linkRef, full), linkRef)
        : await records.create(linkRef.path, full);
      await records.patch(policy, scenario === 'exemption' ? { mode: 'enforce', exemptUserIds: [owner.uid] }
        : { mode: 'observe', exemptUserIds: [] });
      const existing = ['removal', 'privacy', 'hold'].includes(scenario);
      const body = seasonEditorPayload([a.season, b.season]);
      const row = await records.create('athleteProfiles/' + randomUUID(), { parentUserId: owner.uid,
        ...(existing ? body : { mediaUploadReservation: true, privacy: 'private' }) });
      const prior = await row.get();
      const request = editRequest(row, body.seasons, existing ? (await optionsFor(owner, row)).baseline : null, {
        athlete: { name: 'Synthetic', headline: 'Retried' }
      });
      const payload = projection ? projectionRequest(row, request.profile) : request;
      const operation = db.doc('athleteProfilePrivacyOperations/' + row.id);
      const deletion = db.doc('accountDeletionRequests/' + owner.uid);
      const targets = {
        link: [links, { parentOf: [b.pair] }, denied('permission-denied')],
        access: [links, { parentTeamIds: [b.pair.teamId] }, seasonCode('season-unavailable')],
        player: [a.player, null, seasonCode('season-unavailable')],
        off: [a.team, { athleteProfilesEnabled: false }, seasonCode('season-off')],
        removal: [row, { seasons: [b.season] }, denied('aborted')],
        privacy: [row, { privacy: 'public' }, denied(projection ? 'failed-precondition' : 'aborted')],
        operation: [operation, {}, denied('failed-precondition')],
        hold: [row, { mediaHold: true }, denied('failed-precondition')],
        deletion: [deletion, { status: 'queued' }, denied('failed-precondition')],
        policy: [policy, { mode: 'enforce' }, seasonCode('email-unverified')],
        exemption: [policy, { exemptUserIds: [] }, seasonCode('email-unverified')]
      };
      const [target, patch, refusal] = targets[scenario] || [];
      const failure = scenario === 'failed-commit';
      const gate = await records.create('privacyTestGates/' + row.id, {
        uid: owner.uid, fault: failure ? 'commit' : 'retry',
        ...(scenario === 'disabled' && { disable: true }),
        ...(scenario === 'read-failure' && { readFailure: a.team.path }),
        ...(target && { change: { path: target.path, patch, remove: !patch, version: (await target.get()).updateTime ?? null } })
      });
      const send = records.call(owner, 'seasonSaveFaultFixture', { projection, payload });
      const receipt = projection && db.doc(getAthleteProfileProjectionMutationRecord(payload).path);
      if (scenario === 'no-change') {
        await send;
        await records.observe(row, snap => assert.equal(snap.get('athlete.headline'), 'Retried'));
        if (receipt) await records.observe(receipt, snap => assert.equal(snap.get('mutationId'), payload.mutationId));
      } else {
        await assert.rejects(send, refusal ?? denied(scenario === 'disabled' ? 'permission-denied' : 'unavailable'), scenario);
        if (target?.path !== row.path) assert.ok((await row.get()).updateTime.isEqual(prior.updateTime), scenario);
        if (receipt) assert.equal((await receipt.get()).exists, false);
      }
      await records.observe(gate, snap => assert.equal(snap.get('attempts'), failure ? 1 : 2, scenario));
      if (target && patch) await records.observe(target, snap => {
        for (const [key, value] of Object.entries(patch)) assert.deepEqual(snap.get(key), value, scenario);
        if (target.path === row.path) assert.equal(snap.get('athlete.headline'), 'Initial');
      });
      if (target?.path === deletion.path) await records.remove(deletion);
      if (scenario === 'disabled') {
        await assert.rejects(optionsFor(owner), denied('permission-denied'));
        await adminApp.auth().updateUser(owner.uid, { disabled: false });
      }
    }
  }
});

test('Season T8 fixture collisions and replacement versions are not owned cleanup targets', short, async t => {
  const records = seasonFixtures(t);
  const untouched = await records.create('teams/' + randomUUID(), { marker: 'owned' });
  const ref = await records.create('teams/' + randomUUID(), { marker: 'original' });
  const created = await ref.get();
  await assert.rejects(records.create(ref.path, { marker: 'collision' }), { code: 6 });
  assert.ok((await ref.get()).updateTime.isEqual(created.updateTime));
  // A different writer updates the fixture after it was recorded.
  const replacement = await ref.update({ marker: 'replacement' }, { lastUpdateTime: created.updateTime });
  const object = await records.upload({ uid: randomUUID() }, { id: randomUUID() }, 'clip.mp4');
  const nextBytes = Buffer.from([6, 5, 4]);
  await object.file.save(nextBytes, { resumable: false, preconditionOpts: { ifGenerationMatch: object.generation },
    contentType: 'video/mp4' });
  const [meta] = await object.file.getMetadata();
  assert.notEqual(meta.generation, object.generation);
  t.after(async () => {
    assert.equal((await untouched.get()).exists, false);
    const [bytes] = await object.file.download();
    assert.deepEqual(bytes, nextBytes);
    await object.file.delete({ ifGenerationMatch: meta.generation });
    const current = await ref.get();
    assert.equal(current.get('marker'), 'replacement');
    assert.ok(current.updateTime.isEqual(replacement.writeTime));
    await ref.delete({ lastUpdateTime: replacement.writeTime });
  });
});

test('Season T1/T5 management and other roles never substitute for a linked pair or profile ownership', short, async t => {
  const records = seasonFixtures(t), world = setup(t), owner = await world.client({});
  const { pair, team, player, season } = await demoLinkedTeam(records);
  await records.patch(player, { medicalNotes: null });
  const row = await records.create('athleteProfiles/' + randomUUID(), {
    ...seasonEditorPayload([season], { privacy: 'public' }), parentUserId: owner.uid, id: 'untrusted-stored-id'
  });
  const before = await row.get();
  const legacyAccess = async client => {
    assert.equal((await fs.getDocFromServer(fs.doc(client.firestore, team.path))).exists(), true);
    assert.equal((await fs.getDocFromServer(fs.doc(client.firestore, player.path))).exists(), true);
  };
  const admin = await world.client({});
  await records.create('users/' + admin.uid, { isAdmin: true, parentOf: [pair] });
  await legacyAccess(admin);
  const fresh = db.doc('athleteProfiles/' + randomUUID());
  await records.call(admin, 'saveParentAthleteProfile', editRequest(fresh, [season]));
  await records.observe(fresh, snap => assert.equal(snap.get('parentUserId'), admin.uid));
  const reserved = await records.create('athleteProfiles/' + randomUUID(), {
    parentUserId: owner.uid, mediaUploadReservation: true
  });
  const evidenceFor = (actor, target) => actor.call('getAthleteSeasonOptions', { profileId: target.id, reservation: true });
  assert.deepEqual(await evidenceFor(owner, reserved), { profileId: reserved.id, createTime: stamp((await reserved.get()).createTime) });
  await assert.rejects(evidenceFor(owner, row), denied('permission-denied'));
  for (const role of ['admin', 'newcomer', 'player', 'assistant', 'coach', 'scorekeeper', 'volunteer', 'other-coach', 'other-parent']) {
    const client = role === 'admin' ? admin : await world.client({});
    if (role !== 'admin') await records.create('users/' + client.uid, { role, ...(role === 'other-parent' &&
      { parentOf: [{ teamId: pair.teamId, playerId: randomUUID() }] }) });
    await assert.rejects(evidenceFor(client, reserved), denied('permission-denied'));
    await assert.rejects(optionsFor(client, row), denied('permission-denied'));
    await assert.rejects(records.call(client, 'saveParentAthleteProfile', editRequest(row, [season])), denied('permission-denied'));
    await assert.rejects(records.call(client, 'saveAthleteProfileProjection', projectionRequest(row, seasonEditorPayload([season]))),
      denied('permission-denied'));
  }
  const manager = await world.client({}), unverified = await world.client({ emailVerified: false });
  const pending = await records.create('athleteProfiles/' + randomUUID(), {
    parentUserId: unverified.uid, mediaUploadReservation: true
  });
  assert.deepEqual(await evidenceFor(unverified, pending), { profileId: pending.id, createTime: stamp((await pending.get()).createTime) });
  const managerUser = await records.create('users/' + manager.uid, { parentOf: [] });
  await records.create('users/' + unverified.uid, { parentOf: [pair] });
  const managerEmail = manager.uid + '@fixture.invalid';
  const field = require('firebase-admin/firestore').FieldValue;
  await records.patch(team, { ownerId: field.delete(), ownerEmail: managerEmail, ownerEmailLower: managerEmail });
  await legacyAccess(manager);
  assert.deepEqual(await optionsFor(manager), { baseline: null, options: [] });
  await records.patch(managerUser, { parentOf: [pair] });
  assert.deepEqual((await optionsFor(manager)).options, [{ ...pair, linked: true, retained: false, status: 'available' }]);
  await records.patch(team, { ownerId: '', ownerEmailLower: randomUUID() + '@fixture.invalid' });
  await assert.rejects(fs.getDocFromServer(fs.doc(manager.firestore, team.path)), { code: 'permission-denied' });
  assert.equal((await optionsFor(manager)).options[0].status, 'unavailable');
  await records.patch(team, { adminEmails: [' ' + managerEmail + ' ', unverified.uid + '@fixture.invalid'] });
  await legacyAccess(manager);
  assert.equal((await optionsFor(manager)).options[0].status, 'available');
  assert.equal((await optionsFor(unverified)).options[0].status, 'unavailable');
  assert.deepEqual((await optionsFor(owner, row)).baseline.selection, [pair]);
  assert.ok((await row.get()).updateTime.isEqual(before.updateTime));
});

const { withShippedAthleteSdk } = require('./athlete-profile-public-sdk.cjs');
const rowStatsPath = (path, playerId) => path + '/aggregatedStats/' + playerId;

async function publicEditorFixture(t, records, sdk, grant, points = 2) {
  const uid = randomUUID(), identity = { teamId: randomUUID(), playerId: randomUUID() };
  const { teamId, playerId } = identity;
  const email = uid + '@fixture.invalid', password = 'fixture-only';
  const path = 'teams/' + teamId;
  await adminApp.auth().createUser({ uid, email, password, emailVerified: true });
  t.after(() => adminApp.auth().deleteUser(uid));
  const user = { uid, parentOf: [identity], ...(grant === 'indexed' ? { parentTeamIds: [teamId] } : {}) };
  const teamFields = { ownerId: grant === 'manager' ? uid : randomUUID(), name: 'Synthetic', isPublic: true };
  const userFields = { ...user };
  delete userFields.uid;
  const userRef = await records.create('users/' + uid, userFields);
  const team = await records.create(path, teamFields);
  await records.create(path + '/players/' + playerId, { name: 'Synthetic' });
  const sharedPath = 'organizations/' + randomUUID() + '/sharedGames/' + randomUUID();
  const gamePath = path + '/games/' + randomUUID(), privatePath = path + '/games/' + randomUUID();
  const game = { date: new Date(), status: 'completed', type: 'game' };
  await records.create(gamePath, game);
  await records.create(sharedPath, { ...game, homeTeamId: teamId, awayTeamId: randomUUID() });
  await records.create(privatePath, { ...game, visibility: 'private' });
  const stats = await records.create(rowStatsPath(gamePath, playerId), { stats: { PTS: points }, timeMs: 0 });
  await records.create(rowStatsPath(sharedPath, playerId), { stats: { PTS: 0 }, timeMs: 0 });
  await records.create(rowStatsPath(privatePath, playerId), { stats: { PTS: points === 0 ? 2 : 99 }, timeMs: 0 });
  await sdk.signIn(email, password);
  return { identity, user, userRef, userFields, team, teamFields, stats, gamePath, sharedPath,
    privatePath, draft: { selectedSeasonKeys: [linkedKey(identity)], privacy: 'private',
      athlete: { name: 'Synthetic' }, bio: {}, clips: [] } };
}

async function directEditorSave(editor, sdk, fixture, profileId, draft = fixture.draft) {
  const { user, identity } = fixture, { writers } = sdk;
  if (editor === 'app') return (await writers.saveParentAthleteProfileDraft({
    user, ...identity, draft, profileId
  })).profile;
  return writers.saveAthleteProfile(user.uid, draft, profileId ? { profileId } : { isNewProfile: true });
}

const profileFields = ['athlete', 'bio', 'privacy', 'seasons', 'clips', 'gameClips', 'careerSummary',
  'profilePhotoUrl', 'profilePhotoPath', 'profilePhotoMimeType', 'profilePhotoSizeBytes', 'profilePhotoUploadedAtMs'];
const directFields = data => Object.fromEntries(profileFields.map(field => [field, data[field]]));
const publicRequest = (profileId, row, baseline, proof) => {
  const season = { ...row.seasons[0], gamesPlayed: 2, totalTimeMs: 0, statTotals: { PTS: 5 },
    gameClips: [], statEvidence: { visibility: 'public', complete: false, readComplete: true,
      scope: 'public-games', publicManifest: proof } };
  return { profileId, baseline, selection: [{ teamId: season.teamId, playerId: season.playerId }],
    profile: { ...directFields(row), seasons: [season], gameClips: [],
      careerSummary: { ...row.careerSummary, statTotals: { PTS: 5 }, statEvidence: { complete: false } } } };
};

function trackPublicProfile(records, fixture, profileId) {
  const ref = db.doc('athleteProfiles/' + profileId);
  const observe = () => records.observe(ref, snap => assert.equal(snap.get('parentUserId'), fixture.user.uid));
  return { ref, observe };
}

for (const editor of ['Classic', 'app']) {
  test('Public season baseline ' + editor + ' direct same-ID refresh', short, async t => {
    const records = seasonFixtures(t);
    await withShippedAthleteSdk(async sdk => {
      for (const grant of ['tuple', 'indexed', 'manager']) {
        const fixture = await publicEditorFixture(t, records, sdk, grant);
        const { user, userRef, userFields, team, teamFields, stats, identity, gamePath, sharedPath, privatePath } = fixture;
        if (grant === 'tuple') {
          await assert.rejects(sdk.read(team.path), { code: 'permission-denied' });
          await assert.rejects(sdk.list(team.path + '/games'), { code: 'permission-denied' });
          await assert.rejects(sdk.read(rowStatsPath(privatePath, identity.playerId)), { code: 'permission-denied' });
        } else {
          assert.ok((await sdk.read(team.path)).exists());
          assert.equal((await sdk.list(team.path + '/games')).size, 2);
          assert.equal((await sdk.read(rowStatsPath(privatePath, identity.playerId))).data().stats.PTS, 99);
        }
        assert.ok((await sdk.read(team.path + '/players/' + identity.playerId)).exists());
        for (const path of [gamePath, sharedPath]) assert.ok((await sdk.read(rowStatsPath(path, identity.playerId))).exists());
        sdk.routes.length = 0;
        const photo = new File([Uint8Array.of(1, 3, 5)], 'fixture.png', { type: 'image/png' });
        let reservationBeforeCreate;
        const saved = await sdk.withUploadObserver(async (path, generation) => {
          const [, uploader, id] = path.split('/');
          assert.equal(uploader, user.uid);
          records.observeUpload(path, generation);
          const { observe } = trackPublicProfile(records, fixture, id);
          reservationBeforeCreate = await observe();
          assert.equal(reservationBeforeCreate.get('mediaUploadReservation'), true);
        }, async () => {
          if (editor === 'app') return (await sdk.writers.saveParentAthleteProfileDraft({
            user, ...identity, draft: fixture.draft, profilePhotoFile: photo
          })).profile;
          const id = randomUUID();
          await sdk.writers.reserveAthleteProfileMediaOwnership(user.uid, id, { isNewProfile: true });
          const profilePhoto = await sdk.writers.uploadAthleteProfileMedia(user.uid, id, photo, { kind: 'profile-photo' });
          return sdk.writers.saveAthleteProfile(user.uid, { ...fixture.draft, profilePhoto },
            { profileId: id, isNewProfile: true });
        });
        const { ref, observe } = trackPublicProfile(records, fixture, saved.id);
        const initial = await observe();
        assert.ok(reservationBeforeCreate.createTime.isEqual(initial.createTime));
        assert.ok(initial.get('profilePhotoPath').startsWith('primary://athlete-profile-media/'));
        const draft = { ...fixture.draft, profilePhoto: {
          url: initial.get('profilePhotoUrl'), storagePath: initial.get('profilePhotoPath'),
          sizeBytes: initial.get('profilePhotoSizeBytes'), mimeType: initial.get('profilePhotoMimeType'),
          uploadedAtMs: initial.get('profilePhotoUploadedAtMs')
        } };
        assert.equal(initial.get('privacy'), 'private');
        assert.equal(initial.get('mediaUploadReservation'), undefined);
        const offset = grant === 'tuple' ? 0 : 99;
        const reopen = async expected => {
          const snapshot = await sdk.read(ref.path);
          assert.equal(snapshot.id, saved.id);
          assert.equal(snapshot.data().seasons[0].statTotals.PTS, expected + offset);
          assert.equal(snapshot.data().careerSummary.statTotals.PTS, expected + offset);
          assert.equal(snapshot.data().privacy, 'private');
        };
        await reopen(2);
        assert.deepEqual(sdk.routes.sort(), grant === 'tuple' ? ['getPublicTeamGamesProjection', 'getPublicTeamProfile'] : []);
        await records.patch(stats, { stats: { PTS: 5 } });
        await directEditorSave(editor, sdk, fixture, saved.id, draft);
        const edited = await observe();
        assert.ok(initial.createTime.isEqual(edited.createTime));
        assert.ok(!edited.updateTime.isEqual(initial.updateTime));
        await reopen(5);
        const next = { ...draft, athlete: { ...draft.athlete, headline: 'Next' } };
        await directEditorSave(editor, sdk, fixture, saved.id, next);
        assert.equal((await observe()).get('athlete.headline'), 'Next');
        await reopen(5);

        const id = randomUUID(), reservation = db.doc('athleteProfiles/' + id);
        await sdk.writers.reserveAthleteProfileMediaOwnership(user.uid, id, { isNewProfile: true });
        await records.observe(reservation, snap => {
          assert.equal(snap.get('parentUserId'), user.uid);
          assert.equal(snap.get('mediaUploadReservation'), true);
        });
        await sdk.writers.releaseAthleteProfileMediaReservation(user.uid, id);
        assert.equal((await reservation.get()).exists, false);
        assert.deepEqual((await userRef.get()).data(), userFields);
        assert.deepEqual((await team.get()).data(), teamFields);
      }
    });
  });

  const activationCase = 'Public season ' + editor + ' legacy comparison — activation blocked';
  if (process.env.ATHLETE_PRIVACY_CASES !== 'baseline') test(activationCase, short, async t => {
    const records = seasonFixtures(t);
    await withShippedAthleteSdk(async sdk => {
      for (const [grant, points, expected] of [['tuple', 2, 2], ['indexed', 0, 2], ['indexed', 2, 101]]) {
        const fixture = await publicEditorFixture(t, records, sdk, grant, points);
        const saved = await directEditorSave(editor, sdk, fixture);
        const { ref, observe } = trackPublicProfile(records, fixture, saved.id);
        const initial = await observe(), row = initial.data();
        assert.equal(row.seasons[0].statTotals.PTS, expected);
        if (grant === 'indexed') await records.patch(fixture.userRef, { parentTeamIds: [] });
        await records.patch(fixture.stats, { stats: { PTS: 5 } });
        const open = { editor: true, profileId: saved.id };
        const info = await sdk.call('getAthleteSeasonOptions', open);
        assert.deepEqual(info.options, [{ ...fixture.identity, retained: true, linked: true, status: 'unavailable' }]);
        const unavailable = { ...denied('failed-precondition'), details: { reason: 'season-unavailable' } };
        await assert.rejects(sdk.call('getAthleteSeasonOptions', { ...open, manifestFor: fixture.identity }), unavailable);
        const { manifest } = await sdk.call('getAthleteSeasonOptions', { editor: true, manifestFor: fixture.identity });
        const attempt = publicRequest(saved.id, row, info.baseline, manifest);
        await assert.rejects(sdk.call('saveParentAthleteProfile', attempt), unavailable);
        assert.ok((await ref.get()).updateTime.isEqual(initial.updateTime));
        assert.deepEqual((await sdk.read(ref.path)).data().seasons, row.seasons);
        const exact = directFields(row);
        exact.athlete = { ...exact.athlete, headline: 'Kept' };
        await sdk.call('saveParentAthleteProfile', { ...attempt, selection: info.baseline.selection, profile: exact });
        const kept = await observe();
        assert.equal(kept.get('athlete.headline'), 'Kept');
        assert.deepEqual(kept.get('seasons'), row.seasons);
        assert.deepEqual(kept.get('careerSummary'), row.careerSummary);
        assert.equal(kept.get('privacy'), 'private');
      }
    });
  });
}

const newPublicCases = process.env.ATHLETE_PRIVACY_CASES !== 'baseline';

if (newPublicCases) test('Public season limited create, canonical sibling, Off refresh and removal', short, async t => {
  const records = seasonFixtures(t);
  await withShippedAthleteSdk(async sdk => {
    const fixture = await publicEditorFixture(t, records, sdk, 'tuple');
    const { identity, draft, user, team, stats, userRef } = fixture;
    const sibling = await demoLinkedTeam(records);
    await records.patch(userRef, { parentOf: [identity, sibling.pair], parentTeamIds: [sibling.pair.teamId],
      parentPlayerKeys: [linkedKey(sibling.pair)] });
    const options = (profileId, manifestFor = identity) => sdk.call('getAthleteSeasonOptions', {
      editor: true, ...(profileId && { profileId }), ...(manifestFor && { manifestFor })
    });
    const { manifest } = await options();
    assert.equal(manifest.games.length, 2);
    const profileId = randomUUID();
    const { ref, observe } = trackPublicProfile(records, fixture, profileId);
    await sdk.writers.reserveAthleteProfileMediaOwnership(user.uid, profileId, { isNewProfile: true });
    const reservation = await observe();
    assert.equal(reservation.get('mediaUploadReservation'), true);
    const defaults = seasonEditorPayload([fixtureSeason(identity)], { athlete: draft.athlete });
    const create = publicRequest(profileId, defaults, null, manifest);
    create.profile.seasons[0].statTotals = { PTS: 2 };
    create.profile.careerSummary = { gamesPlayed: 2, totalMinutes: 0, statTotals: { PTS: 2 },
      statEvidence: { complete: false } };
    create.selection.push(sibling.pair);
    create.profile.seasons.push(sibling.season);
    const save = input => sdk.call('saveParentAthleteProfile', input);
    const refuse = async (payload, expected, baseline) => {
      await assert.rejects(save(payload), expected);
      assert.ok((await ref.get()).updateTime.isEqual(baseline.updateTime));
    };
    const unavailable = seasonCode('season-unavailable');
    const corrupt = [...manifest.games].reverse();
    await refuse({ ...create, profile: { ...create.profile, seasons: [
      { ...create.profile.seasons[0], statEvidence: { ...create.profile.seasons[0].statEvidence,
        publicManifest: { ...manifest, games: corrupt } } }, sibling.season
    ] } }, unavailable, reservation);

    // The alternate writer cannot select the public exception, even with the exact proof.
    await assert.rejects(sdk.call('saveAthleteProfileProjection', projectionRequest(ref, create.profile)), unavailable);
    assert.ok((await ref.get()).updateTime.isEqual(reservation.updateTime));
    assert.deepEqual(await save(create), { profileId });
    const stored = await observe();
    const first = (await sdk.read(ref.path)).data();
    assert.ok(reservation.createTime.isEqual(stored.createTime));
    assert.equal(first.seasons[0].statTotals.PTS, 2);
    assert.equal(first.privacy, 'private');
    assert.equal(first.mediaUploadReservation, undefined);
    assert.equal(first.seasons[0].statEvidence.publicManifest, undefined);
    assert.deepEqual(create.profile.seasons[0].statEvidence.publicManifest, manifest);

    await records.patch(team, { athleteProfilesEnabled: false });
    await records.patch(stats, { stats: { PTS: 5 } });
    const opened = await options(profileId);
    await assert.rejects(options(), unavailable);
    const update = publicRequest(profileId, first, opened.baseline, opened.manifest);
    const canonical = { ...first.seasons[1], gamesPlayed: 1, totalTimeMs: 0, statTotals: { PTS: 0 } };
    update.selection.push(sibling.pair);
    update.profile.seasons.push(canonical);
    update.profile.careerSummary.statTotals = { PTS: 5 };
    await save(update);
    const refreshed = (await sdk.read(ref.path)).data();
    await observe();
    assert.equal(refreshed.seasons[0].statTotals.PTS, 5);
    assert.equal(refreshed.careerSummary.statTotals.PTS, 5);
    assert.deepEqual(refreshed.seasons[1], canonical);
    assert.equal(refreshed.seasons[0].statEvidence.publicManifest, undefined);

    const next = await options(profileId);
    const exact = directFields(refreshed);
    exact.athlete = { ...exact.athlete, headline: 'Next' };
    await save({ profileId, baseline: next.baseline, selection: next.baseline.selection, profile: exact });
    const nextEdit = await observe();
    assert.equal(nextEdit.get('athlete.headline'), 'Next');
    assert.deepEqual(nextEdit.get('seasons'), refreshed.seasons);
    const removal = await options(profileId);
    const canonicalOnly = { ...exact, seasons: [canonical], careerSummary: { gamesPlayed: 1 } };
    await save({ profileId, baseline: removal.baseline, selection: [sibling.pair], profile: canonicalOnly });
    const removed = await observe();
    const emptyTarget = await options(profileId, null);
    await assert.rejects(options(profileId), unavailable);
    await refuse({ ...update, baseline: emptyTarget.baseline }, unavailable, removed);
    await records.patch(team, { athleteProfilesEnabled: true });
    const reopened = await options(profileId);
    assert.deepEqual(await save({ ...update, baseline: reopened.baseline }), { profileId });
    const added = await observe();
    assert.deepEqual(added.get('seasons'), refreshed.seasons);
  });
});

if (newPublicCases) test('Public season registered fresh game inventory and exact Classic stat dispatch', short, async t => {
  const records = seasonFixtures(t);
  await withShippedAthleteSdk(async sdk => {
    const fixture = await publicEditorFixture(t, records, sdk, 'tuple');
    const { user, identity, team, sharedPath } = fixture;
    const { teamId, playerId } = identity;
    const sharedId = sharedPath.split('/').at(-1);
    const game = { date: new Date('2012-01-02T03:04:00Z'), status: 'final', type: 'game' };
    const own = key => team.path + '/games/' + key;
    const away = 'tournaments/' + randomUUID() + '/sharedGames/away';
    const alias = { startDate: '2022-09-01T23:30:00-06:00', status: 'finished' };
    const ownRow = await records.create(own('old'), game);
    await records.create(own('alias'), alias);
    await records.create(own('noDate'), { status: 'scheduled' });
    await records.create(own('practice'), { ...game, type: 'practice' });
    await records.create(own('mirror'), { ...game, sharedGameId: sharedId });
    await records.create(own('privateMirror'), { ...game, sharedGameId: 'privateShared' });
    await records.create(own('diamondFinal'), { ...game, trackingEngine: 'diamond-v2' });
    await records.create(own('diamondPending'), { ...game, status: 'scheduled', trackingEngine: 'diamond-v2' });
    await records.create(away, { ...game, homeTeamId: 'other', awayTeamId: teamId });
    await records.create('tournaments/' + randomUUID() + '/sharedGames/privateShared',
      { ...game, homeTeamId: teamId, awayTeamId: 'other', visibility: 'private' });
    for (const [path, PTS] of [[sharedPath, 3], [away, 4], [own('old'), 5], [own('alias'), 7]]) {
      const ref = db.doc(rowStatsPath(path, playerId));
      if (path === sharedPath) {
        await records.observe(ref, snap => assert.equal(snap.get('stats.PTS'), 0));
        await records.patch(ref, { stats: { PTS } });
      } else await records.create(ref.path, { stats: { PTS }, timeMs: 0 });
    }
    const request = { editor: true, manifestFor: identity };
    const load = () => sdk.call('getAthleteSeasonOptions', request).then(data => data.manifest);
    const { buildSharedGameSyntheticId, decodeSharedGameSyntheticId } = await import('../../js/shared-games.js');
    const { games } = await load();
    assert.equal(games.length, 8);
    assert.deepEqual(games.map(row => row.id).sort(), [
      'old', 'alias', 'privateMirror', 'diamondFinal', 'diamondPending', fixture.gamePath.split('/').at(-1),
      buildSharedGameSyntheticId(away), buildSharedGameSyntheticId(sharedPath)
    ].sort());
    assert.equal(games.find(row => row.id === 'alias').startsAt, '2022-09-02T05:30:00.000Z');
    assert.equal(games.find(row => row.id === 'diamondFinal').trackingEngine, 'diamond-v2');
    let total = 0;
    for (const projected of games) {
      assert.deepEqual(Object.keys(projected).sort(),
        ['id', 'isSharedGame', 'liveStatus', 'sourceStatus', 'startsAt', 'trackingEngine']);
      if (projected.trackingEngine) continue;
      const detail = (await sdk.call('getPublicGameProjection', { teamId, gameId: projected.id })).item;
      assert.equal(detail.id, projected.id);
      assert.equal(detail.isSharedGame === true, projected.isSharedGame);
      const path = decodeSharedGameSyntheticId(detail.id) || own(detail.id);
      const stat = await sdk.read(rowStatsPath(path, playerId));
      total += stat.exists() ? stat.data().stats.PTS : 0;
    }
    assert.equal(total, 21);
    await records.patch(ownRow, { status: 'scheduled' });
    assert.equal((await load()).games.find(row => row.id === 'old').sourceStatus, 'scheduled');
    for (const id of ['shared_sharedGames%2Fother', 'shared::sharedGames%2Fother', 'a'.repeat(129)]) {
      const invalid = await records.create(own(id), game);
      await assert.rejects(load(), denied('unavailable'));
      await records.remove(invalid);
      assert.equal((await load()).games.length, games.length);
    }
  });
});

if (newPublicCases) test('Public season registered retries reclassify access and rebuild inventory before writes', { timeout: 150000 }, async t => {
  const records = seasonFixtures(t);
  await withShippedAthleteSdk(async sdk => {
    const fixture = await publicEditorFixture(t, records, sdk, 'tuple');
    const { user, identity, team, userRef, gamePath } = fixture;
    const manifestOptions = () => sdk.call('getAthleteSeasonOptions', { editor: true, manifestFor: identity });
    const player = db.doc(team.path + '/players/' + identity.playerId);
    const game = db.doc(gamePath);
    const target = path => db.doc(path);
    const unavail = seasonCode('season-unavailable');
    const row = () => db.doc('athleteProfiles/' + randomUUID());
    for (const [scenario, path, patch, expected] of [
      ['link', userRef.path, { parentOf: [] }, denied('permission-denied')],
      ['canonical grant', userRef.path, { parentTeamIds: [identity.teamId] }, unavail],
      ['player', player.path, { profile: { customFields: { birthDate: '2012-01-02' } } }, unavail],
      ['visibility', team.path, { isPublic: false }, unavail],
      ['Off', team.path, { athleteProfilesEnabled: false }, unavail],
      ['inventory changed', game.path, { status: 'scheduled' }, unavail],
      ['inventory query failure', null, null, denied('unavailable')]
    ]) {
      const profile = row(), { manifest } = await manifestOptions();
      const before = await records.create(profile.path, { parentUserId: user.uid, mediaUploadReservation: true });
      const initial = await before.get();
      const payload = publicRequest(profile.id, seasonEditorPayload([fixtureSeason(identity)]), null, manifest);
      const source = path ? await target(path).get() : null;
      const config = { uid: user.uid, fault: 'retry', ...(source ?
        { change: { path, patch, version: source.updateTime } } : { failQuery: true }) };
      const gate = await records.create('privacyTestGates/' + profile.id, config);
      await assert.rejects(records.call(sdk, 'seasonSaveFaultFixture', { projection: false, payload }), expected, scenario);
      assert.ok((await profile.get()).updateTime.isEqual(initial.updateTime), scenario);
      assert.equal((await operation(profile).get()).exists, false);
      assert.ok((await receipts(profile).get()).empty);
      await records.observe(gate, snap => {
        assert.equal(snap.get('attempts'), 2);
        assert.equal(snap.get('accepted'), 0);
      });
      if (source) {
        await records.observe(target(path), snap => {
          for (const [field, value] of Object.entries(patch)) assert.deepEqual(snap.get(field), value);
        });
        const deleteField = require('firebase-admin/firestore').FieldValue.delete();
        await records.patch(target(path), Object.fromEntries(Object.keys(patch).map(field =>
          [field, Object.hasOwn(source.data(), field) ? source.get(field) : deleteField])));
      }
    }
    const profile = row(), { manifest } = await manifestOptions();
    const payload = publicRequest(profile.id, seasonEditorPayload([fixtureSeason(identity)]), null, manifest);
    const gate = await records.create('privacyTestGates/' + profile.id, { uid: user.uid, fault: 'lose' });
    const result = await records.call(sdk, 'seasonSaveFaultFixture', { projection: false, payload }).then(
      value => ({ value }), error => ({ error }));
    if (result.error) assert.ok(['functions/unavailable', 'functions/aborted'].includes(result.error.code));
    else assert.deepEqual(result.value, { profileId: profile.id });
    const committed = await records.observe(profile, snap => assert.equal(snap.get('parentUserId'), user.uid));
    // The Admin transport may resend the same Commit RPC after a lost reply;
    // only one Commit may succeed and reconciliation must use the original ID.
    await records.observe(gate, snap => assert.equal(snap.get('accepted'), 1));
    await assert.rejects(sdk.call('saveParentAthleteProfile', payload), denied('aborted'));
    assert.ok((await profile.get()).updateTime.isEqual(committed.updateTime));
    const read = (await sdk.read(profile.path)).data();
    assert.equal(read.seasons[0].statEvidence.publicManifest, undefined);
    const reopened = await sdk.call('getAthleteSeasonOptions', { editor: true, profileId: profile.id });
    assert.deepEqual(reopened.baseline.updateTime, stamp(committed.updateTime));
  });
});


if (newPublicCases) test('Public season large mixed payload commits once; transport oversize writes nothing',
  { timeout: 150000 }, async t => {
  const records = seasonFixtures(t);
  await withShippedAthleteSdk(async sdk => {
    const fixture = await publicEditorFixture(t, records, sdk, 'tuple');
    const { team, identity, user, userRef } = fixture;
    const rows = Array.from({ length: 1600 }, (_, i) => [team.path + '/games/' + String(i).padStart(128, 'g'),
      { date: new Date('2020-01-01T00:00:00Z'), status: 'completed' }]);
    await records.createMany(rows);
    const { manifest } = await sdk.call('getAthleteSeasonOptions', { editor: true, manifestFor: identity });
    assert.equal(manifest.games.length, 1602);
    const profileId = randomUUID();
    const { ref, observe } = trackPublicProfile(records, fixture, profileId);
    const sibling = await demoLinkedTeam(records);
    const request = publicRequest(profileId, seasonEditorPayload([fixtureSeason(identity)]), null, manifest);
    request.profile.seasons.push(sibling.season);
    request.selection.push(sibling.pair);
    const bytes = input => Buffer.byteLength(JSON.stringify({ data: input }));
    const seasonBytes = Buffer.byteLength(JSON.stringify(request.profile.seasons[0]));
    const count = Math.floor((9_850_000 - bytes(request)) / (seasonBytes + 150));
    const pairs = Array.from({ length: count }, () => ({ teamId: identity.teamId, playerId: randomUUID() }));
    await records.createMany(pairs.map(({ playerId }) => [team.path + '/players/' + playerId, { name: 'Synthetic' }]));
    await records.patch(userRef, { parentOf: [identity, sibling.pair, ...pairs], parentTeamIds: [sibling.pair.teamId],
      parentPlayerKeys: [linkedKey(sibling.pair)] });
    for (const pair of pairs) {
      request.selection.push(pair);
      request.profile.seasons.push({ ...request.profile.seasons[0], ...pair, seasonKey: linkedKey(pair),
        statEvidence: { ...request.profile.seasons[0].statEvidence, publicManifest: { ...manifest, ...pair } } });
    }
    assert.ok(bytes(request) > 9_000_000 && bytes(request) < 10_000_000);
    const malformed = { ...request, profile: { ...request.profile, seasons: [...request.profile.seasons] } };
    const last = malformed.profile.seasons.at(-1);
    malformed.profile.seasons[malformed.profile.seasons.length - 1] = { ...last, gamesPlayed: -1 };
    await assert.rejects(sdk.call('saveParentAthleteProfile', malformed), denied('invalid-argument'));
    assert.equal((await ref.get()).exists, false);

    // The local Functions HTTP parser has a larger wire limit than hosted v1.
    // Exercise its real rejection separately; do not count it as callable validation.
    const oversized = { ...request, profile: { ...request.profile, seasons: [...request.profile.seasons] } };
    while (bytes(oversized) <= 32 * 1024 * 1024) {
      oversized.profile.seasons.push(...request.profile.seasons);
    }
    const transport = await sdk.observeCallableHttp('saveParentAthleteProfile', oversized);
    assert.equal(transport.status, 413);
    assert.ok(transport.error);
    assert.equal((await ref.get()).exists, false);
    assert.deepEqual(await sdk.call('saveParentAthleteProfile', request), { profileId });
    const saved = await observe();
    assert.equal(saved.get('seasons').length, request.selection.length);
    assert.ok(saved.get('seasons').every(row => !row.statEvidence?.publicManifest));
    await assert.rejects(sdk.call('saveParentAthleteProfile', request), denied('aborted'));
    assert.ok((await ref.get()).updateTime.isEqual(saved.updateTime));
    assert.equal(saved.get('parentUserId'), user.uid);
  });
});

// Test-only consumer. A reserved create is dispatched once; checking has no writer.
function reservationAttempt(session, input, transport) {
  const { isDeepStrictEqual: equal } = require('node:util');
  const identity = Object.freeze({ ...session });
  const current = () => equal(identity, session);
  const { profileId, uid } = identity;
  let creation, dispatched = false;
  return {
    async send() {
      if (!current() || dispatched) return false;
      const evidence = await transport.options({ profileId, reservation: true });
      const time = evidence?.createTime;
      if (!current() || dispatched || !Number.isSafeInteger(time?.seconds) ||
          !Number.isInteger(time.nanoseconds) || time.nanoseconds < 0 || time.nanoseconds >= 1e9 ||
          !equal(evidence, { profileId, createTime: stamp(time) })) return false;
      creation = Object.freeze(stamp(time));
      dispatched = true;
      const reply = await transport.save(input);
      return current() && equal(reply, { profileId });
    },
    async check() {
      if (!current() || !dispatched) return false;
      const open = () => transport.options({ profileId, editor: true });
      const { baseline } = await open();
      if (!current() || baseline?.profileId !== profileId || !equal(creation, baseline.createTime)) return false;
      const snap = await transport.read('athleteProfiles/' + profileId);
      if (!current() || !snap.exists() || snap.id !== profileId ||
          snap.metadata.fromCache || snap.metadata.hasPendingWrites) return false;
      const data = snap.data();
      if (data.parentUserId !== uid || Object.hasOwn(data, 'mediaUploadReservation') ||
          !equal(directFields(data), input.profile)) return false;
      const latest = await open();
      return current() && equal(baseline, latest.baseline);
    }
  };
}

if (newPublicCases) test('Reservation creation evidence binds shipped SDK recovery without replay', short, async t => {
  const records = seasonFixtures(t);
  await withShippedAthleteSdk(async sdk => {
    const fixture = await publicEditorFixture(t, records, sdk, 'manager');
    const { user: { uid }, identity, team } = fixture;
    const mutations = [];
    const writers = new Proxy(sdk.writers, { get(target, name) {
      return (...args) => {
        mutations.push([name, args[1]]);
        return target[name](...args);
      };
    } });
    for (const mode of ['merge', 'transaction', 'no-commit']) {
      const profileId = randomUUID();
      const { ref, observe } = trackPublicProfile(records, fixture, profileId);
      assert.equal((await ref.get()).exists, false);
      if (mode === 'transaction') {
        await assert.rejects(writers.reserveAthleteProfileMediaOwnership(uid, profileId), { code: 'permission-denied' });
        await records.create(ref.path, { parentUserId: uid, mediaUploadReservation: true, privacy: 'private',
          createdAt: new Date(), updatedAt: new Date() });
      }
      mutations.length = 0;
      const fresh = mode !== 'transaction';
      assert.deepEqual(await writers.reserveAthleteProfileMediaOwnership(uid, profileId, { isNewProfile: fresh }),
        { id: profileId, created: fresh });
      const reservation = await observe();
      const evidence = { profileId, createTime: stamp(reservation.createTime) };
      const call = (name, payload) => {
        assert.equal(payload.profileId, profileId);
        if (name !== 'getAthleteSeasonOptions') mutations.push([name, payload.profileId]);
        return records.call(sdk, name, payload);
      };
      const options = payload => call('getAthleteSeasonOptions', payload);
      const capture = { profileId, reservation: true };
      for (const old of [{ profileId }, { profileId, editor: true }]) {
        await assert.rejects(options(old), denied('permission-denied'));
      }
      assert.deepEqual(await options(capture), evidence);
      await records.patch(ref, { updatedAt: new Date(123) });
      const updated = await observe();
      assert.ok(!updated.updateTime.isEqual(reservation.updateTime));
      assert.deepEqual(await options(capture), evidence);

      const session = { uid, child: identity.playerId, profileId, generation: 1 };
      const input = editRequest(ref, [fixtureSeason(identity)]);
      const transport = {
        options,
        read(path) {
          assert.equal(path, ref.path);
          return sdk.read(path);
        },
        async save(payload) {
          const reply = await call('saveParentAthleteProfile', payload);
          assert.deepEqual(reply, { profileId });
          if (mode === 'merge') throw new Error('lost reply');
          return reply;
        }
      };
      const attempt = reservationAttempt(session, input, transport);
      const onlyReserve = [['reserveAthleteProfileMediaOwnership', profileId]];
      if (mode === 'merge') {
        for (const fault of ['offline', 'invalid-argument', null, { ...evidence, profileId: 'other' },
          { profileId, createTime: { seconds: 1 } }, { ...evidence, options: [] }]) {
          transport.options = async () => {
            if (typeof fault === 'string') throw new Error(fault);
            return fault;
          };
          if (typeof fault === 'string') await assert.rejects(attempt.send(), { message: fault });
          else assert.equal(await attempt.send(), false);
        }
        transport.options = options;
        await staleOperations('send');
        assert.deepEqual(mutations, onlyReserve);
        assert.ok((await ref.get()).updateTime.isEqual(updated.updateTime));
      }

      // Hold a real result at the consumer boundary. Invalidate just one session field.
      async function staleOperations(method) {
        for (const field of Object.keys(session)) for (const reject of [false, true]) {
          const held = Promise.withResolvers(), arrived = Promise.withResolvers();
          let count = 0;
          const original = session[field];
          transport.options = async payload => {
            const result = await options(payload);
            if (++count === (method === 'send' ? 1 : 2)) {
              arrived.resolve();
              await held.promise;
            }
            return result;
          };
          const pending = attempt[method]();
          await Promise.race([arrived.promise, pending.then(() => assert.fail('result not held'))]);
          session[field] = field === 'generation' ? 2 : randomUUID();
          transport.options = options;
          // A newer generation can finish first at the very same ID.
          if (field === 'generation') {
            if (method === 'send') assert.deepEqual(await options(capture), evidence);
            else assert.deepEqual(directFields((await transport.read(ref.path)).data()), input.profile);
          }
          if (reject) {
            held.reject(new Error('late'));
            await assert.rejects(pending, /late/);
          } else {
            held.resolve();
            assert.equal(await pending, false);
          }
          session[field] = original;
        }
      }

      const expected = [...onlyReserve, ['saveParentAthleteProfile', profileId]];
      if (mode === 'no-commit') {
        await records.patch(team, { athleteProfilesEnabled: false });
        await assert.rejects(attempt.send(), seasonCode('season-off'));
        await assert.rejects(attempt.check(), denied('permission-denied'));
        assert.ok((await ref.get()).updateTime.isEqual(updated.updateTime));
        await records.remove(ref);
        await assert.rejects(attempt.check(), denied('permission-denied'));
        assert.equal((await ref.get()).exists, false);
        assert.deepEqual(mutations, expected);
        continue;
      }
      if (mode === 'merge') await assert.rejects(attempt.send(), /lost reply/);
      else assert.equal(await attempt.send(), true);
      const saved = await observe();
      assert.ok(saved.createTime.isEqual(reservation.createTime));
      assert.ok(!saved.updateTime.isEqual(updated.updateTime));
      assert.equal(saved.get('mediaUploadReservation'), undefined);
      await assert.rejects(options(capture), denied('permission-denied'));
      const { baseline } = await options({ profileId, editor: true });
      assert.deepEqual(baseline.createTime, evidence.createTime);
      assert.deepEqual(baseline.updateTime, stamp(saved.updateTime));
      assert.deepEqual((await options({ profileId })).baseline, baseline);
      const read = transport.read;
      if (mode === 'merge') {
        transport.read = async () => { throw new Error('offline'); };
        await assert.rejects(attempt.check(), /offline/);
        transport.read = read;
        assert.equal(await attempt.check(), true);
        await staleOperations('check');
        for (const flag of ['fromCache', 'hasPendingWrites']) {
          transport.read = async path => {
            const snap = await read(path);
            return { id: snap.id, exists: () => true, data: () => snap.data(), metadata: { [flag]: true } };
          };
          assert.equal(await attempt.check(), false);
        }
        transport.read = read;
        await records.patch(ref, { bio: { position: 'changed' } });
        assert.equal(await attempt.check(), false);
        await records.patch(ref, { bio: input.profile.bio });
      }
      assert.equal(await attempt.check(), true);
      const replace = async () => {
        await records.remove(ref);
        await records.create(ref.path, saved.data());
      };
      if (mode === 'merge') await replace();
      else transport.read = async path => {
        const snap = await read(path);
        await replace();
        return snap;
      };
      assert.equal(await attempt.check(), false);
      const replacement = await observe();
      assert.deepEqual(replacement.data(), saved.data());
      assert.ok(!replacement.createTime.isEqual(saved.createTime));
      assert.equal(await attempt.check(), false);
      assert.ok((await ref.get()).updateTime.isEqual(replacement.updateTime));
      assert.deepEqual(mutations, expected);
      assert.deepEqual(sdk.routes, []);
    }
  });
});
