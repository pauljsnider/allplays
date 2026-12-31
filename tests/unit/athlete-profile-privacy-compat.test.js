import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import {
    Timestamp, collection, deleteDoc, deleteField, doc, getDocFromServer, getDocsFromServer,
    query, setDoc, updateDoc, where, writeBatch
} from 'firebase/firestore';
import { deleteObject, getBytes, getMetadata, listAll, ref, updateMetadata, uploadBytes } from 'firebase/storage';
import { buildCertificateDefaultsCompatibilityRules } from '../../scripts/build-certificate-defaults-compat-rules.mjs';
import { bindAthleteSdkWriters } from '../support/athlete-profile-sdk-writer.js';
import { compactFirestoreRules } from '../../scripts/compact-firestore-rules.mjs';

const source = (path) => readFileSync(new URL('../../' + path, import.meta.url), 'utf8');
const final = source('firestore.rules');
const compatibility = buildCertificateDefaultsCompatibilityRules(final);
const storage = source('storage.rules');
const hosts = [process.env.FIRESTORE_EMULATOR_HOST, process.env.FIREBASE_STORAGE_EMULATOR_HOST];
const initialize = (rules) => {
    if (!hosts.every((host) => /^(127\.0\.0\.1|localhost|\[::1\]):[1-9]\d*$/.test(host ?? ''))) {
        throw new Error('Athlete privacy rules use only loopback emulators.');
    }
    return initializeTestEnvironment({ projectId: 'demo-allplays', firestore: { rules }, storage: { rules: storage } });
};
const uid = 'athlete-fixture-parent';
const id = 'athlete-hold-fixture';
const sibling = 'athlete-sibling-fixture';
const profile = (key = id) => 'athleteProfiles/' + key;
const operation = 'athleteProfilePrivacyOperations/' + id;
const receipt = 'athleteProfilePrivacyReceipts/synthetic-receipt';
const policy = 'securityPolicies/verifiedEmail';
const object = (file = 'photo.png', key = id, user = uid) => `athlete-profile-media/${user}/${key}/${file}`;
const bytes = Uint8Array.of(1, 2, 3);
const mime = { contentType: 'image/png' };
const privateProfile = { parentUserId: uid, privacy: 'private' };
const publicProfile = { ...privateProfile, privacy: 'public' };
const held = { ...publicProfile, mediaHold: true };
const pending = { parentUserId: uid };
const bound = { ...pending, boundUpdateTime: Timestamp.fromMillis(1000) };
const deny = (promise) => expect(promise).rejects.toMatchObject({ code: 'permission-denied' });
const denyStorage = (promise) => expect(promise).rejects.toMatchObject({ code: 'storage/unauthorized' });

