'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { stripTypeScriptTypes } = require('node:module');
const { bucketNames, projectId, host, ports, isolatedAdmin, canonicalUrl, loopbackUrl } = require('./athlete-profile-privacy-local.cjs');
const adminApp = isolatedAdmin();
const db = adminApp.firestore();
const { initializeApp, deleteApp } = require('firebase/app');
const { getAuth, connectAuthEmulator, signInWithEmailAndPassword } = require('firebase/auth');
const { getFunctions, connectFunctionsEmulator, httpsCallable } = require('firebase/functions');
const fs = require('firebase/firestore');
const st = require('firebase/storage');
fs.setLogLevel('error');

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
  const world = setup(t), owner = await world.client({});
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
