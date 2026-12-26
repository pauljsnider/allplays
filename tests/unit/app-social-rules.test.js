import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
    assertFails,
    assertSucceeds,
    initializeTestEnvironment
} from '@firebase/rules-unit-testing';
import {
    collection,
    deleteField,
    doc,
    documentId,
    getDoc,
    getDocs,
    limit,
    orderBy,
    query,
    runTransaction,
    serverTimestamp,
    setDoc,
    Timestamp,
    updateDoc,
    where
} from 'firebase/firestore';

function rulesSource() {
    return readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8');
}

const immutableSocialPostScopeFields = [
    'authorId',
    'teamId',
    'teamIds',
    'visibility',
    'visibleUserIds',
    'createdAt',
    'route',
    'href',
    'snapshot'
];

const authorSocialPostContentFields = [
    'title',
    'detail',
    'caption',
    'media',
    'updatedAt'
];

const moderatorSocialPostFields = [
    'hidden',
    'hiddenBy',
    'hiddenAt',
    'reportCount',
    'lastReportedBy',
    'lastReportedAt',
    'moderationStatus',
    'moderationReason',
    'moderatedBy',
    'moderatedAt',
    'updatedAt'
];

const ownerPublicProfilePresentationFields = [
    'displayName',
    'fullName',
    'photoUrl',
    'updatedAt'
];

function hasOnly(values, allowed) {
    return values.every((value) => allowed.includes(value));
}

function hasAny(values, candidates) {
    return values.some((value) => candidates.includes(value));
}

function isAuthorSocialPostContentUpdateValid({ actorId, authorId, affectedKeys }) {
    return actorId === authorId &&
        !hasAny(affectedKeys, immutableSocialPostScopeFields) &&
        hasOnly(affectedKeys, authorSocialPostContentFields);
}

function isAuthorSocialPostHideUpdateValid({ actorId, authorId, affectedKeys, hidden, hiddenBy }) {
    return actorId === authorId &&
        !hasAny(affectedKeys, immutableSocialPostScopeFields) &&
        hasOnly(affectedKeys, ['hidden', 'hiddenBy', 'hiddenAt', 'updatedAt']) &&
        hidden === true &&
        hiddenBy === actorId;
}

function isModeratorSocialPostUpdateValid({ canModerate, affectedKeys }) {
    return canModerate &&
        !hasAny(affectedKeys, immutableSocialPostScopeFields) &&
        hasOnly(affectedKeys, moderatorSocialPostFields);
}

function isOwnerPublicProfilePresentationWriteValid({ affectedKeys, create = false }) {
    return hasOnly(affectedKeys, ownerPublicProfilePresentationFields) &&
        (create ? !hasAny(affectedKeys, ['discoveryTeamIds', 'emailHash']) : true);
}

function isOwnerUserEmailUpdateValid({ affectedKeys, nextEmail, authEmail }) {
    return !hasAny(affectedKeys, ['email']) ||
        String(nextEmail || '').toLowerCase() === String(authEmail || '').toLowerCase();
}

function isOwnerUserMembershipUpdateValid({ affectedKeys }) {
    return !hasAny(affectedKeys, ['parentOf', 'parentTeamIds', 'parentPlayerKeys', 'playerKeys', 'coachOf']);
}