describe.skipIf(hosts.every((host) => !host))('athlete privacy rules artifact parity', () => {
    afterAll(async () => { await (await initialize(final)).cleanup(); }, 60000);

    describe.each([
        ['raw final', final], ['compact final', compactFirestoreRules(final)],
        ['raw compatibility', compatibility], ['compact compatibility', compactFirestoreRules(compatibility)]
    ])('%s', (_variant, rules) => {
        let env;
        let adminApp;
        const bindOperation = async (key = id) => {
            const stored = await getFirestore(adminApp).doc(profile(key)).get();
            const { seconds, nanoseconds } = stored.updateTime;
            await seed({ ['athleteProfilePrivacyOperations/' + key]: {
                ...pending, boundUpdateTime: new Timestamp(seconds, nanoseconds)
            } });
            return stored.updateTime;
        };
        const touched = new Set();
        const seed = (changes) => env.withSecurityRulesDisabled(async (ctx) => {
            const db = ctx.firestore();
            const batch = writeBatch(db);
            for (const [path, value] of Object.entries(changes)) {
                touched.add(path);
                if (value === null) batch.delete(doc(db, path));
                else batch.set(doc(db, path), value);
            }
            await batch.commit();
        });
        const inspect = async (path) => {
            let data;
            await env.withSecurityRulesDisabled(async (ctx) => {
                data = (await getDocFromServer(doc(ctx.firestore(), path))).data();
            });
            return data;
        };
        const clearObjects = () => env.withSecurityRulesDisabled(async (ctx) => {
            for (const user of [uid, 'athlete-other-parent']) {
                const folder = ref(ctx.storage(), 'athlete-profile-media/' + user);
                for (const prefix of (await listAll(folder)).prefixes) {
                    for (const item of (await listAll(prefix)).items) await deleteObject(item);
                }
            }
        });
        let originalPolicy;
        beforeAll(async () => {
            env = await initialize(rules);
            adminApp = initializeApp({ projectId: 'demo-allplays' }, 'athlete-privacy-artifact');
            originalPolicy = await inspect(policy);
        }, 60000);
        afterAll(async () => {
            if (!env) return;
            try {
                await clearObjects();
                await seed({ ...Object.fromEntries([...touched].map((path) => [path, null])), [policy]: originalPolicy ?? null });
            } finally {
                try { await env.cleanup(); } finally { if (adminApp) await deleteApp(adminApp); }
            }
        }, 60000);

        it('reserves the season setting without changing ordinary team edits or deletes', async () => {
            const admin = getFirestore(adminApp);
            const team = admin.doc('teams/' + randomUUID());
            const owner = randomUUID(), delegate = randomUUID(), global = randomUUID(), parent = randomUUID();
            const prefix = id => 'users/' + id;
            const globalDoc = admin.doc(prefix(global)), parentDoc = admin.doc(prefix(parent));
            const owned = new Map();
            const create = async (ref, data) => owned.set(ref, (await ref.create(data)).writeTime);
            const agreedPatch = async (db, ref, patch) => {
                const previous = owned.get(ref);
                await updateDoc(doc(db, ref.path), patch);
                const current = await ref.get();
                expect(current.updateTime.isEqual(previous)).toBe(false);
                expect(Object.fromEntries(Object.keys(patch).map(key => [key, current.get(key)]))).toEqual(patch);
                expect(current.createTime.isEqual(created)).toBe(true);
                owned.set(ref, current.updateTime);
            };
            const delegateEmail = delegate + '@fixture.invalid';
            const account = (id, email) => env.authenticatedContext(id, { email_verified: true, ...(email && { email }) }).firestore();
            let created;
            try {
                await create(globalDoc, { isAdmin: true });
                await create(parentDoc, { parentTeamIds: [team.id] });
                const ownerDb = account(owner);
                const original = { ownerId: owner, adminEmails: [delegateEmail], name: 'Synthetic' };
                for (const value of [true, false, null]) {
                    await deny(setDoc(doc(ownerDb, team.path), { ...original, athleteProfilesEnabled: value }));
                    expect((await team.get()).exists).toBe(false);
                }
                await setDoc(doc(ownerDb, team.path), original);
                const first = await team.get();
                created = first.createTime;
                owned.set(team, first.updateTime);
                const actors = [ownerDb, account(delegate, delegateEmail), account(global),
                    account(parent), account(randomUUID()), env.unauthenticatedContext().firestore()];
                for (const db of actors) {
                    await deny(updateDoc(doc(db, team.path), { athleteProfilesEnabled: false }));
                    expect((await team.get()).updateTime.isEqual(first.updateTime)).toBe(true);
                }
                owned.set(team, (await team.update({ athleteProfilesEnabled: false }, { lastUpdateTime: first.updateTime })).writeTime);
                for (const db of actors) {
                    for (const value of [true, null, deleteField()]) {
                        await deny(updateDoc(doc(db, team.path), { athleteProfilesEnabled: value }));
                    }
                    await deny(setDoc(doc(db, team.path), original));
                    const rejected = await team.get();
                    expect(rejected.updateTime.isEqual(owned.get(team))).toBe(true);
                    expect(rejected.get('athleteProfilesEnabled')).toBe(false);
                }
                await agreedPatch(actors[0], team, { name: 'Owner changed' });
                await agreedPatch(actors[1], team, { name: 'Delegate changed' });
                await agreedPatch(actors[2], team, { name: 'Admin changed', athleteProfilesEnabled: false });
                for (const db of actors.slice(3)) await deny(updateDoc(doc(db, team.path), { name: 'Not allowed' }));
                await deny(deleteDoc(doc(actors[0], team.path)));
                await deleteDoc(doc(actors[2], team.path));
                expect((await team.get()).exists).toBe(false);
            } finally {
                for (const [ref, version] of owned) await admin.runTransaction(async tx => {
                    const current = await tx.get(ref);
                    if (current.exists && current.updateTime.isEqual(version)) tx.delete(ref);
                });
            }
        }, 30000);

        it('keeps fresh client reads and writes scoped to the held profile (T1/T5)', async () => {
            await seed({ [profile()]: publicProfile, [profile(sibling)]: publicProfile });
            const owner = env.authenticatedContext(uid);
            const other = env.authenticatedContext('athlete-other-parent');
            await seed({ 'users/athlete-other-parent': { isAdmin: true } });
            const guest = env.unauthenticatedContext();
            const wrongPath = object('photo.png', id, 'athlete-other-parent');
            await env.withSecurityRulesDisabled(async (ctx) => {
                for (const path of [object(), object('photo.png', sibling), wrongPath]) {
                    await uploadBytes(ref(ctx.storage(), path), bytes, mime);
                }
            });
            const at = (ctx, path = object()) => ref(ctx.storage(), path);
            const read = async (ctx, path = object()) => {
                expect(new Uint8Array(await getBytes(at(ctx, path)))).toEqual(bytes);
                expect(await getMetadata(at(ctx, path))).toMatchObject({ size: 3, contentType: mime.contentType });
            };
            await read(guest);
            for (const [data, op] of [
                [held, pending], [held, bound],
                [held, { ...bound, status: 'failed', leaseExpiresAt: Timestamp.fromMillis(1) }],
                [{ ...held, mediaHold: null }, null], [{ ...held, mediaHold: false }, null],
                [publicProfile, pending]
            ]) {
                await seed({ [profile()]: data, [operation]: op });
                await read(owner);
                await read(guest, object('photo.png', sibling));
                for (const ctx of [other, guest]) {
                    await denyStorage(getBytes(at(ctx)));
                    await denyStorage(getMetadata(at(ctx)));
                }
                await denyStorage(getMetadata(at(other, wrongPath)));
                await denyStorage(uploadBytes(at(owner, object('new.png')), bytes, mime));
                await denyStorage(uploadBytes(at(owner), Uint8Array.of(9), mime));
                await denyStorage(updateMetadata(at(owner), { contentType: 'image/webp' }));
                await denyStorage(deleteObject(at(owner)));
                await denyStorage(listAll(at(owner, object(''))));
                await read(owner);
            }
            // Fresh requests from a switched session are independent of earlier results.
            await seed({ [profile()]: held, [operation]: pending });
            const ownerResult = read(owner); // request in the old session
            await denyStorage(getMetadata(at(other)));
            await ownerResult;
            const guestResult = getMetadata(at(guest)).catch((error) => error.code);
            await read(owner);
            expect(await guestResult).toBe('storage/unauthorized');
            await seed({ [profile()]: null });
            await denyStorage(getBytes(at(owner)));
            for (const data of [privateProfile, { parentUserId: uid, mediaUploadReservation: true }]) {
                await seed({ [profile()]: data, [operation]: null });
                await read(owner);
                await denyStorage(getBytes(at(guest)));
                await uploadBytes(at(owner, object('new.mp4')), bytes, { contentType: 'video/mp4' });
                await deleteObject(at(owner, object('new.mp4')));
            }
            await denyStorage(uploadBytes(at(owner, object('bad.txt')), bytes, { contentType: 'text/plain' }));
            await denyStorage(uploadBytes(at(owner, object('empty.png')), new Uint8Array(), mime));
            await updateDoc(doc(owner.firestore(), profile()), { privacy: 'public' });
            await read(guest);
            for (const ctx of [other, guest]) {
                await denyStorage(uploadBytes(at(ctx, object('new.png')), bytes, mime));
                await denyStorage(deleteObject(at(ctx)));
            }
            await denyStorage(uploadBytes(at(owner), bytes, mime));
            await denyStorage(updateMetadata(at(owner), { contentType: 'image/webp' }));
            await denyStorage(listAll(at(owner, object(''))));
            await read(owner);
            await clearObjects();
        }, 60000);

        it('binds edits, keeps server records private and guards recreation (T2/T3/T4)', async () => {
            await seed({ [profile()]: held, [operation]: pending, [receipt]: pending, [policy]: null });
            const db = env.authenticatedContext(uid).firestore();
            const guest = env.unauthenticatedContext().firestore();
            const other = env.authenticatedContext('athlete-other-parent').firestore();
            const record = doc(db, profile());
            const publicQuery = query(collection(guest, 'athleteProfiles'), where('privacy', '==', 'public'));
            for (const client of [db, other, guest]) {
                for (const path of [operation, receipt]) {
                    const server = doc(client, path);
                    await deny(getDocFromServer(server));
                    await deny(getDocsFromServer(collection(client, path.split('/')[0])));
                    await deny(setDoc(server, {}));
                    await deny(updateDoc(server, { parentUserId: 'athlete-other-parent' }));
                    await deny(deleteDoc(server));
                    const newPath = path.split('/')[0] + '/fresh';
                    touched.add(newPath);
                    await deny(setDoc(doc(client, newPath), pending));
                    expect(await inspect(path)).toEqual(pending);
                }
            }
            expect((await getDocsFromServer(publicQuery)).docs.some((snap) => snap.id === id)).toBe(true);
            for (const bad of [null, pending, { ...pending, boundUpdateTime: 1 }, { ...bound, parentUserId: 'another' }]) {
                await seed({ [operation]: bad });
                await deny(updateDoc(record, { privacy: 'private' }));
                expect(await inspect(profile())).toEqual(held);
            }
            const initialVersion = await bindOperation();
            for (const data of [{ mediaHold: false }, { mediaHold: null }, { mediaHold: deleteField() }]) {
                await deny(setDoc(record, data, { merge: true }));
            }
            await deny(setDoc(record, publicProfile));
            await deny(updateDoc(record, { parentUserId: 'another' }));
            await deny(updateDoc(doc(other, profile()), { privacy: 'private' }));
            await deny(updateDoc(record, { clips: [{ url: 'about:blank' }] }));
            const clips = Array.from({ length: 10 }, (_, i) => ({ url: 'https://example.invalid/' + i }));
            await deny(updateDoc(record, { clips: [...clips, clips[0]] }));
            await deny(updateDoc(record, { clips: [{ ...clips[0], label: 'x'.repeat(161) }] }));
            await updateDoc(record, { privacy: 'private', clips });
            expect((await getDocFromServer(record)).data()).toEqual({ ...held, privacy: 'private', clips });
            expect((await getDocsFromServer(publicQuery)).docs.some((snap) => snap.id === id)).toBe(false);
            const adminDoc = getFirestore(adminApp).doc(profile());
            const firstVersion = (await adminDoc.get()).updateTime;
            expect(firstVersion.toMillis()).toBeGreaterThan(initialVersion.toMillis());
            await updateDoc(record, { privacy: 'public' });
            expect((await adminDoc.get()).updateTime.toMillis()).toBeGreaterThan(firstVersion.toMillis());
            expect(await inspect(profile())).toEqual({ ...held, clips });
            await env.withSecurityRulesDisabled((ctx) => uploadBytes(ref(ctx.storage(), object()), bytes, mime));
            for (const op of [bound, pending]) {
                await seed({ [profile()]: held, [operation]: op });
                await deleteDoc(record);
                expect(await inspect(profile())).toBeUndefined();
                await denyStorage(getMetadata(ref(env.authenticatedContext(uid).storage(), object())));
                await deny(setDoc(record, privateProfile));
                await deny(setDoc(record, { parentUserId: uid, mediaUploadReservation: true }, { merge: true }));
                await deny(setDoc(doc(other, profile()), { parentUserId: 'athlete-other-parent' }));
            }
            await seed({ [operation]: null });
            await deny(setDoc(record, held));
            await setDoc(record, privateProfile);
            await deny(updateDoc(record, { mediaHold: true }));
            expect(await inspect(profile())).toEqual(privateProfile);
            await clearObjects();
        }, 60000);

        it('preserves claim and policy verification in each phase (T5)', async () => {
            const email = ['synthetic', 'example.invalid'].join('@');
            for (const [claims, gate, allowed] of [
                [{}, { mode: 'enforce' }, true],
                [{ email: null }, { mode: 'enforce' }, true],
                [{ email, email_verified: true }, { mode: 'enforce' }, true],
                [{ email, email_verification_exempt: true }, { mode: 'enforce' }, true],
                [{ email }, null, true],
                [{ email }, {}, true],
                [{ email }, { mode: 'observe' }, true],
                [{ email }, { mode: 'disabled' }, true],
                [{ email }, { mode: 'enforce', exemptUserIds: [uid] }, true],
                [{ email }, { mode: 'enforce' }, false]
            ]) {
                const ctx = env.authenticatedContext(uid, claims);
                const record = doc(ctx.firestore(), profile());
                const media = ref(ctx.storage(), object('verification.png'));
                for (const phase of ['ordinary', 'held', 'released']) {
                    const guarded = phase === 'held';
                    await seed({ [policy]: gate, [profile()]: guarded ? held : publicProfile, [operation]: guarded ? bound : null });
                    const edit = updateDoc(record, { privacy: 'private' });
                    if (allowed) await edit; else await deny(edit);
                    const upload = uploadBytes(media, bytes, mime);
                    if (allowed && !guarded) {
                        await upload;
                        await deleteObject(media);
                    } else {
                        await denyStorage(upload);
                    }
                    expect(await inspect(profile())).toEqual({
                        ...(guarded ? held : publicProfile), privacy: allowed ? 'private' : 'public'
                    });
                }
            }
            await seed({ [policy]: null });
        }, 60000);
        it.each([
            ['missing', null],
            ['default', {}],
            ['observe', { mode: 'observe' }],
            ['disabled', { mode: 'disabled' }],
            ['enforce with owner exemption', { mode: 'enforce', exemptUserIds: [uid] }]
        ])('saves ten clips after binding with %s verification policy', async (_mode, gate) => {
            const db = env.authenticatedContext(uid, { email: 'synthetic@example.invalid' }).firestore();
            const record = doc(db, profile());
            const clips = Array.from({ length: 10 }, (_, i) => ({
                url: 'https://example.invalid/' + i, title: 'Clip ' + i, label: 'Highlight',
                source: 'external', mediaType: 'link'
            }));
            const seedBound = async (data) => {
                await seed({ [policy]: gate, [profile()]: data, [operation]: pending });
                await bindOperation();
            };
            const before = { ...held, clips };
            await seedBound(before);
            const invalid = [...clips.slice(0, -1), { ...clips[9], url: 'about:blank' }];
            await deny(setDoc(record, { privacy: 'private', clips: invalid }, { merge: true }));
            await deny(setDoc(record, { privacy: 'private', clips: [...clips, clips[0]] }, { merge: true }));
            expect(await inspect(profile())).toEqual(before);

            // Test both write paths independently from a public, bound snapshot.
            await updateDoc(record, { privacy: 'private' });
            expect((await getDocFromServer(record)).data()).toEqual({ ...before, privacy: 'private' });

            await seedBound(held);
            await setDoc(record, { privacy: 'private', clips }, { merge: true });
            expect((await getDocFromServer(record)).data()).toEqual({ ...before, privacy: 'private' });
        }, 60000);

        it.each(['legacy', 'app'])('keeps %s saves and rollback working through the shared SDK writer (T6–T8)', async (editor) => {
            const ctx = env.authenticatedContext(uid);
            const db = ctx.firestore();
            const link = { teamId: 'athlete-compat-team', playerId: 'athlete-compat-player' };
            const user = { uid, parentOf: [link], parentPlayerKeys: [link.teamId + '::' + link.playerId] };
            const team = 'teams/' + link.teamId;
            const ownerDocs = query(collection(db, 'athleteProfiles'), where('parentUserId', '==', uid));
            const photo = new File([bytes], 'photo.png', { type: mime.contentType });
            const clip = new File([bytes], 'clip.mp4', { type: 'video/mp4' });
            const draft = {
                privacy: 'public', athlete: { headline: 'Synthetic athlete' }, bio: '',
                clips: [], selectedSeasonKeys: user.parentPlayerKeys
            };
            const seedOrdinary = {
                [team]: { ownerId: uid }, [team + '/players/' + link.playerId]: {},
                ['users/' + uid]: { parentOf: user.parentOf, parentPlayerKeys: user.parentPlayerKeys },
                [profile()]: null, [operation]: null, [policy]: null, [profile(sibling)]: privateProfile
            };
            await seed(seedOrdinary);
            const readableObjects = async () => {
                const paths = [];
                await env.withSecurityRulesDisabled(async (admin) => {
                    const st = admin.storage();
                    for (const folder of (await listAll(ref(st, 'athlete-profile-media/' + uid))).prefixes) {
                        for (const item of (await listAll(folder)).items) paths.push(item.fullPath);
                    }
                });
                return paths.sort();
            };
            const freshProfiles = async () => (await getDocsFromServer(ownerDocs)).docs.map((snap) => snap.id).sort();
            const baseline = await freshProfiles();
            const transition = (changes, action) => bindAthleteSdkWriters({
                context: ctx, uid, [action]: async () => seed(changes)
            });
            const write = bindAthleteSdkWriters({ context: ctx, uid });
            const uploadRequests = [{ id: 'pending-fixture-clip', file: clip, title: 'Clip' }];
            async function submit(writer, { profileId = null, data = draft, pending = false, reset = false } = {}) {
                if (editor === 'app') {
                    return (await writer.saveParentAthleteProfileDraft({
                        user, ...link, profileId, draft: pending ? {
                            ...data, clips: [{ id: uploadRequests[0].id, pendingUpload: true }]
                        } : data, profilePhotoFile: pending ? photo : null, resetProfilePhoto: reset,
                        highlightClipUploads: pending ? uploadRequests : []
                    })).profile;
                }
                // Same reserve → pending photo/clip → save → compensation order, with the
                // legacy page's explicit false on edit (the app omits isNewProfile).
                const options = { profileId: profileId ?? id, isNewProfile: !profileId };
                let reservation;
                const uploaded = [];
                try {
                    if (pending) {
                        reservation = options.isNewProfile
                            ? await writer.reserveAthleteProfileMediaOwnership(uid, options.profileId, { isNewProfile: true })
                            : await writer.reserveAthleteProfileMediaOwnership(uid, options.profileId);
                        const nextPhoto = await writer.uploadAthleteProfileMedia(uid, options.profileId, photo, { kind: 'profile-photo' });
                        uploaded.push(nextPhoto);
                        const nextClip = await writer.uploadAthleteProfileMedia(uid, options.profileId, clip, { kind: 'clip' });
                        uploaded.push(nextClip);
                        data = { ...data, profilePhoto: nextPhoto, clips: [{ ...nextClip, id: uploadRequests[0].id, source: 'upload' }] };
                    }
                    return await writer.saveAthleteProfile(uid, reset ? { ...data, profilePhoto: null } : data, options);
                } catch (error) {
                    await Promise.allSettled(uploaded.map(({ storagePath }) => writer.deleteAthleteProfileMediaByPath(storagePath)));
                    if (reservation?.created) await writer.releaseAthleteProfileMediaReservation(uid, options.profileId);
                    throw error;
                }
            }

            // Cancel both reservation forms, including the legacy missing-privacy stub.
            for (const options of [{ isNewProfile: true }, {}]) {
                if (!options.isNewProfile) await seed({ [profile()]: { ...privateProfile, mediaUploadReservation: true } });
                await write.reserveAthleteProfileMediaOwnership(uid, id, options);
                expect(await inspect(profile())).toEqual(expect.objectContaining({ mediaUploadReservation: true }));
                expect((await inspect(profile())).privacy).toBe(options.isNewProfile ? undefined : 'private');
                expect((await write.listAthleteProfilesForParent(uid)).some((row) => row.id === id)).toBe(false);
                expect(await write.releaseAthleteProfileMediaReservation(uid, id)).toBe(true);
                expect(await inspect(profile())).toBeUndefined();
            }
            const noMedia = await submit(write, { data: { ...draft, privacy: 'private' } });
            touched.add(profile(noMedia.id));
            expect(await inspect(profile(noMedia.id))).toMatchObject({ privacy: 'private', profilePhotoPath: null });
            // Simulate abandoning a new reservation marker over a previously committed profile.
            await write.reserveAthleteProfileMediaOwnership(uid, noMedia.id, { isNewProfile: true });
            expect(await write.releaseAthleteProfileMediaReservation(uid, noMedia.id)).toBe(true);
            expect(await write.releaseAthleteProfileMediaReservation(uid, noMedia.id)).toBe(false);
            expect(await inspect(profile(noMedia.id))).toMatchObject({ seasons: [{ gamesPlayed: 0 }] });
            expect(await inspect(profile(noMedia.id))).not.toHaveProperty('mediaUploadReservation');
            await deleteDoc(doc(db, profile(noMedia.id)));

            let dispatches = 0;
            const rollbackWriter = bindAthleteSdkWriters({
                context: ctx, uid,
                uploadCandidate: async (target, file, metadata) => {
                    if (++dispatches === 2) {
                        return uploadBytes(target, bytes, { contentType: 'text/plain' });
                    }
                    return uploadBytes(target, file, metadata);
                }
            });
            await denyStorage(submit(rollbackWriter, { pending: true }));
            expect(dispatches).toBe(2);
            expect(await freshProfiles()).toEqual(baseline);
            expect(await readableObjects()).toEqual([]);

            const { id: savedId } = await submit(write, { pending: true });
            const savedPath = profile(savedId);
            const savedOp = 'athleteProfilePrivacyOperations/' + savedId;
            touched.add(savedPath);
            const saved = await inspect(savedPath);
            expect(saved).toMatchObject({
                privacy: 'public', seasons: [{ ...link, gamesPlayed: 0 }],
                profilePhotoPath: expect.stringMatching(/^primary:\/\//),
                clips: [{ id: uploadRequests[0].id, source: 'upload', mediaType: 'video' }]
            });
            expect(saved).not.toHaveProperty('mediaUploadReservation');
            const objectPath = (path) => path.replace(/^primary:\/\//, '');
            const photoPath = objectPath(saved.profilePhotoPath);
            const clipPath = objectPath(saved.clips[0].storagePath);
            expect(await readableObjects()).toEqual([photoPath, clipPath].sort());
            expect((await write.listAthleteProfilesForParent(uid)).map((row) => row.id)).toContain(savedId);
            expect(await write.getAthleteProfile(savedId)).toMatchObject(saved);

            const { profilePhotoUrl: url, profilePhotoPath: storagePath, profilePhotoMimeType: mimeType } = saved;
            const reopened = { ...draft, profilePhoto: { url, storagePath, mimeType }, clips: saved.clips };
            const acquire = { [savedPath]: { ...saved, mediaHold: true }, [savedOp]: pending };
            await deny(submit(transition(acquire, 'beforeSet'), {
                profileId: savedId, data: { ...reopened, privacy: 'private' }
            }));
            expect(await inspect(savedPath)).toEqual(acquire[savedPath]);
            await bindOperation(savedId);
            await submit(write, { profileId: savedId, data: { ...reopened, privacy: 'private' } });
            const edited = await inspect(savedPath);
            expect(edited).toMatchObject({ mediaHold: true, privacy: 'private', profilePhotoPath: storagePath });
            expect(edited.updatedAt.toMillis()).toBeGreaterThan(saved.updatedAt.toMillis());
            await denyStorage(write.deleteAthleteProfileMediaByPath(storagePath));
            await updateDoc(doc(db, savedPath), { privacy: 'public' });
            const released = { ...edited, privacy: 'public' };
            delete released.mediaHold;
            await seed({ [savedPath]: released, [savedOp]: null });

            // Acquire the hold after the profile merge but before removed-photo cleanup.
            let cleanupDispatched = false;
            const lateHold = bindAthleteSdkWriters({ context: ctx, uid, beforeDelete: async () => {
                cleanupDispatched = true;
                const merged = await inspect(savedPath);
                expect(merged).toMatchObject({ privacy: 'private', profilePhotoPath: null });
                await seed({ [savedPath]: { ...merged, mediaHold: true }, [savedOp]: pending });
            } });
            await submit(lateHold, { profileId: savedId, data: { ...reopened, privacy: 'private' }, reset: true });
            expect(cleanupDispatched).toBe(true);
            const last = await inspect(savedPath);
            expect(last).toMatchObject({ mediaHold: true, privacy: 'private', profilePhotoPath: null, clips: saved.clips });
            expect(await readableObjects()).toEqual([photoPath, clipPath].sort());
            expect(await inspect(profile(sibling))).toEqual(privateProfile);
            await denyStorage(getMetadata(ref(env.unauthenticatedContext().storage(), photoPath)));
            delete last.mediaHold;
            await seed({ [savedPath]: last, [savedOp]: null });
            await write.deleteAthleteProfileMediaByPath(storagePath);
            await submit(write, { profileId: savedId, data: { ...draft, privacy: 'public' } });
            expect(await inspect(savedPath)).toMatchObject({ privacy: 'public', clips: [] });
            expect(await readableObjects()).toEqual([]);
            await deleteDoc(doc(db, savedPath));
        }, 60000);
    });
});
