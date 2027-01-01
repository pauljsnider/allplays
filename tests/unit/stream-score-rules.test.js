import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

const rules = readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8');

describe('stream and score Firestore rules', () => {
    it('allows scoped volunteers to update stream and score correlation metadata only through game update helpers', () => {
        expect(rules).toContain("'scoreUpdatedAt', 'scoreUpdatedBy', 'scoreStreamSessionId'");
        expect(rules).toMatch(/function isManagedGameUpdate[^}]+isScorekeeperGamePatch\(teamId, gameId, changed\) &&\s+hasScorekeepingAssignment\(teamId, gameId\) && validFinishUpdate\(changed, true\)/);
        expect(rules).toContain('isStreamingGameUpdate(teamId, gameId)');
        expect(rules).toContain('isVideographyGameUpdate(teamId, gameId)');
        const videographyUpdate = rules.match(/function isVideographyGameUpdate[\s\S]*?\n    \}/)?.[0] || '';
        expect(videographyUpdate).not.toContain("'broadcastSession'");
    });

    it('guards stream and score metadata updates against unsafe ids and spoofed score attribution', () => {
        expect(rules).toContain('function isSafeDocumentId(documentId)');
        expect(rules).toContain("!documentId.matches('.*[/].*')");
        expect(rules).toContain('isSafeDocumentId(teamId) &&');
        expect(rules).toContain('isSafeDocumentId(gameId) &&');
        expect(rules).toContain('function isScoreMetadataAttributionValid()');
        expect(rules).toContain('request.resource.data.scoreUpdatedBy == request.auth.uid');
        expect(rules).toMatch(/function isScorekeeperGamePatch[^}]+!isBadgeScoreMutationFor\(changed\) && isScoreMetadataAttributionValid\(\);/);
    });

    it('uses an explicit delegated scorekeeper lifecycle allow-list with authenticated completion attribution', () => {
        expect(rules).toContain('function isDelegatedScorekeeperLifecycleTransitionAllowed()');
        expect(rules).toContain("!resource.data.keys().hasAny(['status'])");
        expect(rules).toContain("request.resource.data.keys().hasAny(['status'])");
        expect(rules).toContain("!resource.data.keys().hasAny(['liveStatus'])");
        expect(rules).toContain("request.resource.data.keys().hasAny(['liveStatus'])");
        expect(rules).toContain("existingStatus in ['scheduled', 'live', 'completed']");
        expect(rules).toContain("nextStatus in ['scheduled', 'live', 'completed']");
        expect(rules).toContain("existingLiveStatus in ['scheduled', 'live', 'completed']");
        expect(rules).toContain("nextLiveStatus in ['scheduled', 'live', 'completed']");
        expect(rules).toContain("existingStatus in ['scheduled', 'live']");
        expect(rules).toContain("nextStatus == 'completed'");
        expect(rules).toContain("existingLiveStatus == 'scheduled' && nextLiveStatus == 'live'");
        expect(rules).toContain('function isDelegatedScorekeeperCompletionAttributionValid()');
        expect(rules).toContain('request.resource.data.completedBy == request.auth.uid');
        expect(rules).toContain('request.resource.data.completedAt == request.time');
        expect(rules).toContain('isDelegatedScorekeeperCompletionTransition()');
        expect(rules).not.toContain('function keepsScorekeeperGameLifecycleVisible()');
    });

    it('limits streaming helpers to broadcast-session metadata for eligible games', () => {
        expect(rules).toContain('function canStreamGame(teamId, gameId)');
        expect(rules).toContain("request.auth.uid in permission.get('memberIds', [])");
        expect(rules).toContain("mode == 'all_confirmed' && hasConfirmedGameRsvp(teamId, gameId)");
        expect(rules).toContain("'broadcastSession', 'updatedAt'");
        expect(rules).toContain('canReadPublicGameDocument(teamData, gameData)');
        expect(rules).toContain('function isValidStreamingBroadcastSession(data)');
        expect(rules).toContain('data.updatedBy == request.auth.uid');
        expect(rules).toContain('preservesProtectedBroadcastSessionFields(nextSession, existingSession)');
        expect(rules).toContain("['cancelled', 'canceled', 'completed', 'final', 'deleted']");
        expect(rules).toContain("data.localStreamLeaseExpiresAt <= request.time + duration.value(1, 'm')");
    });
});
