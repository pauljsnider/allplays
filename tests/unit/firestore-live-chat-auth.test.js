import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    assertFails,
    assertSucceeds,
    initializeTestEnvironment
} from '@firebase/rules-unit-testing';
import {
    collection,
    deleteDoc,
    doc,
    getDoc,
    getDocs,
    limit,
    orderBy,
    query,
    startAfter,
    serverTimestamp,
    setDoc,
} from 'firebase/firestore';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');

const rulesSource = fs.readFileSync(path.join(repoRoot, 'firestore.rules'), 'utf8');

/**
 * Extract the content of a match block by its collection name.
 * Finds the opening `{` that follows the closing `}` of the match path pattern,
 * then returns the text up to the matching closing `}`.
 */
function extractMatchBlock(source, collectionPattern) {
    const markerIndex = source.indexOf(collectionPattern);
    if (markerIndex === -1) return null;

    // The match pattern ends with `}` (e.g. `{messageId}`), find the `{`
    // that opens the block *after* the pattern's closing `}`.
    const patternEnd = markerIndex + collectionPattern.length;
    // Skip the closing '}' of the match path variable, then find the block '{'
    const blockStart = source.indexOf('{', patternEnd);
    if (blockStart === -1) return null;

    let depth = 1;
    for (let i = blockStart + 1; i < source.length; i++) {
        if (source[i] === '{') depth++;
        if (source[i] === '}') depth--;
        if (depth === 0) return source.slice(blockStart + 1, i);
    }
    return null;
}

const liveEventsBlock = extractMatchBlock(rulesSource, 'match /liveEvents/{eventId}');
const liveChatBlock = extractMatchBlock(rulesSource, 'match /liveChat/{messageId}');
const liveReactionsBlock = extractMatchBlock(rulesSource, 'match /liveReactions/{reactionId}');
const liveChatValidatorBlock = extractMatchBlock(rulesSource, 'function isValidLiveChatCreate(data)');
const liveReactionValidatorBlock = extractMatchBlock(rulesSource, 'function isValidLiveReactionCreate(data)');
const liveInteractionLifecycleBlock = extractMatchBlock(rulesSource, 'function canCreateLiveGameInteraction(teamId, gameId)');
const diamondLiveGenerationBlock = extractMatchBlock(rulesSource, 'match /diamondLiveGenerations/{instanceId}');

