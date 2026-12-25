import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import {
    assertFails,
    assertSucceeds,
    initializeTestEnvironment
} from '@firebase/rules-unit-testing';
import { deleteField, doc, getDoc, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore';

const rules = readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8');
const trustedPhoto = 'https://lh3.googleusercontent.com/a/trusted-photo';
const trustedDiagram = 'https://firebasestorage.googleapis.com/v0/b/game-flow-img.firebasestorage.app/o/drills%2Fdiagram.png?alt=media&token=token-1';
const attackerFirebaseDiagram = 'https://firebasestorage.googleapis.com/v0/b/attacker-owned.firebasestorage.app/o/drills%2Fdiagram.svg?alt=media';
const trustedDiagramForms = [
    trustedDiagram,
    'https://firebasestorage.googleapis.com/v0/b/game-flow-c6311.firebasestorage.app/o/drills%2Fprimary.png?alt=media',
    'https://storage.googleapis.com/game-flow-img.firebasestorage.app/drills/path-form.png',
    'https://storage.googleapis.com/download/storage/v1/b/game-flow-c6311.firebasestorage.app/o/drills%2Frest-form.png?alt=media',
    'https://game-flow-img.firebasestorage.app/drills/direct-form.png'
];

describe('stored image URL Firestore rule contracts', () => {
    it('requires canonical trusted live-chat photos and compatibility-aware drill diagram updates', () => {
        expect(rules).toContain('function hasCanonicalLiveChatSenderPhoto(data)');
        expect(rules).toContain('hasCanonicalLiveChatSenderPhoto(data)');
        expect(rules).toContain('function hasValidDrillDiagramUrls(data)');
        expect(rules).toContain('function hasSafeDrillDiagramUrlUpdate()');
        expect(rules).toContain('nextDiagramUrls.size() <= existingDiagramUrls.size()');
        expect(rules).toContain('nextDiagramUrls.hasOnly(existingDiagramUrls)');
        expect(rules).toContain('(game-flow-c6311|game-flow-img)[.]firebasestorage[.]app');
    });
});

describe.skipIf(!process.env.FIRESTORE_EMULATOR_HOST)('stored image URL rules engine coverage', () => {
    let testEnv;

    beforeAll(async () => {
        testEnv = await initializeTestEnvironment({
            projectId: `allplays-stored-xss-media-${Date.now()}`,
            firestore: { rules }
        });
    }, 60000);

    beforeEach(async () => {
        await testEnv.clearFirestore();
        await testEnv.withSecurityRulesDisabled(async (context) => {
            const db = context.firestore();
            await setDoc(doc(db, 'teams/team-1'), {
                ownerId: 'owner-1',
                adminEmails: [],
                isPublic: true
            });
            await setDoc(doc(db, 'teams/team-2'), {
                ownerId: 'owner-2',
                adminEmails: [],
                isPublic: true
            });
            await setDoc(doc(db, 'users/owner-1'), {
                displayName: 'Owner One',
                photoUrl: trustedPhoto
            });
            await setDoc(doc(db, 'teams/team-1/games/game-1'), {
                shareable: true,
                visibility: 'public'
            });
            await setDoc(doc(db, 'drillLibrary/legacy-drill'), {
                source: 'custom',
                teamId: 'team-1',
                createdBy: 'owner-1',
                title: 'Legacy drill',
                publishedToCommunity: false,
                youtubeUrl: 'javascript:alert(1)',
                attribution: {
                    source: 'Legacy source',
                    license: '',
                    url: '//legacy.example/source'
                },
                diagramUrls: ['javascript:alert(1)', attackerFirebaseDiagram, 'https://legacy.example/diagram.png']
            });
        });
    });

    afterAll(async () => {
        await testEnv?.cleanup();
    });

    function ownerDb(picture = trustedPhoto) {
        return testEnv.authenticatedContext('owner-1', {
            email: 'owner@example.com',
            name: 'Owner One',
            picture
        }).firestore();
    }

    function otherTeamOwnerDb() {
        return testEnv.authenticatedContext('owner-2', {
            email: 'other-owner@example.com',
            email_verified: true,
            name: 'Owner Two'
        }).firestore();
    }

    function liveChatPayload(senderPhotoUrl) {
        return {
            text: 'Go team!',
            senderId: 'owner-1',
            senderName: 'Owner One',
            senderPhotoUrl,
            isAnonymous: false,
            createdAt: serverTimestamp()
        };
    }

    it('accepts a canonical trusted live-chat photo and the null fallback', async () => {
        const db = ownerDb();
        await assertSucceeds(setDoc(
            doc(db, 'teams/team-1/games/game-1/liveChat/trusted-photo'),
            liveChatPayload(trustedPhoto)
        ));
        await assertSucceeds(setDoc(
            doc(db, 'teams/team-1/games/game-1/liveChat/no-photo'),
            liveChatPayload(null)
        ));

        await testEnv.withSecurityRulesDisabled(async (context) => {
            await updateDoc(doc(context.firestore(), 'users/owner-1'), { photoUrl: trustedDiagram });
        });
        const firebasePhotoDb = ownerDb(trustedDiagram);
        await assertSucceeds(setDoc(
            doc(firebasePhotoDb, 'teams/team-1/games/game-1/liveChat/firebase-photo'),
            liveChatPayload(trustedDiagram)
        ));
    });

    it.each([
        'javascript:alert(1)',
        'data:image/svg+xml,<svg onload=alert(1)>',
        'https://attacker.example/avatar.png',
        'https://firebasestorage.googleapis.com/v0/b/attacker-owned.firebasestorage.app/o/avatar.png?alt=media',
        'https://storage.googleapis.com/attacker-owned.firebasestorage.app/avatar.png',
        'https://attacker-owned.firebasestorage.app/avatar.png',
        'https://firebasestorage.googleapis.com@attacker.example/avatar.png',
        'https://firebasestorage.googleapis.com/avatar.png" onerror="alert(1)',
        'https://firebasestorage.googleapis.com/avatar.png&#39; onerror=alert(1)'
    ])('rejects unsafe future live-chat photo write %s', async (payload) => {
        await testEnv.withSecurityRulesDisabled(async (context) => {
            await updateDoc(doc(context.firestore(), 'users/owner-1'), { photoUrl: payload });
        });
        const db = ownerDb(payload);
        await assertFails(setDoc(
            doc(db, `teams/team-1/games/game-1/liveChat/rejected-${Math.random().toString(36).slice(2)}`),
            liveChatPayload(payload)
        ));
    });

    it('accepts only trusted Firebase diagram URLs on new drill writes', async () => {
        const db = ownerDb();
        await assertSucceeds(setDoc(doc(db, 'drillLibrary/safe-drill'), {
            source: 'custom',
            teamId: 'team-1',
            createdBy: 'owner-1',
            title: 'Safe drill',
            publishedToCommunity: false,
            diagramUrls: trustedDiagramForms
        }));
        await assertSucceeds(setDoc(doc(db, 'drillLibrary/no-diagram-drill'), {
            source: 'custom',
            teamId: 'team-1',
            createdBy: 'owner-1',
            title: 'No diagram drill',
            publishedToCommunity: false,
            diagramUrls: null
        }));

        for (const [index, payload] of [
            'javascript:alert(1)',
            'data:image/svg+xml,<svg onload=alert(1)>',
            'https://attacker.example/diagram.png',
            attackerFirebaseDiagram,
            'https://storage.googleapis.com/attacker-owned.firebasestorage.app/drills/diagram.svg',
            'https://attacker-owned.firebasestorage.app/drills/diagram.svg',
            'https://firebasestorage.googleapis.com@attacker.example/diagram.png',
            'https://firebasestorage.googleapis.com/diagram.png" onerror="alert(1)'
        ].entries()) {
            await assertFails(setDoc(doc(db, `drillLibrary/rejected-drill-${index}`), {
                source: 'custom',
                teamId: 'team-1',
                createdBy: 'owner-1',
                title: 'Rejected drill',
                publishedToCommunity: false,
                diagramUrls: [payload]
            }));
        }
    });

    it('allows safe published drill links across teams while denying cross-team updates', async () => {
        const db = ownerDb();
        const drillRef = doc(db, 'drillLibrary/published-safe-links');
        await assertSucceeds(setDoc(drillRef, {
            source: 'custom',
            teamId: 'team-1',
            createdBy: 'owner-1',
            authorId: 'owner-1',
            title: 'Published safe links',
            publishedToCommunity: true,
            youtubeUrl: 'https://video.example.test/watch?v=123',
            attribution: {
                source: 'Coaching library',
                license: 'CC BY',
                url: 'http://source.example.test/drills/press'
            }
        }));

        const otherDb = otherTeamOwnerDb();
        await assertSucceeds(getDoc(doc(otherDb, 'drillLibrary/published-safe-links')));
        await assertFails(updateDoc(doc(otherDb, 'drillLibrary/published-safe-links'), {
            title: 'Cross-team edit denied'
        }));
    });

    it('accepts absent and null external drill links', async () => {
        const db = ownerDb();
        await assertSucceeds(setDoc(doc(db, 'drillLibrary/absent-external-links'), {
            source: 'custom',
            teamId: 'team-1',
            createdBy: 'owner-1',
            title: 'Absent links',
            publishedToCommunity: false
        }));
        await assertSucceeds(setDoc(doc(db, 'drillLibrary/null-external-links'), {
            source: 'custom',
            teamId: 'team-1',
            createdBy: 'owner-1',
            title: 'Null links',
            publishedToCommunity: false,
            youtubeUrl: null,
            attribution: { source: 'Internal', license: '', url: null }
        }));
    });

    it.each([
        'javascript:alert(1)',
        'data:text/html,unsafe',
        '//unsafe.example.test/drill',
        'https://',
        'https://video.example.test/\nwatch'
    ])('rejects unsafe external drill URL writes', async (payload) => {
        const db = ownerDb();
        await assertFails(setDoc(doc(db, `drillLibrary/rejected-external-${Math.random().toString(36).slice(2)}`), {
            source: 'custom',
            teamId: 'team-1',
            createdBy: 'owner-1',
            title: 'Rejected external link',
            publishedToCommunity: false,
            youtubeUrl: payload
        }));
        await assertFails(setDoc(doc(db, `drillLibrary/rejected-attribution-${Math.random().toString(36).slice(2)}`), {
            source: 'custom',
            teamId: 'team-1',
            createdBy: 'owner-1',
            title: 'Rejected attribution link',
            publishedToCommunity: false,
            attribution: { source: 'Unsafe', license: '', url: payload }
        }));
    });

    it('rejects unsafe external drill URL updates', async () => {
        const db = ownerDb();
        const drillRef = doc(db, 'drillLibrary/safe-external-update');
        await assertSucceeds(setDoc(drillRef, {
            source: 'custom',
            teamId: 'team-1',
            createdBy: 'owner-1',
            title: 'Safe external update',
            publishedToCommunity: false,
            youtubeUrl: 'https://video.example.test/original'
        }));

        await assertSucceeds(updateDoc(drillRef, {
            youtubeUrl: 'http://video.example.test/replacement',
            'attribution.url': 'https://source.example.test/drill'
        }));
        await assertFails(updateDoc(drillRef, { youtubeUrl: 'javascript:alert(1)' }));
        await assertFails(updateDoc(drillRef, { 'attribution.url': '//unsafe.example.test/source' }));
    });

    it('preserves unrelated legacy updates and incremental URL cleanup without admitting new unsafe URLs', async () => {
        const db = ownerDb();
        const legacyRef = doc(db, 'drillLibrary/legacy-drill');

        await assertSucceeds(updateDoc(legacyRef, { title: 'Legacy drill renamed' }));
        await assertSucceeds(updateDoc(legacyRef, { youtubeUrl: deleteField() }));
        await assertSucceeds(updateDoc(legacyRef, { 'attribution.url': deleteField() }));
        await assertFails(updateDoc(legacyRef, { youtubeUrl: 'data:text/html,unsafe' }));
        await assertFails(updateDoc(legacyRef, { 'attribution.url': 'javascript:alert(1)' }));
        await assertSucceeds(updateDoc(legacyRef, { diagramUrls: ['https://legacy.example/diagram.png'] }));
        await assertFails(updateDoc(legacyRef, {
            diagramUrls: Array(5).fill('https://legacy.example/diagram.png')
        }));
        await assertFails(updateDoc(legacyRef, {
            diagramUrls: ['https://legacy.example/diagram.png', trustedDiagram]
        }));
        await assertSucceeds(updateDoc(legacyRef, { diagramUrls: [trustedDiagram] }));
    });

    it('enforces safe HTTP/HTTPS clip URLs and bounds on athleteProfiles create and update while preserving public/private reads (#4911)', async () => {
        const db = testEnv.authenticatedContext('owner-1', {
            email: 'owner@example.com',
            email_verified: true
        }).firestore();
        const anonDb = testEnv.unauthenticatedContext().firestore();

        const validRef = doc(db, 'athleteProfiles/profile-valid');
        await assertSucceeds(setDoc(validRef, {
            parentUserId: 'owner-1',
            privacy: 'public',
            clips: []
        }));
        await assertSucceeds(updateDoc(validRef, {
            clips: [
                { source: 'external', mediaType: 'link', title: 'Hudl Highlight', url: 'https://www.hudl.com/video/123' },
                { source: 'upload', mediaType: 'video', title: 'Hosted Clip', url: trustedDiagram }
            ]
        }));
        await assertSucceeds(getDoc(doc(anonDb, 'athleteProfiles/profile-valid')));

        const privateRef = doc(db, 'athleteProfiles/profile-private');
        await assertSucceeds(setDoc(privateRef, {
            parentUserId: 'owner-1',
            privacy: 'private'
        }));
        await assertFails(getDoc(doc(anonDb, 'athleteProfiles/profile-private')));

        await assertSucceeds(updateDoc(validRef, {
            clips: Array(10).fill({ source: 'upload', mediaType: 'video', title: 'a'.repeat(160), label: '', url: trustedDiagram })
        }));
        for (const invalid of [{ title: 'a'.repeat(161) }, { label: 1 }, { source: 'game' }, { mediaType: 'other' }]) {
            await assertFails(updateDoc(validRef, { clips: [{ url: trustedDiagram, ...invalid }] }));
        }

        const unsafeUrls = [
            'http://invalid..example/path',
            'https://example.com:65536/',
            'https://example.com/' + 'a'.repeat(2048),
            'javascript:alert(1)',
            'data:text/html,<script>alert(1)</script>',
            '//evil.example/clip',
            'https://user:pass@evil.example/clip',
            'https://example.com/clip\nnewline',
            'ftp://example.com/clip.mp4'
        ];
        for (const [idx, badUrl] of unsafeUrls.entries()) {
            await assertFails(setDoc(doc(db, `athleteProfiles/profile-bad-create-${idx}`), {
                parentUserId: 'owner-1',
                privacy: 'public',
                clips: [{ source: 'external', mediaType: 'link', title: 'Bad', url: badUrl }]
            }));
            await assertFails(updateDoc(validRef, {
                clips: [{ source: 'upload', mediaType: 'video', title: 'Bad Update', url: badUrl }]
            }));
        }

        await assertFails(updateDoc(validRef, {
            clips: Array.from({ length: 11 }, (_, i) => ({
                source: 'external',
                mediaType: 'link',
                title: `Clip ${i}`,
                url: `https://example.com/clip-${i}`
            }))
        }));
    });
});
