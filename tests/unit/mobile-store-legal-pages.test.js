import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

function readPage(name) {
    return readFileSync(new URL(`../../${name}`, import.meta.url), 'utf8');
}

describe('mobile store legal and support pages', () => {
    it.each([
        ['privacy.html', 'Privacy Policy'],
        ['terms.html', 'Terms of Use'],
        ['support.html', 'ALL PLAYS Support'],
        ['account-deletion.html', 'Delete your ALL PLAYS account']
    ])('publishes %s with its required heading', (file, heading) => {
        const html = readPage(file);

        expect(html).toContain('<meta name="viewport"');
        expect(html).toContain(`<h1>${heading}</h1>`);
        expect(html).toContain('support@allplays.ai');
    });

    it('provides an external account-deletion path into the app', () => {
        const html = readPage('account-deletion.html');

        expect(html).toContain('/app/#/auth?next=');
        expect(html).toContain('DELETE');
        expect(html).toContain('30 days');
        expect(html).toContain('/privacy.html');
    });

    it('links the legal pages together', () => {
        const privacy = readPage('privacy.html');
        const terms = readPage('terms.html');

        expect(privacy).toContain('/terms.html');
        expect(privacy).toContain('/account-deletion.html');
        expect(terms).toContain('/privacy.html');
        expect(terms).toContain('/support.html');
    });

    it('does not publish unapproved privacy policy expansion language', () => {
        const privacy = readPage('privacy.html');

        expect(privacy).not.toContain('LEGAL REVIEW REQUIRED');
        expect(privacy).not.toContain('Product development, de-identified data, and marketing');
        expect(privacy).not.toContain("adult account holder's contact information");
    });

    it('names the outside services that receive information', () => {
        const providers = readPage('privacy.html').split('<h2>Service providers</h2>')[1].split('<h2>')[0];

        ['Google Firebase', 'Sentry', 'Google Analytics', 'Gemini', 'YouTube', 'Twitch'].forEach((name) => {
            expect(providers).toContain(name);
        });
    });

    it('uses hosted legal pages from the Capacitor app', () => {
        const authPage = readPage('apps/app/src/pages/AuthPage.tsx');
        const profilePage = readPage('apps/app/src/pages/Profile.tsx');

        [authPage, profilePage].forEach((source) => {
            expect(source).toContain('https://allplays.ai/privacy.html');
            expect(source).toContain('https://allplays.ai/terms.html');
        });
        expect(profilePage).toContain('https://allplays.ai/support.html');
    });

    it('indexes every account-deletion collection-group lookup', () => {
        const indexes = JSON.parse(readPage('firestore.indexes.json'));
        const requiredIndexes = [
            ['messages', 'authorId'],
            ['chatMessages', 'senderId'],
            ['chat', 'senderId'],
            ['chatConversations', 'participantIds', 'array'],
            ['chatConversations', 'directUserIds', 'array'],
            ['chatConversations', 'mutedBy', 'array'],
            ['comments', 'authorId'],
            ['reactions', 'userId'],
            ['reactions', 'senderId'],
            ['rsvps', 'userId'],
            ['rideOffers', 'driverUserId'],
            ['rideRequests', 'parentUserId'],
            ['membershipRequests', 'requesterUserId'],
            ['registrations', 'submittedByUserId'],
            ['registrations', 'guardian.email'],
            ['registrations', 'guardian.guardianEmail'],
            ['registrations', 'guardianEmail'],
            ['players', 'parentUserId'],
            ['players', 'guardianUserId'],
            ['media', 'uploadedBy'],
            ['mediaItems', 'uploadedBy'],
            ['notificationTargets', 'uid'],
            ['notificationRecipients', 'uid']
        ];

        requiredIndexes.forEach(([collectionGroup, fieldPath, indexType]) => {
            const override = indexes.fieldOverrides.find((candidate) =>
                candidate.collectionGroup === collectionGroup && candidate.fieldPath === fieldPath
            );
            expect(override?.indexes).toContainEqual(indexType === 'array'
                ? { arrayConfig: 'CONTAINS', queryScope: 'COLLECTION_GROUP' }
                : { order: 'ASCENDING', queryScope: 'COLLECTION_GROUP' });
        });
    });
});

describe('support contact reflow', () => {
    it('allows long support links to wrap without changing the public contact contract', () => {
        const html = readPage('support.html');

        expect(html).toContain('main{max-width:760px;margin:auto;padding:32px 20px 64px;overflow-wrap:anywhere}');
        expect(html).toContain('<a href="mailto:support@allplays.ai">support@allplays.ai</a>');
    });
});

describe('terms contact reflow', () => {
    it('allows the support email and headings to wrap without changing the public contact contract', () => {
        const html = readPage('terms.html');

        expect(html).toContain('article{background:#fff;border:1px solid #dfe5ee;border-radius:20px;padding:clamp(22px,5vw,48px);box-shadow:0 12px 36px #17203312;overflow-wrap:anywhere}');
        expect(html).toContain('<a href="mailto:support@allplays.ai">support@allplays.ai</a>');
        expect(html).not.toContain('text-overflow:');
        expect(html).not.toContain('overflow:hidden');
    });
});

describe('privacy contact reflow', () => {
    it('allows the support email and headings to wrap without changing the public contact contract', () => {
        const html = readPage('privacy.html');

        expect(html).toContain('article{background:#fff;border:1px solid #dfe5ee;border-radius:20px;padding:clamp(22px,5vw,48px);box-shadow:0 12px 36px #17203312;overflow-wrap:anywhere}');
        expect(html).toContain('<a href="mailto:support@allplays.ai">support@allplays.ai</a>');
        expect(html).not.toContain('text-overflow:');
        expect(html).not.toContain('overflow:hidden');
    });
});