describe('firestore rules — live game read visibility helpers', () => {
    it('keeps live events, chat, and reactions behind the shared game visibility helper', () => {
        expect(liveEventsBlock).toContain('allow get: if !gameUsesDiamondScorebook(teamId, gameId) &&');
        expect(liveEventsBlock).toContain('allow list: if !gameUsesDiamondScorebook(teamId, gameId) &&');
        expect(liveEventsBlock).not.toContain('allow read:');
        expect(liveEventsBlock.match(/canReadGameSubcollectionDocument\(teamId, gameId\)/g)).toHaveLength(2);

        for (const block of [liveChatBlock, liveReactionsBlock]) {
            expect(block).toContain('allow get: if !gameUsesDiamondScorebook(teamId, gameId) &&');
            expect(block).toContain('allow list: if !gameUsesDiamondScorebook(teamId, gameId) &&');
            expect(block).not.toContain('allow read:');
            expect(block.match(/canReadGameSubcollectionDocument\(teamId, gameId\)/g)).toHaveLength(2);
        }
        expect(diamondLiveGenerationBlock).toContain('gameUsesDiamondGeneration(teamId, gameId, instanceId)');
        expect(diamondLiveGenerationBlock).not.toMatch(
            /allow\s+(?:create|update|delete|write)\s*:/
        );
        expect(liveEventsBlock).not.toContain('allow read: if true;');
        expect(liveChatBlock).not.toContain('allow read: if true;');
        expect(liveReactionsBlock).not.toContain('allow read: if true;');
    });

    it('requires positive active-game live event list limits at or below 20', () => {
        expect(liveEventsBlock).toContain("gameData.get('status', '') in ['completed', 'final']");
        expect(liveEventsBlock).toContain("gameData.get('liveStatus', '') in ['completed', 'final']");
        expect(liveEventsBlock).toContain('request.query.limit != null');
        expect(liveEventsBlock).toContain('request.query.limit > 0');
        expect(liveEventsBlock).toContain('request.query.limit <= 20');
    });

    it('requires positive classic engagement list limits at or below 100', () => {
        for (const block of [liveChatBlock, liveReactionsBlock]) {
            expect(block).toContain('request.query.limit != null');
            expect(block).toContain('request.query.limit > 0');
            expect(block).toContain('request.query.limit <= 100');
        }
    });

    it('preserves the shared helper coverage for private and shareable game reads', () => {
        expect(rulesSource).toContain('function canReadGameDocument(teamId, gameId, data)');
        expect(rulesSource).toContain('function canReadGameSubcollectionDocument(teamId, gameId)');
        expect(rulesSource).toContain('isTeamOwnerOrAdmin(teamId) ||');
        expect(rulesSource).toContain('isParentForTeam(teamId) ||');
        expect(rulesSource).toContain('canReadScopedGameHelper(teamId, gameId)');
        expect(rulesSource).toContain("scorekeeping.get('mode', '') == 'selected'");
        expect(rulesSource).toContain("videography.get('mode', '') == 'selected'");
        expect(rulesSource).toContain("streaming.get('mode', '') == 'selected'");
        expect(rulesSource).toContain('isAuthorizedOfficialForGame(data) ||');
        expect(rulesSource).toContain('canReadPublicGameDocument(get(teamPath).data, get(gamePath).data)');
        expect(rulesSource).toContain("data.get('shareable', false) == true");
        expect(rulesSource).toContain("data.get('publicCalendar', false) == true");
    });
});

describe('firestore rules — liveChat authentication requirements', () => {
    it('extracts the liveChat match block from firestore.rules', () => {
        expect(liveChatBlock).not.toBeNull();
    });

    it('requires the verified-email authentication gate for liveChat creates', () => {
        expect(liveChatBlock).toContain('!gameUsesDiamondScorebook(teamId, gameId)');
        expect(liveChatBlock).toContain('isVerifiedForSensitiveWrite()');
        expect(rulesSource).toContain('function isVerifiedForSensitiveWrite()');
        expect(rulesSource).toContain('return isSignedIn() &&');
        expect(liveChatBlock).not.toMatch(/allow\s+create\s*:\s*if\s+true/);
    });

    it('validates that liveChat create requires text and senderId fields', () => {
        expect(liveChatBlock).toContain('isValidLiveChatCreate(request.resource.data)');
        expect(liveChatValidatorBlock).toContain("data.keys().hasAll(['text', 'senderId', 'createdAt'])");
    });

    it('validates that liveChat create checks senderId matches auth uid', () => {
        expect(liveChatValidatorBlock).toContain('data.senderId == request.auth.uid');
    });

    it('validates liveChat text field is a non-empty string capped at 2000 chars', () => {
        expect(liveChatValidatorBlock).toContain('data.text is string');
        expect(liveChatValidatorBlock).toContain('data.text.size() > 0');
        expect(liveChatValidatorBlock).toContain('data.text.size() <= 2000');
    });

    it('limits liveChat creates to the approved client payload shape', () => {
        expect(liveChatValidatorBlock).toContain(
            "data.keys().hasOnly([\n                   'text', 'senderId', 'senderName', 'senderPhotoUrl', 'isAnonymous', 'createdAt'\n                 ])"
        );
        expect(liveChatValidatorBlock).toContain('data.createdAt == request.time');
        expect(liveChatValidatorBlock).toContain('hasCanonicalLiveChatSenderName(data)');
        expect(rulesSource).toContain('function hasCanonicalLiveChatSenderName(data)');
        expect(liveChatValidatorBlock).toContain('hasCanonicalLiveChatSenderPhoto(data)');
        expect(liveChatValidatorBlock).toContain("!('isAnonymous' in data) || data.isAnonymous == false");
        expect(liveChatValidatorBlock).not.toContain("'ai'");
        expect(liveChatValidatorBlock).not.toContain("'aiQuestion'");
    });
});