describe('React app social Firestore rules', () => {
    it('adds least-privilege collections for social posts, reactions, comments, reports, and friendships', () => {
        const source = rulesSource();

        expect(source).toContain('function canReadSocialPost(data)');
        expect(source).toContain('function isSocialPostCreatePayloadValid(data)');
        expect(source).toContain('function isSocialPostPayloadPrivacySafe(data)');
        expect(source).toContain('function isCanonicalSocialPostRoute(value)');
        expect(source).toContain('function isSocialPostNavigationValid(data)');
        expect(source).toContain('function canModerateSocialPost(data)');
        expect(source).toContain('function socialPostImmutableScopeFields()');
        expect(source).toContain('function isSocialPostAuthorContentUpdateValid()');
        expect(source).toContain('function isSocialPostAuthorHideUpdateValid()');
        expect(source).toContain('function isSocialPostReactionAggregateUpdateValid(postId)');
        expect(source).toContain('function isSocialPostReactionCreateValid(postId, userId)');
        expect(source).toContain('function isSocialPostReactionDeleteValid(postId, userId)');
        expect(source).toContain('function isSocialPostModeratorUpdateValid()');
        expect(source).toContain('match /socialPosts/{postId}');
        expect(source).toContain('match /comments/{commentId}');
        expect(source).toContain('match /reactions/{userId}');
        expect(source).toContain('match /hiddenSocialPosts/{postId}');
        expect(source).toContain('allow get: if isOwner(userId);');
        expect(source).toContain('request.query.limit <= 200');
        expect(source).not.toContain('match /hiddenSocialPosts/{postId} {\n        allow read: if isOwner(userId);');
        expect(source).toContain('match /friendships/{friendshipId}');
        expect(source).toContain('match /socialReports/{reportId}');
        expect(source).toContain("request.auth.uid in data.get('visibleUserIds', [])");
        expect(source).toContain("data.get('teamId', '') != '' &&");
        expect(source).toContain("isTeamOwnerOrAdmin(data.get('teamId', ''))");
        expect(source).toContain('function isFriendshipMemberUpdatePayloadValid()');
        expect(source).toContain('isSocialPostReactionAggregateUpdateValid(postId) ||');
        expect(source).toContain(".affectedKeys().hasOnly(['like'])");
        expect(source).toContain('allow create: if isVerifiedForSensitiveWrite() && isSocialPostReactionCreateValid(postId, userId);');
        expect(source).toContain('allow delete: if isVerifiedForSensitiveWrite() && isSocialPostReactionDeleteValid(postId, userId);');
        expect(source).toContain("request.resource.data.get('postId', '') == postId");
        expect(source).toContain("request.resource.data.keys().hasOnly(['postId', 'hiddenAt'])");
        expect(source).toContain("data.get('href', null) == null");
        expect(source).toContain("snapshot.get('route', null) == route");
        expect(source).toContain("snapshot.get('href', null) == null");
        expect(source).toContain('isSocialPostNavigationValid(data)');
    });

    describe.skipIf(!process.env.FIRESTORE_EMULATOR_HOST)('social post navigation rules engine coverage', () => {
        let testEnv;

        beforeAll(async () => {
            testEnv = await initializeTestEnvironment({
                projectId: `allplays-social-navigation-rules-${Date.now()}`,
                firestore: { rules: rulesSource() }
            });
        }, 30_000);

        beforeEach(async () => {
            await testEnv.clearFirestore();
            await testEnv.withSecurityRulesDisabled(async (context) => {
                await setDoc(doc(context.firestore(), 'teams', 'team-1'), {
                    ownerId: 'owner-1',
                    adminEmails: []
                });
            });
        });

        afterAll(async () => {
            await testEnv?.cleanup();
        });

        function socialPostPayload(overrides = {}) {
            const route = Object.prototype.hasOwnProperty.call(overrides, 'route')
                ? overrides.route
                : '/teams/team-1';
            const href = Object.prototype.hasOwnProperty.call(overrides, 'href')
                ? overrides.href
                : null;
            const snapshotRoute = Object.prototype.hasOwnProperty.call(overrides, 'snapshotRoute')
                ? overrides.snapshotRoute
                : route;
            const snapshotHref = Object.prototype.hasOwnProperty.call(overrides, 'snapshotHref')
                ? overrides.snapshotHref
                : href;
            return {
                authorId: overrides.authorId || 'owner-1',
                type: 'team_media',
                visibility: overrides.visibility || 'team',
                title: 'Team update',
                detail: 'Team media · Bears',
                caption: '',
                teamId: Object.prototype.hasOwnProperty.call(overrides, 'teamId') ? overrides.teamId : 'team-1',
                teamIds: overrides.teamIds || ['team-1'],
                playerIds: [],
                playerNames: [],
                media: [],
                visibleUserIds: overrides.visibleUserIds || [overrides.authorId || 'owner-1'],
                route,
                href,
                snapshot: {
                    type: 'team_media',
                    title: 'Team update',
                    detail: 'Team media · Bears',
                    teamId: Object.prototype.hasOwnProperty.call(overrides, 'teamId') ? overrides.teamId : 'team-1',
                    playerIds: [],
                    playerNames: [],
                    route: snapshotRoute,
                    href: snapshotHref
                },
                hidden: false,
                reactionCounts: {},
                commentCount: 0,
                createdAt: Timestamp.now(),
                updatedAt: Timestamp.now()
            };
        }

        it('allows the team owner to create a post with a canonical app route', async () => {
            const db = testEnv.authenticatedContext('owner-1', {
                email: 'owner@example.com',
                email_verified: true
            }).firestore();

            await assertSucceeds(setDoc(doc(db, 'socialPosts', 'valid-team-post'), socialPostPayload()));
        });

        it('allows an authorized author to create a friend post without private contact fields', async () => {
            const db = testEnv.authenticatedContext('owner-1', {
                email: 'owner@example.com',
                email_verified: true
            }).firestore();

            await assertSucceeds(setDoc(doc(db, 'socialPosts', 'valid-friend-post'), socialPostPayload({
                visibility: 'friends',
                teamId: null,
                teamIds: [],
                visibleUserIds: ['owner-1', 'friend-1']
            })));
        });

        it.each([
            ['authorEmail', 'author@example.com'],
            ['email', 'author@example.com'],
            ['phone', '+15555550100'],
            ['phoneNumber', '+15555550100'],
            ['authorPhone', '+15555550100'],
            ['contactEmail', 'author@example.com'],
            ['contactPhone', '+15555550100']
        ])('denies an authorized team post create containing private contact field %s', async (field, value) => {
            const db = testEnv.authenticatedContext('owner-1', {
                email: 'owner@example.com',
                email_verified: true
            }).firestore();

            await assertFails(setDoc(doc(db, 'socialPosts', `private-create-${field}`), {
                ...socialPostPayload(),
                [field]: value
            }));
        });

        it.each([
            ['authorEmail', 'author@example.com'],
            ['email', 'author@example.com'],
            ['phone', '+15555550100'],
            ['phoneNumber', '+15555550100'],
            ['authorPhone', '+15555550100'],
            ['contactEmail', 'author@example.com'],
            ['contactPhone', '+15555550100']
        ])('denies an authorized author update that adds private contact field %s', async (field, value) => {
            await testEnv.withSecurityRulesDisabled(async (context) => {
                await setDoc(doc(context.firestore(), 'socialPosts', `private-update-${field}`), socialPostPayload());
            });
            const db = testEnv.authenticatedContext('owner-1', {
                email: 'owner@example.com',
                email_verified: true
            }).firestore();

            await assertFails(updateDoc(doc(db, 'socialPosts', `private-update-${field}`), {
                title: 'Updated team post',
                updatedAt: Timestamp.now(),
                [field]: value
            }));
        });

        it.each([
            ['team', {}],
            ['friend', { visibility: 'friends', teamId: null, teamIds: [], visibleUserIds: ['owner-1', 'friend-1'] }]
        ])('allows authorized %s post create and content update without private contact fields', async (label, overrides) => {
            const db = testEnv.authenticatedContext('owner-1', {
                email: 'owner@example.com',
                email_verified: true
            }).firestore();
            const postRef = doc(db, 'socialPosts', `valid-${label}-post-update`);

            await assertSucceeds(setDoc(postRef, socialPostPayload(overrides)));
            await assertSucceeds(updateDoc(postRef, {
                title: 'Updated team post',
                updatedAt: Timestamp.now()
            }));
        });

        it('denies an author content update while a historical private contact field remains', async () => {
            await testEnv.withSecurityRulesDisabled(async (context) => {
                await setDoc(doc(context.firestore(), 'socialPosts', 'historical-private-field'), {
                    ...socialPostPayload(),
                    authorEmail: 'author@example.com'
                });
            });
            const db = testEnv.authenticatedContext('owner-1', {
                email: 'owner@example.com',
                email_verified: true
            }).firestore();

            await assertFails(updateDoc(doc(db, 'socialPosts', 'historical-private-field'), {
                title: 'Updated team post',
                updatedAt: Timestamp.now()
            }));
        });

        it('allows the team owner to create a post with no navigation destination', async () => {
            const db = testEnv.authenticatedContext('owner-1', {
                email: 'owner@example.com',
                email_verified: true
            }).firestore();
            const payload = socialPostPayload({ route: null, snapshotRoute: null });
            delete payload.href;
            delete payload.snapshot.href;

            await assertSucceeds(setDoc(doc(db, 'socialPosts', 'post-without-navigation'), payload));
        });

        it('denies a cross-team caller even when the navigation route is canonical', async () => {
            const db = testEnv.authenticatedContext('outsider-1', {
                email: 'outsider@example.com',
                email_verified: true
            }).firestore();

            await assertFails(setDoc(doc(db, 'socialPosts', 'cross-team-post'), socialPostPayload({
                authorId: 'outsider-1'
            })));
        });

        it('denies a cross-team caller when the payload includes author contact metadata', async () => {
            const db = testEnv.authenticatedContext('outsider-1', {
                email: 'outsider@example.com',
                email_verified: true
            }).firestore();

            await assertFails(setDoc(doc(db, 'socialPosts', 'cross-team-contact-post'), {
                ...socialPostPayload({ authorId: 'outsider-1' }),
                authorEmail: 'outsider@example.com'
            }));
        });

        it.each([
            ['external route', { route: 'https://example.invalid/source', snapshotRoute: 'https://example.invalid/source' }],
            ['protocol-relative route', { route: '//example.invalid/source', snapshotRoute: '//example.invalid/source' }],
            ['backslash route', { route: '/\\example.invalid/source', snapshotRoute: '/\\example.invalid/source' }],
            ['control-character route', { route: '/teams/team-1\nnext', snapshotRoute: '/teams/team-1\nnext' }],
            ['stored href', { href: 'mailto:team@example.invalid', snapshotHref: 'mailto:team@example.invalid' }],
            ['mismatched snapshot route', { snapshotRoute: '/teams/team-2' }],
            ['mismatched snapshot href', { snapshotHref: 'https://example.invalid/source' }]
        ])('denies %s navigation values from an otherwise authorized author', async (_label, overrides) => {
            const db = testEnv.authenticatedContext('owner-1', {
                email: 'owner@example.com',
                email_verified: true
            }).firestore();

            await assertFails(setDoc(doc(db, 'socialPosts', `invalid-${_label.replaceAll(' ', '-')}`), socialPostPayload(overrides)));
        });
    });

    describe.skipIf(!process.env.FIRESTORE_EMULATOR_HOST)('social reaction and viewer hide rules engine coverage', () => {
        let testEnv;

        beforeAll(async () => {
            testEnv = await initializeTestEnvironment({
                projectId: `allplays-social-interactions-rules-${Date.now()}`,
                firestore: {
                    rules: rulesSource()
                }
            });
        }, 30_000);

        beforeEach(async () => {
            await testEnv.clearFirestore();
            await testEnv.withSecurityRulesDisabled(async (context) => {
                await setDoc(doc(context.firestore(), 'socialPosts', 'post-1'), {
                    authorId: 'author-1',
                    type: 'manual_post',
                    visibility: 'friends',
                    title: 'Visible post',
                    visibleUserIds: ['author-1', 'viewer-1'],
                    teamIds: [],
                    playerIds: [],
                    playerNames: [],
                    media: [],
                    hidden: false,
                    reactionCounts: {},
                    createdAt: Timestamp.now(),
                    updatedAt: Timestamp.now()
                });
            });
        });

        afterAll(async () => {
            await testEnv?.cleanup();
        });

        function viewerDb(uid = 'viewer-1') {
            return testEnv.authenticatedContext(uid, { email: `${uid}@example.com` }).firestore();
        }

        async function toggleLike(db, liked) {
            const postRef = doc(db, 'socialPosts', 'post-1');
            const reactionRef = doc(db, 'socialPosts', 'post-1', 'reactions', 'viewer-1');
            await runTransaction(db, async (transaction) => {
                const postSnapshot = await transaction.get(postRef);
                const previousCount = postSnapshot.data().reactionCounts?.like || 0;
                if (liked) {
                    transaction.set(reactionRef, {
                        userId: 'viewer-1',
                        reactionKey: 'like',
                        createdAt: Timestamp.now(),
                        updatedAt: Timestamp.now()
                    });
                } else {
                    transaction.delete(reactionRef);
                }
                transaction.update(postRef, {
                    'reactionCounts.like': liked ? previousCount + 1 : Math.max(0, previousCount - 1),
                    updatedAt: Timestamp.now()
                });
            });
        }

        it('requires like documents and aggregate counts to change atomically in both directions', async () => {
            const db = viewerDb();
            const reactionRef = doc(db, 'socialPosts', 'post-1', 'reactions', 'viewer-1');
            const postRef = doc(db, 'socialPosts', 'post-1');

            await assertFails(setDoc(reactionRef, {
                userId: 'viewer-1',
                reactionKey: 'like',
                createdAt: Timestamp.now(),
                updatedAt: Timestamp.now()
            }));
            await assertFails(updateDoc(postRef, {
                'reactionCounts.like': 1,
                updatedAt: Timestamp.now()
            }));

            await assertSucceeds(toggleLike(db, true));
            expect((await getDoc(postRef)).data().reactionCounts.like).toBe(1);
            expect((await getDoc(reactionRef)).exists()).toBe(true);

            await assertSucceeds(toggleLike(db, false));
            expect((await getDoc(postRef)).data().reactionCounts.like).toBe(0);
            expect((await getDoc(reactionRef)).exists()).toBe(false);
        });

        it('allows removing a legacy like when its aggregate count is missing', async () => {
            const db = viewerDb();
            const reactionRef = doc(db, 'socialPosts', 'post-1', 'reactions', 'viewer-1');
            const postRef = doc(db, 'socialPosts', 'post-1');

            await testEnv.withSecurityRulesDisabled(async (context) => {
                await setDoc(doc(context.firestore(), 'socialPosts', 'post-1', 'reactions', 'viewer-1'), {
                    userId: 'viewer-1',
                    reactionKey: 'like',
                    createdAt: Timestamp.now(),
                    updatedAt: Timestamp.now()
                });
            });

            await assertSucceeds(toggleLike(db, false));
            expect((await getDoc(postRef)).data().reactionCounts.like).toBe(0);
            expect((await getDoc(reactionRef)).exists()).toBe(false);
        });

        it('lets viewers hide posts only in their own private subcollection', async () => {
            const ownHideRef = doc(viewerDb(), 'users', 'viewer-1', 'hiddenSocialPosts', 'post-1');
            const otherHideRef = doc(viewerDb(), 'users', 'other-user', 'hiddenSocialPosts', 'post-1');

            await assertSucceeds(setDoc(ownHideRef, {
                postId: 'post-1',
                hiddenAt: Timestamp.now()
            }));
            await assertFails(setDoc(otherHideRef, {
                postId: 'post-1',
                hiddenAt: Timestamp.now()
            }));
        });

        it('allows legacy owner pages while bounding hidden-post list reads', async () => {
            await testEnv.withSecurityRulesDisabled(async (context) => {
                const adminDb = context.firestore();
                await Promise.all(Array.from({ length: 11 }, (_, index) => setDoc(
                    doc(adminDb, 'users', 'viewer-1', 'hiddenSocialPosts', `post-${index}`),
                    { postId: `post-${index}`, hiddenAt: Timestamp.now() }
                )));
            });
            const ownerDb = viewerDb();
            const otherDb = viewerDb('other-user');
            const unauthenticatedDb = testEnv.unauthenticatedContext().firestore();
            const ownerHides = collection(ownerDb, 'users', 'viewer-1', 'hiddenSocialPosts');
            const otherUserHides = collection(otherDb, 'users', 'viewer-1', 'hiddenSocialPosts');
            const candidateIds = Array.from({ length: 10 }, (_, index) => `post-${index}`);

            await assertSucceeds(getDoc(doc(ownerDb, 'users', 'viewer-1', 'hiddenSocialPosts', 'post-0')));
            await assertFails(getDoc(doc(otherDb, 'users', 'viewer-1', 'hiddenSocialPosts', 'post-0')));
            expect((await assertSucceeds(getDocs(query(
                ownerHides,
                where(documentId(), 'in', candidateIds),
                limit(10)
            )))).size).toBe(10);
            expect((await assertSucceeds(getDocs(query(ownerHides, limit(200))))).size).toBe(11);
            await assertFails(getDocs(ownerHides));
            await assertFails(getDocs(query(ownerHides, limit(201))));
            await assertFails(getDocs(query(
                collection(unauthenticatedDb, 'users', 'viewer-1', 'hiddenSocialPosts'),
                where(documentId(), 'in', candidateIds),
                limit(10)
            )));
            await assertFails(getDocs(query(
                otherUserHides,
                where(documentId(), 'in', candidateIds),
                limit(10)
            )));
        });

        it('allows bounded visible-user and team feed queries that exclude globally hidden posts', async () => {
            await testEnv.withSecurityRulesDisabled(async (context) => {
                const adminDb = context.firestore();
                await setDoc(doc(adminDb, 'users', 'viewer-1'), {
                    isAdmin: false,
                    parentTeamIds: ['team-1']
                });
                await setDoc(doc(adminDb, 'teams', 'team-1'), {
                    ownerId: 'owner-1',
                    adminEmails: []
                });
                await setDoc(doc(adminDb, 'socialPosts', 'post-team'), {
                    authorId: 'author-1',
                    visibleUserIds: [],
                    teamId: 'team-1',
                    teamIds: ['team-1'],
                    hidden: false,
                    createdAt: Timestamp.now()
                });
                await setDoc(doc(adminDb, 'socialPosts', 'post-hidden'), {
                    authorId: 'author-1',
                    visibleUserIds: ['viewer-1'],
                    teamId: 'team-1',
                    teamIds: ['team-1'],
                    hidden: true,
                    createdAt: Timestamp.now()
                });
            });
            const db = viewerDb();
            const posts = collection(db, 'socialPosts');
            const visibleUserFeed = query(
                posts,
                where('visibleUserIds', 'array-contains', 'viewer-1'),
                where('hidden', '==', false),
                orderBy('createdAt', 'desc'),
                limit(30)
            );
            const teamFeed = query(
                posts,
                where('teamId', '==', 'team-1'),
                where('hidden', '==', false),
                orderBy('createdAt', 'desc'),
                limit(12)
            );

            expect((await assertSucceeds(getDocs(visibleUserFeed))).size).toBe(1);
            expect((await assertSucceeds(getDocs(teamFeed))).size).toBe(1);
        });
    });

    it('denies direct friend invite friendship creation and update paths', () => {
        const source = rulesSource();

        expect(source).not.toContain('function isFriendInviteAcceptedFriendshipCreateValid');
        expect(source).not.toContain('function isFriendInviteAcceptedFriendshipUpdateValid');
        expect(source).toContain(
            'allow create: if isVerifiedForSensitiveWrite() &&\n' +
            '                       isFriendshipCreatePayloadValid(friendshipId, request.resource.data);'
        );
        expect(source).toContain(
            'allow update: if (isVerifiedForSensitiveWrite() &&\n' +
            '                     (isFriendshipMemberUpdatePayloadValid() ||'
        );
        expect(source).not.toContain('isFriendInviteAcceptedFriendshipUpdateValid(friendshipId)');
    });

    it('prevents member updates from reactivating blocked friendships', () => {
        const source = rulesSource();

        expect(source).toContain("resource.data.get('status', '') != 'blocked'");
        expect(source).toContain("request.resource.data.diff(resource.data).affectedKeys().hasOnly([\n               'requesterId',");
        expect(source).toContain("request.resource.data.get('requesterId', '') == resource.data.get('requesterId', '')");
        expect(source).toContain("request.resource.data.get('recipientId', '') == resource.data.get('recipientId', '')");
        expect(source).toContain('isFriendshipStatusTransitionValid()');
        expect(source).toContain("request.auth.uid == resource.data.get('recipientId', '')");
        expect(source).toContain("request.resource.data.get('blockedBy', resource.data.get('blockedBy', [])) == resource.data.get('blockedBy', [])");
        expect(source).toContain("request.resource.data.get('status', '') == 'blocked'");
        expect(source).toContain("request.auth.uid in request.resource.data.get('blockedBy', [])");
        expect(source).toContain(
            'allow update: if (isVerifiedForSensitiveWrite() &&\n' +
            '                     (isFriendshipMemberUpdatePayloadValid() ||'
        );
        expect(source).not.toContain('isFriendInviteAcceptedFriendshipUpdateValid(friendshipId)');
    });

    it('excludes friend invites from every direct access-code redemption path', () => {
        const source = rulesSource();

        expect(source).not.toContain('function isFriendInviteRedemptionUpdate()');
        expect(source).not.toContain('isFriendInviteRedemptionUpdate() ||');
        expect(source).toContain("resource.data.get('type', null) != 'friend_invite' &&");
    });

    it('removes the broad phone-only friend invite document read exception', () => {
        const source = rulesSource();

        expect(source).not.toContain('function canGetPhoneOnlyFriendInviteAccessCode');
        expect(source).toContain('allow get: if resource == null || canReadAccessCode(resource.data);');
        expect(source).toContain('allow list: if canReadAccessCode(resource.data);');
    });

    it('limits missing friendship reads to exact participant GET paths', () => {
        const source = rulesSource();

        expect(source).toContain('function canGetMissingFriendship(friendshipId)');
        expect(source).toContain('!exists(friendshipPath)');
        expect(source).toContain("friendshipId.matches('^' + request.auth.uid + '__.+$')");
        expect(source).toContain("friendshipId.matches('^.+__' + request.auth.uid + '$')");
        expect(source).toContain('allow get: if canGetMissingFriendship(friendshipId) ||');
        expect(source).toContain('function canListFriendship(data)');
        expect(source).toContain("data.get('requesterId', '') == request.auth.uid");
        expect(source).toContain("data.get('recipientId', '') == request.auth.uid");
        expect(source).toContain('allow list: if canListFriendship(resource.data) || isGlobalAdmin();');
    });

    it('locks down top-level users docs and routes discovery through projected public profiles', () => {
        const source = rulesSource();

        expect(source).toContain('match /publicUserProfiles/{userId}');
        expect(source).toContain('function canReadPublicUserProfile(userId, data)');
        expect(source).toContain("data.get('discoveryTeamIds', []).hasAny(currentUserPublicProfileTeamIds())");
        expect(source).toContain("get(publicProfilePath).data.get('discoveryTeamIds', [])");
        expect(source).toContain('return privateParentTeamIds.concat(projectedTeamIds);');
        expect(source).not.toContain("get(authIdentityPath).data.get('email', '').lower() == request.auth.token.email.lower()");
        expect(source).toContain('isAcceptedFriendOf(userId)');
        expect(source).toContain("get(friendshipPath).data.get('status', '') == 'accepted'");
        expect(source).toContain("data.keys().hasOnly(['displayName', 'fullName', 'photoUrl', 'discoveryTeamIds', 'emailHash', 'updatedAt'])");
        expect(source).toContain("!data.keys().hasAny(['email', 'phone', 'parentOf', 'parentTeamIds', 'parentPlayerKeys'])");
        expect(source).toContain('match /publicProfileStaffMemberships/{membershipId}');
        expect(source).toContain('allow read, write: if false;');
        expect(source).toContain('match /publicProfileAuthIdentities/{userId}');
        expect(source).toContain("function userMembershipFields()");
        expect(source).toContain("return ['parentOf', 'parentTeamIds', 'parentPlayerKeys', 'playerKeys', 'coachOf'];");
        expect(source).toContain("(isOwner(userId) && isOwnerUserCreatePayloadValid(request.resource.data))");
        expect(source).toContain("(isOwner(userId) && isOwnerUserUpdatePayloadValid())");
        expect(source).toContain('function isOwnerUserEmailAuthBound(data)');
        expect(source).toContain("data.email.lower() == request.auth.token.email.lower()");
        expect(source).toContain('let data = request.resource.data;\n      let keys = data.diff(resource.data).affectedKeys();');
        expect(source).toContain("(!keys.hasAny(['email']) ||");
        expect(source).toContain('allow get: if isGlobalAdmin() || isOwner(userId);');
        expect(source).toContain('allow list: if isBoundedGlobalAdminListQuery(100) || isOwner(userId);');
        expect(source).not.toContain('allow read: if true;  // Public profiles');

        expect(isOwnerUserEmailUpdateValid({
            affectedKeys: ['displayName', 'updatedAt'],
            nextEmail: 'forged@example.com',
            authEmail: 'owner@example.com'
        })).toBe(true);
        expect(isOwnerUserEmailUpdateValid({
            affectedKeys: ['email', 'updatedAt'],
            nextEmail: 'Owner@Example.com',
            authEmail: 'owner@example.com'
        })).toBe(true);
        expect(isOwnerUserEmailUpdateValid({
            affectedKeys: ['email', 'updatedAt'],
            nextEmail: 'forged@example.com',
            authEmail: 'owner@example.com'
        })).toBe(false);
        expect(isOwnerUserMembershipUpdateValid({
            affectedKeys: ['displayName', 'updatedAt']
        })).toBe(true);
        expect(isOwnerUserMembershipUpdateValid({
            affectedKeys: ['parentOf']
        })).toBe(false);
        expect(isOwnerUserMembershipUpdateValid({
            affectedKeys: ['parentTeamIds', 'parentPlayerKeys']
        })).toBe(false);
        expect(isOwnerUserMembershipUpdateValid({
            affectedKeys: ['coachOf']
        })).toBe(false);
    });

    it('defines the compound index for viewer-scoped profile timelines', () => {
        const indexes = JSON.parse(readFileSync(new URL('../../firestore.indexes.json', import.meta.url), 'utf8'));
        const profileTimelineIndex = indexes.indexes.find((index) =>
            index.collectionGroup === 'socialPosts' &&
            index.fields.some((field) => field.fieldPath === 'visibleUserIds' && field.arrayConfig === 'CONTAINS') &&
            index.fields.some((field) => field.fieldPath === 'authorId' && field.order === 'ASCENDING') &&
            index.fields.some((field) => field.fieldPath === 'hidden' && field.order === 'ASCENDING') &&
            index.fields.some((field) => field.fieldPath === 'createdAt' && field.order === 'DESCENDING')
        );

        expect(profileTimelineIndex).toBeTruthy();
    });

    it('prevents profile owners from forging public discovery team ids or email hashes', () => {
        const source = rulesSource();

        expect(source).toContain('function isOwnerPublicUserProfilePresentationCreateValid(userId)');
        expect(source).toContain('function isOwnerPublicUserProfilePresentationUpdateValid(userId)');
        expect(source).toContain("request.resource.data.keys().hasOnly(['displayName', 'fullName', 'photoUrl', 'updatedAt'])");
        expect(source).toContain("request.resource.data.diff(resource.data).affectedKeys().hasOnly(['displayName', 'fullName', 'photoUrl', 'updatedAt'])");
        expect(source).toContain("request.resource.data.get('discoveryTeamIds', resource.data.get('discoveryTeamIds', [])) == resource.data.get('discoveryTeamIds', [])");
        expect(source).toContain("request.resource.data.get('emailHash', resource.data.get('emailHash', null)) == resource.data.get('emailHash', null)");
        expect(source).toContain('allow create: if isVerifiedForSensitiveWrite() &&');
        expect(source).toContain('allow update: if isVerifiedForSensitiveWrite() &&');
        expect(source).toContain('((isGlobalAdmin() && isPublicUserProfilePayloadValid(userId, request.resource.data)) ||');
        expect(source).not.toContain('allow create, update: if (isGlobalAdmin() || isOwner(userId))');

        expect(isOwnerPublicProfilePresentationWriteValid({
            create: true,
            affectedKeys: ['displayName', 'fullName', 'photoUrl', 'updatedAt']
        })).toBe(true);
        expect(isOwnerPublicProfilePresentationWriteValid({
            create: true,
            affectedKeys: ['displayName', 'discoveryTeamIds', 'updatedAt']
        })).toBe(false);
        expect(isOwnerPublicProfilePresentationWriteValid({
            affectedKeys: ['emailHash', 'updatedAt']
        })).toBe(false);
        expect(isOwnerPublicProfilePresentationWriteValid({
            affectedKeys: ['discoveryTeamIds', 'updatedAt']
        })).toBe(false);
    });

    describe.skipIf(!process.env.FIRESTORE_EMULATOR_HOST)('public profile rules engine coverage', () => {
        let testEnv;

        beforeAll(async () => {
            testEnv = await initializeTestEnvironment({
                projectId: `allplays-public-profile-rules-${Date.now()}`,
                firestore: {
                    rules: rulesSource()
                }
            });
        }, 30_000);

        beforeEach(async () => {
            await testEnv.clearFirestore();
        });

        afterAll(async () => {
            await testEnv?.cleanup();
        });

        function profileRef(uid, context = testEnv.authenticatedContext(uid, { email: `${uid}@example.com` })) {
            return doc(context.firestore(), 'publicUserProfiles', uid);
        }

        async function seedPublicProfile(uid, data = {}) {
            await testEnv.withSecurityRulesDisabled(async (context) => {
                await setDoc(doc(context.firestore(), 'publicUserProfiles', uid), {
                    displayName: 'Owner',
                    fullName: 'Profile Owner',
                    photoUrl: null,
                    discoveryTeamIds: ['team-1'],
                    emailHash: 'trusted-hash',
                    updatedAt: serverTimestamp(),
                    ...data
                });
            });
        }

        it('allows owner presentation-only creates and merge updates', async () => {
            const owner = testEnv.authenticatedContext('owner-1', { email: 'owner-1@example.com' });

            await assertSucceeds(setDoc(profileRef('owner-1', owner), {
                displayName: 'Owner',
                fullName: 'Owner One',
                photoUrl: null,
                updatedAt: serverTimestamp()
            }));

            await assertSucceeds(setDoc(profileRef('owner-1', owner), {
                displayName: 'Owner Updated',
                updatedAt: serverTimestamp()
            }, { merge: true }));
        });

        it('denies arbitrary tracking photoUrl writes on users and publicUserProfiles while allowing null and approved URLs', async () => {
            const owner = testEnv.authenticatedContext('owner-avatar', { email: 'owner-avatar@example.com', email_verified: true });
            const ownerDb = owner.firestore();
            const approvedGoogle = 'https://lh3.googleusercontent.com/a/owner-avatar';
            const approvedStorage = 'https://firebasestorage.googleapis.com/v0/b/game-flow-c6311.firebasestorage.app/o/user-photos%2Fowner.jpg?alt=media';
            const trackingUrl = 'https://tracker.evil.example/pixel.png';
            const attackerBucket = 'https://firebasestorage.googleapis.com/v0/b/attacker.firebasestorage.app/o/pixel.png?alt=media';

            // Reject untrusted photoUrl creates on users/{uid} and publicUserProfiles/{uid}
            await assertFails(setDoc(doc(ownerDb, 'users', 'owner-avatar'), {
                email: 'owner-avatar@example.com',
                displayName: 'Owner',
                photoUrl: trackingUrl
            }));
            await assertFails(setDoc(profileRef('owner-avatar', owner), {
                displayName: 'Owner',
                fullName: 'Owner Avatar',
                photoUrl: trackingUrl,
                updatedAt: serverTimestamp()
            }));
            await assertFails(setDoc(profileRef('owner-avatar', owner), {
                displayName: 'Owner',
                fullName: 'Owner Avatar',
                photoUrl: attackerBucket,
                updatedAt: serverTimestamp()
            }));

            // Allow approved canonical URLs and null on both collections
            await assertSucceeds(setDoc(doc(ownerDb, 'users', 'owner-avatar'), {
                email: 'owner-avatar@example.com',
                displayName: 'Owner',
                photoUrl: approvedGoogle
            }));
            await assertSucceeds(setDoc(profileRef('owner-avatar', owner), {
                displayName: 'Owner',
                fullName: 'Owner Avatar',
                photoUrl: approvedStorage,
                updatedAt: serverTimestamp()
            }));

            // Reject updates introducing untrusted photoUrl on either document
            await assertFails(updateDoc(doc(ownerDb, 'users', 'owner-avatar'), {
                photoUrl: trackingUrl
            }));
            await assertFails(updateDoc(profileRef('owner-avatar', owner), {
                photoUrl: trackingUrl,
                updatedAt: serverTimestamp()
            }));

            // Allow clearing photoUrl to null
            await assertSucceeds(updateDoc(profileRef('owner-avatar', owner), {
                photoUrl: null,
                updatedAt: serverTimestamp()
            }));
        });

        it('lets profile owners save unrelated fields with a legacy photo and clear it', async () => {
            const uid = 'owner-old-avatar';
            const owner = testEnv.authenticatedContext(uid, { email: 'old@example.com', email_verified: true });
            const privateRef = doc(owner.firestore(), 'users', uid);
            const publicRef = profileRef(uid, owner);
            const photoUrl = 'https://unapproved.example/avatar.png';
            await seedPublicProfile(uid, { photoUrl });
            await testEnv.withSecurityRulesDisabled(async (context) => {
                await setDoc(doc(context.firestore(), 'users', uid), { photoUrl });
            });
            for (const ref of [publicRef, privateRef]) {
                await assertSucceeds(updateDoc(ref, { displayName: 'Updated' }));
                await assertSucceeds(updateDoc(ref, { photoUrl: '' }));
                await assertSucceeds(updateDoc(ref, { photoUrl: deleteField() }));
            }
        });

        it('denies owner creates and merge updates that write trusted discovery fields', async () => {
            const owner = testEnv.authenticatedContext('owner-2', { email: 'owner-2@example.com' });

            await assertFails(setDoc(profileRef('owner-2', owner), {
                displayName: 'Owner',
                fullName: 'Owner Two',
                discoveryTeamIds: ['forged-team'],
                updatedAt: serverTimestamp()
            }));

            await assertFails(setDoc(profileRef('owner-2', owner), {
                displayName: 'Owner',
                fullName: 'Owner Two',
                emailHash: 'forged-hash',
                updatedAt: serverTimestamp()
            }));

            await seedPublicProfile('owner-2');
            await assertFails(setDoc(profileRef('owner-2', owner), {
                discoveryTeamIds: ['forged-team'],
                updatedAt: serverTimestamp()
            }, { merge: true }));

            await assertFails(setDoc(profileRef('owner-2', owner), {
                emailHash: 'forged-hash',
                updatedAt: serverTimestamp()
            }, { merge: true }));
        });

        it('denies non-owner public profile updates', async () => {
            await seedPublicProfile('owner-3');
            const otherUser = testEnv.authenticatedContext('other-user', { email: 'other-user@example.com' });

            await assertFails(setDoc(profileRef('owner-3', otherUser), {
                displayName: 'Other User Edit',
                updatedAt: serverTimestamp()
            }, { merge: true }));
        });

        it('allows accepted friends without a shared team to read a public profile', async () => {
            await seedPublicProfile('profile-friend', { discoveryTeamIds: [] });
            await testEnv.withSecurityRulesDisabled(async (context) => {
                await setDoc(doc(context.firestore(), 'friendships', 'profile-friend__viewer-friend'), {
                    requesterId: 'profile-friend',
                    recipientId: 'viewer-friend',
                    memberIds: ['profile-friend', 'viewer-friend'],
                    status: 'accepted'
                });
            });

            const viewer = testEnv.authenticatedContext('viewer-friend', { email: 'viewer-friend@example.com' });
            await assertSucceeds(getDoc(profileRef('profile-friend', viewer)));
        });

        it.each([
            ['team owner', 'viewer-owner', 'team-owner'],
            ['email-based admin', 'viewer-admin', 'team-admin']
        ])('allows a %s without coachOf to query profiles sharing a projected team', async (
            _role,
            viewerId,
            teamId
        ) => {
            await seedPublicProfile(viewerId, { discoveryTeamIds: [teamId] });
            await seedPublicProfile(`profile-${teamId}`, { discoveryTeamIds: [teamId] });
            await testEnv.withSecurityRulesDisabled(async (context) => {
                await setDoc(doc(context.firestore(), 'users', viewerId), {
                    email: `${viewerId}@example.com`,
                    displayName: 'Projected staff viewer',
                    parentOf: [],
                    parentTeamIds: [],
                    parentPlayerKeys: [],
                    playerKeys: []
                });
            });

            const viewer = testEnv.authenticatedContext(viewerId, {
                email: `${viewerId}@example.com`
            });
            const profiles = await assertSucceeds(getDocs(query(
                collection(viewer.firestore(), 'publicUserProfiles'),
                where('discoveryTeamIds', 'array-contains', teamId),
                limit(20)
            )));

            expect(profiles.docs.map((entry) => entry.id).sort()).toEqual([
                `profile-${teamId}`,
                viewerId
            ].sort());
        });

        it('denies revoked staff access despite a stale identity record and old token', async () => {
            await seedPublicProfile('viewer-staff', { discoveryTeamIds: [] });
            await seedPublicProfile('profile-team-parent', { discoveryTeamIds: ['team-staff'] });
            await testEnv.withSecurityRulesDisabled(async (context) => {
                await setDoc(doc(context.firestore(), 'publicProfileAuthIdentities', 'viewer-staff'), {
                    email: 'old-admin@example.com'
                });
            });

            const oldIdentity = testEnv.authenticatedContext('viewer-staff', {
                email: 'old-admin@example.com'
            });
            await assertFails(getDoc(profileRef('profile-team-parent', oldIdentity)));
        });

        it('denies pending friends and unrelated users without a shared team', async () => {
            await seedPublicProfile('profile-private', { discoveryTeamIds: [] });
            await testEnv.withSecurityRulesDisabled(async (context) => {
                await setDoc(doc(context.firestore(), 'friendships', 'profile-private__viewer-pending'), {
                    requesterId: 'profile-private',
                    recipientId: 'viewer-pending',
                    memberIds: ['profile-private', 'viewer-pending'],
                    status: 'pending'
                });
            });

            const pendingViewer = testEnv.authenticatedContext('viewer-pending', { email: 'viewer-pending@example.com' });
            const unrelatedViewer = testEnv.authenticatedContext('viewer-unrelated', { email: 'viewer-unrelated@example.com' });
            await assertFails(getDoc(profileRef('profile-private', pendingViewer)));
            await assertFails(getDoc(profileRef('profile-private', unrelatedViewer)));
        });

        it('requires the recipient to accept before a requester can read a friend profile', async () => {
            const requesterId = 'profile-requester';
            const recipientId = 'profile-recipient';
            const friendshipId = [requesterId, recipientId].sort().join('__');
            await seedPublicProfile(recipientId, { discoveryTeamIds: [] });
            await testEnv.withSecurityRulesDisabled(async (context) => {
                await setDoc(doc(context.firestore(), 'friendships', friendshipId), {
                    requesterId,
                    recipientId,
                    memberIds: [requesterId, recipientId].sort(),
                    status: 'pending',
                    sharedTeamIds: [],
                    sharedTeamNames: [],
                    blockedBy: []
                });
            });

            const requesterDb = testEnv.authenticatedContext(requesterId, {
                email: 'profile-requester@example.com'
            }).firestore();
            const recipientDb = testEnv.authenticatedContext(recipientId, {
                email: 'profile-recipient@example.com'
            }).firestore();
            await assertFails(updateDoc(doc(requesterDb, 'friendships', friendshipId), {
                status: 'blocked'
            }));
            await assertFails(updateDoc(doc(requesterDb, 'friendships', friendshipId), {
                status: 'accepted'
            }));
            await assertFails(getDoc(doc(requesterDb, 'publicUserProfiles', recipientId)));

            await assertSucceeds(updateDoc(doc(recipientDb, 'friendships', friendshipId), {
                status: 'accepted'
            }));
            await assertSucceeds(getDoc(doc(requesterDb, 'publicUserProfiles', recipientId)));
        });

        it('denies owner writes to membership fields while allowing presentation profile updates', async () => {
            await testEnv.withSecurityRulesDisabled(async (context) => {
                await setDoc(doc(context.firestore(), 'users', 'owner-membership'), {
                    email: 'owner-membership@example.com',
                    displayName: 'Owner',
                    parentOf: [],
                    parentTeamIds: [],
                    parentPlayerKeys: []
                });
            });
            const owner = testEnv.authenticatedContext('owner-membership', { email: 'owner-membership@example.com' });
            const userRef = doc(owner.firestore(), 'users', 'owner-membership');

            await assertSucceeds(updateDoc(userRef, {
                displayName: 'Owner Updated'
            }));
            await assertFails(updateDoc(userRef, {
                parentOf: [{ teamId: 'team-1', playerId: 'player-1' }]
            }));
            await assertFails(updateDoc(userRef, {
                parentTeamIds: ['team-1'],
                parentPlayerKeys: ['team-1::player-1']
            }));
            await assertFails(updateDoc(userRef, {
                coachOf: ['team-1']
            }));
        });
    });

    describe.skipIf(!process.env.FIRESTORE_EMULATOR_HOST)('friend invite rules engine coverage', () => {
        let testEnv;

        beforeAll(async () => {
            testEnv = await initializeTestEnvironment({
                projectId: `allplays-friend-invite-rules-${Date.now()}`,
                firestore: {
                    rules: rulesSource()
                }
            });
        }, 30_000);

        beforeEach(async () => {
            await testEnv.clearFirestore();
        });

        afterAll(async () => {
            await testEnv?.cleanup();
        });

        function authenticatedDb(uid, { verified } = {}) {
            const claims = { email: `${uid}@example.com` };
            if (verified !== undefined) claims.email_verified = verified;
            return testEnv.authenticatedContext(uid, claims).firestore();
        }

        function accessCodePayload({ codeId, inviterId, inviteeId, email = `${inviteeId}@example.com`, phone = null }) {
            return {
                code: codeId,
                type: 'friend_invite',
                generatedBy: inviterId,
                email,
                phone,
                inviterProfile: {
                    displayName: 'Invite Sender',
                    fullName: 'Invite Sender',
                    photoUrl: null,
                    discoveryTeamIds: []
                },
                createdAt: Timestamp.fromMillis(Date.now() - 60_000),
                expiresAt: Timestamp.fromMillis(Date.now() + 86_400_000),
                used: false,
                usedBy: null,
                usedAt: null
            };
        }

        function acceptedFriendshipPayload({
            codeId,
            inviterId,
            inviteeId,
            existingFriendship = {},
            blockedBy = []
        }) {
            const now = Timestamp.now();
            return {
                requesterId: existingFriendship.requesterId || inviterId,
                recipientId: existingFriendship.recipientId || inviteeId,
                memberIds: existingFriendship.memberIds || [inviterId, inviteeId].sort(),
                status: 'accepted',
                sharedTeamIds: [],
                sharedTeamNames: [],
                blockedBy,
                source: 'friend_invite',
                inviteCodeId: codeId,
                createdAt: existingFriendship.createdAt || now,
                acceptedAt: now,
                respondedAt: now,
                updatedAt: now
            };
        }

        async function seedInvite({ codeId, inviterId, inviteeId, email, phone, friendship = null }) {
            await testEnv.withSecurityRulesDisabled(async (context) => {
                const db = context.firestore();
                await setDoc(
                    doc(db, 'accessCodes', codeId),
                    accessCodePayload({ codeId, inviterId, inviteeId, email, phone })
                );
                await setDoc(doc(db, 'users', inviteeId), {
                    email: `${inviteeId}@example.com`,
                    isAdmin: false
                });
                if (friendship) {
                    await setDoc(
                        doc(db, 'friendships', [inviterId, inviteeId].sort().join('__')),
                        friendship
                    );
                }
            });
        }

        async function redeemInviteTransaction(db, { codeId, inviterId, inviteeId, blockedBy = [] }) {
            const codeRef = doc(db, 'accessCodes', codeId);
            const friendshipRef = doc(db, 'friendships', [inviterId, inviteeId].sort().join('__'));

            return runTransaction(db, async (transaction) => {
                const codeSnapshot = await transaction.get(codeRef);
                const friendshipSnapshot = await transaction.get(friendshipRef);
                const existingFriendship = friendshipSnapshot.exists()
                    ? friendshipSnapshot.data()
                    : {};
                const acceptedFriendship = acceptedFriendshipPayload({
                    codeId,
                    inviterId,
                    inviteeId,
                    existingFriendship,
                    blockedBy
                });

                if (friendshipSnapshot.exists()) {
                    transaction.update(friendshipRef, acceptedFriendship);
                } else {
                    transaction.set(friendshipRef, acceptedFriendship);
                }
                transaction.update(codeRef, {
                    used: true,
                    usedBy: inviteeId,
                    usedAt: Timestamp.now()
                });

                return codeSnapshot.exists();
            });
        }

        it('denies direct friend invite redemption even when the caller is the intended email recipient', async () => {
            const inviterId = 'inviter-first';
            const inviteeId = 'invitee-first';
            const codeId = 'FRIENDFIRST';
            const inviteeDb = authenticatedDb(inviteeId);
            const friendshipId = [inviterId, inviteeId].sort().join('__');
            const friendshipRef = doc(inviteeDb, 'friendships', friendshipId);

            await seedInvite({ codeId, inviterId, inviteeId });

            const missingSnapshot = await assertSucceeds(getDoc(friendshipRef));
            expect(missingSnapshot.exists()).toBe(false);
            await assertFails(getDoc(doc(authenticatedDb('unrelated-user'), 'friendships', friendshipId)));
            await assertFails(getDocs(collection(inviteeDb, 'friendships')));

            await assertFails(redeemInviteTransaction(inviteeDb, { codeId, inviterId, inviteeId }));

            const createdSnapshot = await assertSucceeds(getDoc(friendshipRef));
            expect(createdSnapshot.exists()).toBe(false);
            const inviteSnapshot = await assertSucceeds(getDoc(doc(inviteeDb, 'accessCodes', codeId)));
            expect(inviteSnapshot.data()).toMatchObject({ used: false, usedBy: null, usedAt: null });
        });

        it('denies friendship creation from an already redeemed friend invite code', async () => {
            const inviterId = 'inviter-used-code';
            const inviteeId = 'invitee-used-code';
            const codeId = 'FRIENDUSED';
            const inviteeDb = authenticatedDb(inviteeId);
            const friendshipId = [inviterId, inviteeId].sort().join('__');
            const friendshipRef = doc(inviteeDb, 'friendships', friendshipId);

            await seedInvite({ codeId, inviterId, inviteeId });
            await testEnv.withSecurityRulesDisabled(async (context) => {
                await updateDoc(doc(context.firestore(), 'accessCodes', codeId), {
                    used: true,
                    usedBy: inviteeId,
                    usedAt: Timestamp.now()
                });
            });

            await assertFails(setDoc(friendshipRef, acceptedFriendshipPayload({
                codeId,
                inviterId,
                inviteeId
            })));

            const missingSnapshot = await assertSucceeds(getDoc(friendshipRef));
            expect(missingSnapshot.exists()).toBe(false);
        });

        it('denies an unrelated signed-in user raw phone-only invite reads and direct redemption', async () => {
            const inviterId = 'inviter-phone';
            const inviteeId = 'invitee-phone';
            const codeId = 'FRIENDPHONE';
            const inviteeDb = authenticatedDb(inviteeId);

            await seedInvite({
                codeId,
                inviterId,
                inviteeId,
                email: null,
                phone: '+15555550123'
            });

            await assertFails(getDoc(doc(inviteeDb, 'accessCodes', codeId)));
            await assertFails(getDocs(collection(inviteeDb, 'accessCodes')));
            await assertFails(redeemInviteTransaction(inviteeDb, { codeId, inviterId, inviteeId }));

            await testEnv.withSecurityRulesDisabled(async (context) => {
                const codeSnapshot = await getDoc(doc(context.firestore(), 'accessCodes', codeId));
                expect(codeSnapshot.data()).toMatchObject({
                    type: 'friend_invite',
                    email: null,
                    phone: '+15555550123',
                    used: false,
                    usedBy: null,
                    usedAt: null
                });
            });
        });

        it('denies direct invite-backed mutation of an existing pending friendship', async () => {
            const inviterId = 'inviter-pending';
            const inviteeId = 'invitee-pending';
            const codeId = 'FRIENDPENDING';
            const inviteeDb = authenticatedDb(inviteeId);
            const friendshipId = [inviterId, inviteeId].sort().join('__');
            const createdAt = Timestamp.fromMillis(Date.now() - 60_000);
            const pendingFriendship = {
                requesterId: inviterId,
                recipientId: inviteeId,
                memberIds: [inviterId, inviteeId].sort(),
                status: 'pending',
                sharedTeamIds: [],
                sharedTeamNames: [],
                blockedBy: [],
                createdAt,
                respondedAt: createdAt,
                updatedAt: createdAt
            };

            await seedInvite({ codeId, inviterId, inviteeId, friendship: pendingFriendship });

            await assertSucceeds(getDoc(doc(inviteeDb, 'friendships', friendshipId)));
            await assertFails(redeemInviteTransaction(inviteeDb, { codeId, inviterId, inviteeId }));

            const updatedSnapshot = await assertSucceeds(getDoc(doc(inviteeDb, 'friendships', friendshipId)));
            expect(updatedSnapshot.data()).toMatchObject({
                status: 'pending',
                createdAt
            });
        });

        it('keeps direct friend-invite redemption denied under verified-email enforcement', async () => {
            const createInviterId = 'enforce-create-inviter';
            const createInviteeId = 'enforce-create-invitee';
            const createCodeId = 'ENFORCECREATE';
            const createInviteeDb = authenticatedDb(createInviteeId, { verified: false });

            await seedInvite({
                codeId: createCodeId,
                inviterId: createInviterId,
                inviteeId: createInviteeId
            });
            await testEnv.withSecurityRulesDisabled(async (context) => {
                await setDoc(doc(context.firestore(), 'securityPolicies/verifiedEmail'), {
                    mode: 'enforce',
                    exemptUserIds: []
                });
            });

            await assertFails(redeemInviteTransaction(createInviteeDb, {
                codeId: createCodeId,
                inviterId: createInviterId,
                inviteeId: createInviteeId
            }));

            const updateInviterId = 'enforce-update-inviter';
            const updateInviteeId = 'enforce-update-invitee';
            const updateCodeId = 'ENFORCEUPDATE';
            const createdAt = Timestamp.fromMillis(Date.now() - 60_000);
            await seedInvite({
                codeId: updateCodeId,
                inviterId: updateInviterId,
                inviteeId: updateInviteeId,
                friendship: {
                    requesterId: updateInviterId,
                    recipientId: updateInviteeId,
                    memberIds: [updateInviterId, updateInviteeId].sort(),
                    status: 'pending',
                    sharedTeamIds: [],
                    sharedTeamNames: [],
                    blockedBy: [],
                    createdAt,
                    respondedAt: createdAt,
                    updatedAt: createdAt
                }
            });
            await assertFails(redeemInviteTransaction(
                authenticatedDb(updateInviteeId, { verified: false }),
                {
                    codeId: updateCodeId,
                    inviterId: updateInviterId,
                    inviteeId: updateInviteeId
                }
            ));

            const arbitraryRecipientId = 'enforce-arbitrary-recipient';
            const arbitraryFriendshipId = [createInviteeId, arbitraryRecipientId].sort().join('__');
            await assertFails(setDoc(doc(createInviteeDb, 'friendships', arbitraryFriendshipId), {
                requesterId: createInviteeId,
                recipientId: arbitraryRecipientId,
                memberIds: [createInviteeId, arbitraryRecipientId].sort(),
                status: 'pending'
            }));
            await assertFails(updateDoc(
                doc(createInviteeDb, 'friendships', [createInviterId, createInviteeId].sort().join('__')),
                { status: 'removed' }
            ));
        });

        it('denies blocked friendship redemption and leaves both documents unchanged', async () => {
            const inviterId = 'inviter-blocked';
            const inviteeId = 'invitee-blocked';
            const codeId = 'FRIENDBLOCKED';
            const inviteeDb = authenticatedDb(inviteeId);
            const friendshipId = [inviterId, inviteeId].sort().join('__');
            const createdAt = Timestamp.fromMillis(Date.now() - 60_000);
            const blockedFriendship = {
                requesterId: inviterId,
                recipientId: inviteeId,
                memberIds: [inviterId, inviteeId].sort(),
                status: 'blocked',
                sharedTeamIds: [],
                sharedTeamNames: [],
                blockedBy: [inviterId],
                createdAt,
                respondedAt: createdAt,
                updatedAt: createdAt
            };

            await seedInvite({ codeId, inviterId, inviteeId, friendship: blockedFriendship });

            await assertFails(redeemInviteTransaction(inviteeDb, {
                codeId,
                inviterId,
                inviteeId,
                blockedBy: []
            }));

            const friendshipSnapshot = await assertSucceeds(
                getDoc(doc(inviteeDb, 'friendships', friendshipId))
            );
            const codeSnapshot = await assertSucceeds(getDoc(doc(inviteeDb, 'accessCodes', codeId)));
            expect(friendshipSnapshot.data()).toMatchObject({
                status: 'blocked',
                blockedBy: [inviterId]
            });
            expect(codeSnapshot.data()).toMatchObject({
                used: false,
                usedBy: null,
                usedAt: null
            });
        });

        it('does not expose existing non-member friendships through deterministic path GETs', async () => {
            const attackerId = 'attacker-user';
            const otherId = 'other-user';
            const friendshipId = [attackerId, otherId].sort().join('__');

            await testEnv.withSecurityRulesDisabled(async (context) => {
                await setDoc(doc(context.firestore(), 'friendships', friendshipId), {
                    requesterId: 'member-a',
                    recipientId: 'member-b',
                    memberIds: ['member-a', 'member-b'],
                    status: 'accepted'
                });
            });

            await assertFails(getDoc(doc(authenticatedDb(attackerId), 'friendships', friendshipId)));
        });

        it('keeps quotas private and preserves installed-client sends and verified decisions', async () => {
            const requesterId = 'compat-sender';
            const recipientId = 'compat-recipient';
            const key = [requesterId, recipientId].sort().join('__');
            const requester = authenticatedDb(requesterId, { verified: true });
            const recipient = authenticatedDb(recipientId, { verified: true });
            const outsider = authenticatedDb('compat-outsider', { verified: true });
            const friendship = (db) => doc(db, 'friendships', key);

            await testEnv.withSecurityRulesDisabled(async (context) => {
                await setDoc(doc(context.firestore(), 'friendRequestRateLimits', 'existing'), { count: 1 });
                await setDoc(doc(context.firestore(), 'securityPolicies/verifiedEmail'), {
                    mode: 'enforce', exemptUserIds: []
                });
            });
            await assertFails(getDoc(doc(requester, 'friendRequestRateLimits', 'existing')));
            await assertFails(setDoc(doc(requester, 'friendRequestRateLimits', 'new'), { count: 1 }));
            await assertFails(updateDoc(doc(requester, 'friendRequestRateLimits', 'existing'), { count: 0 }));

            await assertSucceeds(setDoc(friendship(requester), {
                requesterId, recipientId, memberIds: [requesterId, recipientId].sort(),
                status: 'pending', sharedTeamIds: ['legacy-team'], blockedBy: []
            }));
            await assertFails(updateDoc(friendship(outsider), { status: 'accepted' }));
            await assertFails(updateDoc(friendship(authenticatedDb(recipientId, { verified: false })), { status: 'accepted' }));
            await assertSucceeds(updateDoc(friendship(recipient), { status: 'declined' }));
            await assertSucceeds(updateDoc(friendship(requester), { status: 'pending' }));
            await assertSucceeds(updateDoc(friendship(recipient), { status: 'accepted' }));
            await assertSucceeds(updateDoc(friendship(requester), { status: 'removed' }));
            await assertSucceeds(updateDoc(friendship(requester), { status: 'pending' }));
            await assertSucceeds(updateDoc(friendship(recipient), { status: 'blocked', blockedBy: [recipientId] }));
        });

        it('atomically bounds friend request races and rolls over persistent limits in Firestore', async () => {
            const require = createRequire(new URL('../../functions/package.json', import.meta.url));
            const { initializeApp, deleteApp } = require('firebase-admin/app');
            const { getFirestore, Timestamp: AdminTimestamp } = require('firebase-admin/firestore');
            const { createSendFriendRequestHandler, GENERIC_FRIEND_REQUEST_ERROR } = require('./friend-request-core.cjs');
            const app = initializeApp({ projectId: testEnv.projectId }, randomUUID());
            const firestore = getFirestore(app);
            let now = 1_700_000_000_000;
            class HttpsError extends Error {
                constructor(code, message) {
                    super(message);
                    this.code = code;
                }
            }
            const send = (requester, recipient, opts = {}) => createSendFriendRequestHandler({
                firestore, HttpsError, Timestamp: AdminTimestamp, nowMsFn: () => now,
                assertEmailVerified: async () => {},
                loadPublicUserProfileAuthIdentity: async () => ({ emailVerified: true }),
                requesterMaxRequests: 4, recipientMaxRequests: 1, ...opts
            })({ recipientId: recipient, sharedTeamIds: ['ignored-team'] }, { auth: { uid: requester } });
            const rejection = { code: 'failed-precondition', message: GENERIC_FRIEND_REQUEST_ERROR };
            try {
                const batch = firestore.batch();
                for (const id of ['alice', 'bob', 'casey', 'drew', 'elliot', 'fin']) {
                    batch.set(firestore.doc(`users/${id}`), { parentTeamIds: ['shared'] });
                }
                batch.set(firestore.doc('teams/shared'), { name: 'Shared' });
                await batch.commit();

                const duplicates = await Promise.all([send('alice', 'bob'), send('alice', 'bob')]);
                expect(duplicates).toEqual(Array(2).fill({ friendshipId: 'alice__bob', status: 'pending' }));
                const first = (await firestore.doc('friendships/alice__bob').get()).data();
                expect(first).toMatchObject({ requesterId: 'alice', sharedTeamIds: ['shared'], sharedTeamNames: ['Shared'] });

                const opposite = await Promise.allSettled([send('casey', 'drew'), send('drew', 'casey')]);
                expect(opposite.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
                expect(opposite.find(({ status }) => status === 'rejected').reason).toMatchObject(rejection);
                const direction = (await firestore.doc('friendships/casey__drew').get()).data().requesterId;
                expect(direction).toBe(opposite[0].status === 'fulfilled' ? 'casey' : 'drew');

                const contenders = await Promise.allSettled([send('alice', 'elliot'), send('fin', 'elliot')]);
                expect(contenders.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
                expect(contenders.find(({ status }) => status === 'rejected').reason).toMatchObject(rejection);
                const loser = contenders[0].status === 'rejected' ? 'alice' : 'fin';
                const loserKey = ['elliot', loser].sort().join('__');
                expect((await firestore.doc(`friendships/${loserKey}`).get()).exists).toBe(false);

                await expect(send('alice', 'bob')).resolves.toMatchObject({ status: 'pending' });
                await expect(send('alice', 'bob')).rejects.toMatchObject(rejection);
                expect((await firestore.doc('friendships/alice__bob').get()).data()).toEqual(first);

                now += 60 * 60 * 1000;
                await expect(send(loser, 'elliot')).resolves.toEqual({ friendshipId: loserKey, status: 'pending' });
            } finally {
                await firestore.terminate();
                await deleteApp(app);
            }
        }, 45_000);

        it('denies member updates that rewrite requester or recipient list keys', async () => {
            const requesterId = 'friend-key-requester';
            const recipientId = 'friend-key-recipient';
            const friendshipId = [requesterId, recipientId].sort().join('__');
            const recipientDb = authenticatedDb(recipientId);

            await testEnv.withSecurityRulesDisabled(async (context) => {
                await setDoc(doc(context.firestore(), 'friendships', friendshipId), {
                    requesterId,
                    recipientId,
                    memberIds: [requesterId, recipientId].sort(),
                    status: 'accepted',
                    sharedTeamIds: [],
                    sharedTeamNames: [],
                    blockedBy: []
                });
            });

            await assertFails(updateDoc(doc(recipientDb, 'friendships', friendshipId), {
                requesterId: recipientId
            }));
            await assertFails(updateDoc(doc(recipientDb, 'friendships', friendshipId), {
                recipientId: requesterId
            }));
            await assertSucceeds(updateDoc(doc(recipientDb, 'friendships', friendshipId), {
                status: 'removed'
            }));
        });

        it('lists friendships through requester and recipient equality queries only', async () => {
            const userId = 'friend-list-user';
            const userDb = authenticatedDb(userId);

            await testEnv.withSecurityRulesDisabled(async (context) => {
                const db = context.firestore();
                await setDoc(doc(db, 'friendships', 'friend-a__friend-list-user'), {
                    requesterId: 'friend-a',
                    recipientId: userId,
                    memberIds: ['friend-a', userId],
                    status: 'pending'
                });
                await setDoc(doc(db, 'friendships', 'friend-b__friend-list-user'), {
                    requesterId: userId,
                    recipientId: 'friend-b',
                    memberIds: [userId, 'friend-b'],
                    status: 'accepted'
                });
                await setDoc(doc(db, 'friendships', 'friend-c__friend-d'), {
                    requesterId: 'friend-c',
                    recipientId: 'friend-d',
                    memberIds: ['friend-c', 'friend-d'],
                    status: 'accepted'
                });
            });

            const requested = await assertSucceeds(getDocs(query(
                collection(userDb, 'friendships'),
                where('requesterId', '==', userId)
            )));
            const received = await assertSucceeds(getDocs(query(
                collection(userDb, 'friendships'),
                where('recipientId', '==', userId)
            )));

            expect(requested.docs.map((entry) => entry.id)).toEqual(['friend-b__friend-list-user']);
            expect(received.docs.map((entry) => entry.id)).toEqual(['friend-a__friend-list-user']);
            await assertFails(getDocs(collection(userDb, 'friendships')));
            await assertFails(getDocs(query(
                collection(userDb, 'friendships'),
                where('memberIds', 'array-contains', userId)
            )));
            await assertFails(getDocs(query(
                collection(userDb, 'friendships'),
                where('requesterId', '==', 'friend-c')
            )));
        });
    });

    it('locks author social post updates to content fields without changing original visibility scope', () => {
        const source = rulesSource();

        for (const field of immutableSocialPostScopeFields) {
            expect(source).toContain(`'${field}'`);
            expect(isAuthorSocialPostContentUpdateValid({
                actorId: 'author-1',
                authorId: 'author-1',
                affectedKeys: [field]
            })).toBe(false);
        }

        expect(source).toContain('!request.resource.data.diff(resource.data).affectedKeys().hasAny(socialPostImmutableScopeFields())');
        expect(source).toContain("request.resource.data.diff(resource.data).affectedKeys().hasOnly([\n               'title',");
        expect(isAuthorSocialPostContentUpdateValid({
            actorId: 'author-1',
            authorId: 'author-1',
            affectedKeys: ['title', 'detail', 'caption', 'media', 'updatedAt']
        })).toBe(true);
        expect(isAuthorSocialPostContentUpdateValid({
            actorId: 'author-1',
            authorId: 'author-1',
            affectedKeys: ['teamId', 'teamIds', 'updatedAt']
        })).toBe(false);
        expect(isAuthorSocialPostContentUpdateValid({
            actorId: 'author-1',
            authorId: 'author-1',
            affectedKeys: ['visibleUserIds', 'visibility', 'updatedAt']
        })).toBe(false);
    });

    it('allows authors to hide their own social posts without moderator permissions', () => {
        const source = rulesSource();

        expect(source).toContain('isSocialPostAuthorHideUpdateValid() ||');
        expect(source).toContain("request.resource.data.get('hidden', false) == true");
        expect(source).toContain("request.resource.data.get('hiddenBy', '') == request.auth.uid");
        expect(isAuthorSocialPostHideUpdateValid({
            actorId: 'author-1',
            authorId: 'author-1',
            affectedKeys: ['hidden', 'hiddenBy', 'hiddenAt', 'updatedAt'],
            hidden: true,
            hiddenBy: 'author-1'
        })).toBe(true);
        expect(isAuthorSocialPostHideUpdateValid({
            actorId: 'author-1',
            authorId: 'author-1',
            affectedKeys: ['hidden', 'hiddenBy', 'hiddenAt', 'updatedAt'],
            hidden: true,
            hiddenBy: 'other-user'
        })).toBe(false);
        expect(isAuthorSocialPostHideUpdateValid({
            actorId: 'author-1',
            authorId: 'author-1',
            affectedKeys: ['hidden', 'hiddenBy', 'hiddenAt', 'updatedAt'],
            hidden: false,
            hiddenBy: 'author-1'
        })).toBe(false);
        expect(isAuthorSocialPostHideUpdateValid({
            actorId: 'author-1',
            authorId: 'author-1',
            affectedKeys: ['hidden', 'hiddenBy', 'hiddenAt', 'teamIds', 'updatedAt'],
            hidden: true,
            hiddenBy: 'author-1'
        })).toBe(false);
        expect(isAuthorSocialPostHideUpdateValid({
            actorId: 'author-1',
            authorId: 'other-author',
            affectedKeys: ['hidden', 'hiddenBy', 'hiddenAt', 'updatedAt'],
            hidden: true,
            hiddenBy: 'author-1'
        })).toBe(false);
    });

    it('keeps moderator social post updates limited to hide and report metadata', () => {
        const source = rulesSource();

        expect(source).toContain('canModerateSocialPost(resource.data)');
        expect(source).toContain("request.resource.data.diff(resource.data).affectedKeys().hasOnly([\n               'hidden',");
        expect(isModeratorSocialPostUpdateValid({
            canModerate: true,
            affectedKeys: ['hidden', 'hiddenBy', 'hiddenAt', 'updatedAt']
        })).toBe(true);
        expect(isModeratorSocialPostUpdateValid({
            canModerate: true,
            affectedKeys: ['reportCount', 'lastReportedBy', 'lastReportedAt', 'updatedAt']
        })).toBe(true);
        expect(isModeratorSocialPostUpdateValid({
            canModerate: true,
            affectedKeys: ['hidden', 'teamIds', 'updatedAt']
        })).toBe(false);
        expect(isModeratorSocialPostUpdateValid({
            canModerate: false,
            affectedKeys: ['hidden', 'hiddenBy', 'hiddenAt', 'updatedAt']
        })).toBe(false);
    });
});