describe('firestore rules — liveReactions authentication requirements', () => {
    it('extracts the liveReactions match block from firestore.rules', () => {
        expect(liveReactionsBlock).not.toBeNull();
    });

    it('requires the verified-email authentication gate for liveReactions creates', () => {
        expect(liveReactionsBlock).toContain('!gameUsesDiamondScorebook(teamId, gameId)');
        expect(liveReactionsBlock).toContain('isVerifiedForSensitiveWrite()');
        expect(rulesSource).toContain('function isVerifiedForSensitiveWrite()');
        expect(rulesSource).toContain('return isSignedIn() &&');
        expect(liveReactionsBlock).not.toMatch(/allow\s+create\s*:\s*if\s+true/);
    });

    it('validates that liveReactions create requires type and senderId fields', () => {
        expect(liveReactionsBlock).toContain('isValidLiveReactionCreate(request.resource.data)');
        expect(liveReactionValidatorBlock).toContain("data.keys().hasAll(['type', 'senderId', 'createdAt'])");
    });

    it('validates that liveReactions create checks senderId matches auth uid', () => {
        expect(liveReactionValidatorBlock).toContain('data.senderId == request.auth.uid');
    });

    it('limits liveReactions creates to request-time supported reaction payloads', () => {
        expect(liveReactionValidatorBlock).toContain("data.keys().hasOnly(['type', 'senderId', 'createdAt'])");
        expect(liveReactionValidatorBlock).toContain('data.createdAt == request.time');
        expect(liveReactionValidatorBlock).toContain("data.type in ['fire', 'clap', 'wow', 'heart', 'hundred']");
        expect(liveReactionValidatorBlock).not.toContain("'metadata'");
    });
});

describe('firestore rules — live interaction lifecycle requirements', () => {
    it('uses one shared parent-game lifecycle helper for chat and reaction creates', () => {
        expect(liveInteractionLifecycleBlock).not.toBeNull();
        expect(liveChatBlock).toContain('canCreateLiveGameInteraction(teamId, gameId)');
        expect(liveReactionsBlock).toContain('canCreateLiveGameInteraction(teamId, gameId)');
    });

    it('fails closed for every terminal status and liveStatus value', () => {
        expect(liveInteractionLifecycleBlock).toContain(
            "gameData.get('status', '') in ['completed', 'final', 'cancelled', 'canceled', 'deleted']"
        );
        expect(liveInteractionLifecycleBlock).toContain(
            "gameData.get('liveStatus', '') in ['completed', 'final', 'cancelled', 'canceled', 'deleted']"
        );
    });
});

describe.skipIf(!process.env.FIRESTORE_EMULATOR_HOST)('live interaction lifecycle rules-engine coverage', () => {
    const terminalStates = ['completed', 'final', 'cancelled', 'canceled', 'deleted'];
    let testEnv;

    beforeAll(async () => {
        testEnv = await initializeTestEnvironment({
            projectId: 'demo-allplays',
            firestore: { rules: rulesSource }
        });
    }, 60_000);

    beforeEach(async () => {
        await testEnv.clearFirestore();
        await testEnv.withSecurityRulesDisabled(async (context) => {
            const firestore = context.firestore();
            await setDoc(doc(firestore, 'teams/shareable-team'), {
                ownerId: 'shareable-owner',
                adminEmails: [],
                active: true
            });
            await setDoc(doc(firestore, 'teams/private-team'), {
                ownerId: 'private-owner',
                adminEmails: [],
                active: true
            });
            await setDoc(doc(firestore, 'teams/cross-tenant-team'), {
                ownerId: 'cross-tenant-owner',
                adminEmails: [],
                active: true
            });
            await setDoc(doc(firestore, 'users/fan-1'), {
                isAdmin: false,
                parentTeamIds: ['private-team'],
                parentPlayerKeys: []
            });
            await setDoc(doc(firestore, 'teams/shareable-team/games/active-game'), {
                type: 'game',
                visibility: 'public',
                shareable: true,
                status: 'scheduled',
                liveStatus: 'live'
            });
            await setDoc(doc(firestore, 'teams/shareable-team/games/diamond-game'), {
                type: 'game',
                visibility: 'public',
                shareable: true,
                trackingEngine: 'diamond-v2',
                diamondScorebookInstanceId: '00000000-0000-4000-8000-000000000001',
                status: 'scheduled',
                liveStatus: 'live'
            });
            await setDoc(doc(firestore, 'teams/shareable-team/games/recreated-game'), {
                type: 'game',
                visibility: 'public',
                shareable: true,
                status: 'scheduled',
                liveStatus: 'live'
            });
            await setDoc(doc(firestore, 'teams/private-team/games/active-game'), {
                type: 'game',
                visibility: 'private',
                status: 'scheduled',
                liveStatus: 'live'
            });
            await setDoc(doc(firestore, 'teams/cross-tenant-team/games/active-game'), {
                type: 'game',
                visibility: 'private',
                status: 'scheduled',
                liveStatus: 'live'
            });

            for (const state of terminalStates) {
                await setDoc(doc(firestore, `teams/shareable-team/games/status-${state}`), {
                    type: 'game',
                    visibility: 'public',
                    shareable: true,
                    status: state,
                    liveStatus: 'live'
                });
                await setDoc(doc(firestore, `teams/shareable-team/games/live-status-${state}`), {
                    type: 'game',
                    visibility: 'public',
                    shareable: true,
                    status: 'scheduled',
                    liveStatus: state
                });
            }

            await setDoc(doc(firestore, 'teams/shareable-team/games/status-completed/liveChat/historical-chat'), {
                text: 'Historical message',
                senderId: 'fan-1',
                createdAt: new Date(0)
            });
            await setDoc(doc(firestore, 'teams/shareable-team/games/status-completed/liveReactions/historical-reaction'), {
                type: 'clap',
                senderId: 'fan-1',
                createdAt: new Date(0)
            });
            await setDoc(doc(firestore, 'teams/shareable-team/games/active-game/liveEvents/active-event'), {
                description: 'Active public event',
                createdAt: new Date(4)
            });
            await setDoc(doc(firestore, 'teams/private-team/games/active-game/liveEvents/private-event'), {
                description: 'Active private event',
                createdAt: new Date(3)
            });
            await setDoc(doc(firestore, 'teams/cross-tenant-team/games/active-game/liveEvents/private-event'), {
                description: 'Cross-tenant event',
                createdAt: new Date(2)
            });
            await setDoc(doc(firestore, 'teams/shareable-team/games/status-completed/liveEvents/completed-event'), {
                description: 'Completed game event',
                createdAt: new Date(1)
            });
            await setDoc(doc(firestore, 'teams/shareable-team/games/live-status-final/liveEvents/final-event'), {
                description: 'Final game event',
                createdAt: new Date(0)
            });
        });
    });

    afterAll(async () => {
        await testEnv?.cleanup();
    });

    function fanDb() {
        return testEnv.authenticatedContext('fan-1', {
            email: 'fan@example.com',
            email_verified: true
        }).firestore();
    }

    function chatWrite(firestore, teamId, gameId, messageId) {
        return setDoc(doc(firestore, `teams/${teamId}/games/${gameId}/liveChat/${messageId}`), {
            text: 'Go team',
            senderId: 'fan-1',
            createdAt: serverTimestamp()
        });
    }

    function reactionWrite(firestore, teamId, gameId, reactionId) {
        return setDoc(doc(firestore, `teams/${teamId}/games/${gameId}/liveReactions/${reactionId}`), {
            type: 'clap',
            senderId: 'fan-1',
            createdAt: serverTimestamp()
        });
    }

    it('allows a verified fan to create chat and reactions for active authorized games', async () => {
        const firestore = fanDb();
        await assertSucceeds(chatWrite(firestore, 'shareable-team', 'active-game', 'shareable-chat'));
        await assertSucceeds(reactionWrite(firestore, 'shareable-team', 'active-game', 'shareable-reaction'));
        await assertSucceeds(chatWrite(firestore, 'private-team', 'active-game', 'private-chat'));
        await assertSucceeds(reactionWrite(firestore, 'private-team', 'active-game', 'private-reaction'));
    });

    it('binds classic liveChat senderName to the authenticated user and rejects isAnonymous=true (#5125)', async () => {
        await testEnv.withSecurityRulesDisabled(async (context) => {
            await setDoc(doc(context.firestore(), 'users/fan-1'), {
                fullName: 'Casey Fan',
                displayName: 'Casey F.',
                email: 'fan@example.com'
            });
        });
        const firestore = testEnv.authenticatedContext('fan-1', {
            email: 'fan@example.com',
            email_verified: true,
            name: 'Casey Token'
        }).firestore();

        await assertFails(setDoc(doc(firestore, 'teams/shareable-team/games/active-game/liveChat/forged-name'), {
            text: 'Official update',
            senderId: 'fan-1',
            senderName: 'Head Coach',
            isAnonymous: false,
            createdAt: serverTimestamp()
        }));
        await assertFails(setDoc(doc(firestore, 'teams/shareable-team/games/active-game/liveChat/forged-anon'), {
            text: 'Go team',
            senderId: 'fan-1',
            senderName: 'Casey Fan',
            isAnonymous: true,
            createdAt: serverTimestamp()
        }));

        await assertSucceeds(setDoc(doc(firestore, 'teams/shareable-team/games/active-game/liveChat/valid-profile-name'), {
            text: 'Go team',
            senderId: 'fan-1',
            senderName: 'Casey Fan',
            isAnonymous: false,
            createdAt: serverTimestamp()
        }));
        await assertSucceeds(setDoc(doc(firestore, 'teams/shareable-team/games/active-game/liveChat/valid-token-name'), {
            text: 'Great play',
            senderId: 'fan-1',
            senderName: 'Casey Token',
            createdAt: serverTimestamp()
        }));
        await assertSucceeds(setDoc(doc(firestore, 'teams/shareable-team/games/active-game/liveChat/valid-email-name'), {
            text: 'Nice defense',
            senderId: 'fan-1',
            senderName: 'fan@example.com',
            createdAt: serverTimestamp()
        }));
        await assertSucceeds(setDoc(doc(firestore, 'teams/shareable-team/games/active-game/liveChat/valid-null-name'), {
            text: 'Cheering',
            senderId: 'fan-1',
            senderName: null,
            createdAt: serverTimestamp()
        }));
    });

    it('requires bounded active-game live event lists for authorized readers', async () => {
        const firestore = fanDb();
        const publicEvents = collection(
            firestore,
            'teams/shareable-team/games/active-game/liveEvents'
        );
        const privateEvents = collection(
            firestore,
            'teams/private-team/games/active-game/liveEvents'
        );

        await assertFails(getDocs(publicEvents));
        await assertSucceeds(getDocs(query(publicEvents, limit(1))));
        await assertSucceeds(getDocs(query(publicEvents, limit(20))));
        await assertFails(getDocs(query(publicEvents, limit(21))));
        await assertSucceeds(getDocs(query(privateEvents, limit(20))));
    });

    it('preserves authorized point reads and completed-game replay lists', async () => {
        const firestore = fanDb();

        await assertSucceeds(getDoc(doc(
            firestore,
            'teams/shareable-team/games/active-game/liveEvents/active-event'
        )));
        await assertSucceeds(getDoc(doc(
            firestore,
            'teams/private-team/games/active-game/liveEvents/private-event'
        )));
        await assertSucceeds(getDocs(collection(
            firestore,
            'teams/shareable-team/games/status-completed/liveEvents'
        )));
        await assertSucceeds(getDocs(collection(
            firestore,
            'teams/shareable-team/games/live-status-final/liveEvents'
        )));
    });

    it('paginates 41 tied active-game events for the owner while rejecting wide and unauthenticated private queries', async () => {
        const eventPath = 'teams/private-team/games/active-game/liveEvents';
        await testEnv.withSecurityRulesDisabled(async (context) => {
            await deleteDoc(doc(context.firestore(), `${eventPath}/private-event`));
            for (let i = 0; i < 41; i++) {
                await setDoc(doc(context.firestore(), `${eventPath}/event-${String(i).padStart(2, '0')}`), { createdAt: new Date(0) });
            }
        });
        const owner = testEnv.authenticatedContext('private-owner', { email: 'owner@example.com', email_verified: true }).firestore();
        const events = collection(owner, eventPath);
        await assertFails(getDocs(query(events, orderBy('createdAt', 'asc'))));
        await assertFails(getDocs(query(events, orderBy('createdAt', 'asc'), limit(21))));
        await assertFails(getDocs(query(collection(testEnv.unauthenticatedContext().firestore(), eventPath), orderBy('createdAt', 'asc'), limit(20))));
        const ids = [];
        let cursor;
        while (true) {
            const constraints = [orderBy('createdAt', 'asc'), limit(20)];
            if (cursor) constraints.push(startAfter(cursor));
            const page = await assertSucceeds(getDocs(query(events, ...constraints)));
            ids.push(...page.docs.map((item) => item.id));
            if (page.docs.length < 20) break;
            cursor = page.docs.at(-1);
        }
        expect(ids).toEqual(Array.from({ length: 41 }, (_, i) => `event-${String(i).padStart(2, '0')}`));
    });

    it('keeps unauthorized private live event reads denied even when bounded', async () => {
        const firestore = fanDb();
        const privateEventPath = 'teams/cross-tenant-team/games/active-game/liveEvents/private-event';

        await assertFails(getDoc(doc(firestore, privateEventPath)));
        await assertFails(getDocs(query(
            collection(firestore, 'teams/cross-tenant-team/games/active-game/liveEvents'),
            limit(20)
        )));
    });

    it('denies direct Diamond writes while exposing only the current generation path', async () => {
        const firestore = fanDb();
        await assertFails(chatWrite(firestore, 'shareable-team', 'diamond-game', 'direct-chat'));
        await assertFails(reactionWrite(firestore, 'shareable-team', 'diamond-game', 'direct-reaction'));
        const generationRoot = 'teams/shareable-team/games/diamond-game/diamondLiveGenerations/00000000-0000-4000-8000-000000000001';
        await assertFails(setDoc(doc(firestore, `${generationRoot}/chat/direct-chat`), {
            text: 'client-created',
            senderId: 'fan-1',
            createdAt: serverTimestamp()
        }));

        await testEnv.withSecurityRulesDisabled(async (context) => {
            const adminDb = context.firestore();
            await setDoc(doc(adminDb, 'teams/shareable-team/games/diamond-game/liveEvents/stale-event'), {
                description: 'Prior private game play',
                createdAt: new Date()
            });
            await setDoc(doc(adminDb, 'teams/shareable-team/games/diamond-game/liveChat/stale-chat'), {
                text: 'Prior private game message',
                senderId: 'fan-1',
                createdAt: new Date()
            });
            await setDoc(doc(adminDb, 'teams/shareable-team/games/diamond-game/liveReactions/stale-reaction'), {
                type: 'heart',
                senderId: 'fan-1',
                createdAt: new Date()
            });
            await setDoc(doc(adminDb, `${generationRoot}/chat/server-chat`), {
                schemaVersion: 1,
                trackingEngine: 'diamond-v2',
                teamId: 'shareable-team',
                gameId: 'diamond-game',
                instanceId: '00000000-0000-4000-8000-000000000001',
                text: 'Server-created',
                senderId: 'fan-1',
                createdAt: new Date()
            });
            await setDoc(doc(adminDb, `${generationRoot}/reactions/server-reaction`), {
                schemaVersion: 1,
                trackingEngine: 'diamond-v2',
                teamId: 'shareable-team',
                gameId: 'diamond-game',
                instanceId: '00000000-0000-4000-8000-000000000001',
                type: 'heart',
                senderId: 'fan-1',
                createdAt: new Date()
            });
        });

        await assertSucceeds(getDoc(doc(
            firestore,
            `${generationRoot}/chat/server-chat`
        )));
        await assertSucceeds(getDoc(doc(
            firestore,
            `${generationRoot}/reactions/server-reaction`
        )));
        for (const [collectionName, documentId] of [
            ['liveEvents', 'stale-event'],
            ['liveChat', 'stale-chat'],
            ['liveReactions', 'stale-reaction']
        ]) {
            await assertFails(getDoc(doc(
                firestore,
                `teams/shareable-team/games/diamond-game/${collectionName}/${documentId}`
            )));
            const collectionRef = collection(
                firestore,
                `teams/shareable-team/games/diamond-game/${collectionName}`
            );
            await assertFails(getDocs(collectionName === 'liveEvents'
                ? query(collectionRef, limit(20))
                : collectionRef));
        }
        await assertSucceeds(getDocs(query(
            collection(firestore, `${generationRoot}/chat`),
            orderBy('createdAt', 'desc')
        )));
        await assertFails(getDocs(collection(
            firestore,
            'teams/shareable-team/games/diamond-game/diamondLiveGenerations/00000000-0000-4000-8000-000000000099/chat'
        )));
        const ownerDb = testEnv.authenticatedContext('shareable-owner', {
            email: 'owner@example.com',
            email_verified: true
        }).firestore();
        await assertFails(deleteDoc(doc(
            ownerDb,
            `${generationRoot}/chat/server-chat`
        )));
    });

    it('fences stale Diamond interactions after a same-path game is recreated', async () => {
        await testEnv.withSecurityRulesDisabled(async (context) => {
            const adminDb = context.firestore();
            const staleOwnership = {
                schemaVersion: 1,
                trackingEngine: 'diamond-v2',
                teamId: 'shareable-team',
                gameId: 'recreated-game',
                instanceId: '00000000-0000-4000-8000-000000000099',
                senderId: 'fan-1',
                createdAt: new Date()
            };
            const staleRoot = 'teams/shareable-team/games/recreated-game/diamondLiveGenerations/00000000-0000-4000-8000-000000000099';
            await setDoc(doc(adminDb, `${staleRoot}/chat/stale-chat`), {
                ...staleOwnership,
                text: 'stale'
            });
            await setDoc(doc(adminDb, `${staleRoot}/reactions/stale-reaction`), {
                ...staleOwnership,
                type: 'heart'
            });
            await setDoc(doc(adminDb, 'teams/shareable-team/games/recreated-game/liveChat/classic-chat'), {
                text: 'classic',
                senderId: 'fan-1',
                createdAt: new Date()
            });
        });

        const firestore = fanDb();
        await assertFails(getDoc(doc(
            firestore,
            'teams/shareable-team/games/recreated-game/diamondLiveGenerations/00000000-0000-4000-8000-000000000099/chat/stale-chat'
        )));
        await assertFails(getDoc(doc(
            firestore,
            'teams/shareable-team/games/recreated-game/diamondLiveGenerations/00000000-0000-4000-8000-000000000099/reactions/stale-reaction'
        )));
        await assertSucceeds(getDoc(doc(
            firestore,
            'teams/shareable-team/games/recreated-game/liveChat/classic-chat'
        )));

        const ownerDb = testEnv.authenticatedContext('shareable-owner', {
            email: 'owner@example.com',
            email_verified: true
        }).firestore();
        await assertFails(deleteDoc(doc(
            ownerDb,
            'teams/shareable-team/games/recreated-game/diamondLiveGenerations/00000000-0000-4000-8000-000000000099/chat/stale-chat'
        )));
        await assertFails(getDocs(collection(
            firestore,
            'teams/shareable-team/games/recreated-game/diamondLiveGenerations/00000000-0000-4000-8000-000000000099/chat'
        )));
    });

    it('denies cross-tenant chat and reaction creates for an unauthorized private game', async () => {
        const firestore = fanDb();
        await assertFails(chatWrite(firestore, 'cross-tenant-team', 'active-game', 'cross-tenant-chat'));
        await assertFails(reactionWrite(firestore, 'cross-tenant-team', 'active-game', 'cross-tenant-reaction'));
    });

    it('denies chat and reaction creates for every terminal status and liveStatus', async () => {
        const firestore = fanDb();
        for (const state of terminalStates) {
            for (const gameId of [`status-${state}`, `live-status-${state}`]) {
                await assertFails(chatWrite(firestore, 'shareable-team', gameId, `chat-${state}`));
                await assertFails(reactionWrite(firestore, 'shareable-team', gameId, `reaction-${state}`));
            }
        }
    });

    it('keeps completed-game historical chat and reactions readable', async () => {
        const firestore = fanDb();
        await assertSucceeds(getDoc(doc(
            firestore,
            'teams/shareable-team/games/status-completed/liveChat/historical-chat'
        )));
        await assertSucceeds(getDoc(doc(
            firestore,
            'teams/shareable-team/games/status-completed/liveReactions/historical-reaction'
        )));
    });

    it('allows only bounded completed-game engagement lists and retains the newest 100 records', async () => {
        await testEnv.withSecurityRulesDisabled(async (context) => {
            const firestore = context.firestore();
            await Promise.all(Array.from({ length: 125 }, async (_, index) => {
                const suffix = String(index).padStart(3, '0');
                const createdAt = new Date(index);
                await Promise.all([
                    setDoc(doc(firestore, `teams/shareable-team/games/status-completed/liveChat/chat-${suffix}`), {
                        text: `Message ${index}`,
                        senderId: 'fan-1',
                        createdAt
                    }),
                    setDoc(doc(firestore, `teams/shareable-team/games/status-completed/liveReactions/reaction-${suffix}`), {
                        type: 'clap',
                        senderId: 'fan-1',
                        createdAt
                    })
                ]);
            }));
        });

        const firestore = fanDb();
        for (const [collectionName, idPrefix] of [
            ['liveChat', 'chat'],
            ['liveReactions', 'reaction']
        ]) {
            const engagement = collection(
                firestore,
                `teams/shareable-team/games/status-completed/${collectionName}`
            );
            await assertFails(getDocs(engagement));
            await assertFails(getDocs(query(engagement, orderBy('createdAt', 'desc'), limit(101))));
            await assertSucceeds(getDocs(query(engagement, orderBy('createdAt', 'desc'), limit(1))));
            const snapshot = await assertSucceeds(getDocs(query(
                engagement,
                orderBy('createdAt', 'desc'),
                limit(100)
            )));
            expect(snapshot.docs).toHaveLength(100);
            expect(snapshot.docs[0].id).toBe(`${idPrefix}-124`);
            expect(snapshot.docs.at(-1).id).toBe(`${idPrefix}-025`);
            await assertSucceeds(getDoc(doc(
                firestore,
                `teams/shareable-team/games/status-completed/${collectionName}/${idPrefix}-000`
            )));
        }
    });
});
