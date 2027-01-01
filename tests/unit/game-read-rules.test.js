import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

const rules = readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8');
const collectionGroupGamesHelperMatch = rules.match(/function canReadCollectionGroupGameDocument\(teamPath, data\) \{[\s\S]*?\n\s*}/);
const collectionGroupGamesHelper = collectionGroupGamesHelperMatch?.[0] || '';
const collectionGroupGamesMatch = rules.match(/match \/\{path=\*\*}\/games\/\{gameId} \{[\s\S]*?\n\s*}/);
const collectionGroupGamesRules = collectionGroupGamesMatch?.[0] || '';
const collectionGroupSharedGamesHelperMatch = rules.match(/function canReadCollectionGroupSharedGameDocument\(data\) \{[\s\S]*?\n\s*}/);
const collectionGroupSharedGamesHelper = collectionGroupSharedGamesHelperMatch?.[0] || '';
const collectionGroupSharedGamesMatch = rules.match(/match \/\{path=\*\*}\/sharedGames\/\{gameId} \{[\s\S]*?\n\s*}/);
const collectionGroupSharedGamesRules = collectionGroupSharedGamesMatch?.[0] || '';
const sharedGamesSubcollectionMatch = rules.match(/match \/\{path=\*\*}\/sharedGames\/\{gameId}\/\{liveGameCollection}\/\{docId} \{[\s\S]*?\n\s*}/);
const sharedGamesSubcollectionRules = sharedGamesSubcollectionMatch?.[0] || '';
const teamGamesStart = rules.indexOf('match /games/{gameId} {');
const teamGamesEnd = rules.indexOf('// Live Events subcollection - for real-time game broadcasting', teamGamesStart);
const teamGamesRules = teamGamesStart === -1 || teamGamesEnd === -1
    ? ''
    : rules.slice(teamGamesStart, teamGamesEnd);
const eventsMatch = teamGamesRules.match(/match \/events\/\{eventId} \{[\s\S]*?\n\s*}/);
const aggregatedStatsMatch = teamGamesRules.match(/match \/aggregatedStats\/\{statId} \{[\s\S]*?\n\s*}/);
const eventsRules = eventsMatch?.[0] || '';
const aggregatedStatsRules = aggregatedStatsMatch?.[0] || '';
const authorizedOfficialHelper = rules.match(
    /function isAuthorizedOfficialForGame\(data\) \{[\s\S]*?\n\s*}/
)?.[0] || '';
const officialUpdateHelper = rules.match(
    /function isOfficialForGame\(\) \{[\s\S]*?\n\s*}/
)?.[0] || '';
const officiatingNotificationRules = rules.match(
    /match \/officiatingNotifications\/\{notificationId} \{[\s\S]*?\n\s*}/
)?.[0] || '';

describe('game Firestore read rules', () => {
    it('keeps staff assignment-array updates on the team-admin game write path', () => {
        expect(teamGamesRules).toContain('allow update: if isManagedGameUpdate(teamId, gameId);');
        expect(rules).toMatch(/function isManagedGameUpdate[^}]+return \(\(isOfficialGameUpdate\(\) && isOfficialForGame\(\)\) \|\| isTeamOwnerOrAdmin\(teamId\)\)\s+\? isManagedGamePatch\(changed\) && validFinishUpdate\(changed, false\)[^}]+isVideographyGameUpdate\(teamId, gameId\) && isManagedGamePatch\(changed\)/);
        expect(rules).toMatch(/function isManagedGamePatch[^}]+!isDiamondProtectedGameMutationFor\(changed\) &&\s+!isBroadcastSessionOnlyUpdateFor\(changed\) &&\s+!changed.hasAny\(replayArchiveFields\(\)\)/);
        expect(teamGamesRules).toContain('allow update: if isReplayArchiveOnlyUpdate() &&');
        expect(teamGamesRules).toContain('isGameReplayVideoMutationValid(true)');
        expect(teamGamesRules).toContain('allow update: if isBroadcastSessionOnlyUpdate() && isTeamOwnerOrAdmin(teamId);');
    });

    it('replaces unconditional game reads with shared visibility helpers', () => {
        expect(rules).toContain('function canReadGameDocument(teamId, gameId, data)');
        expect(rules).toContain('function canReadGameSubcollectionDocument(teamId, gameId)');
        expect(rules).toContain('function canReadCollectionGroupGameDocument(teamPath, data)');
        expect(rules).toContain('function canReadManagedTeamDocument(data)');
        expect(rules).toContain('function canReadPublicGameDocument(teamData, data)');
        expect(teamGamesRules).toContain('allow read: if canReadGameDocument(teamId, gameId, resource.data);');
        expect(eventsRules).toMatch(/allow read: if !gameUsesDiamondScorebook\(teamId, gameId\) &&\s+canReadGameSubcollectionDocument\(teamId, gameId\);/);
        expect(aggregatedStatsRules).toMatch(/allow read: if !gameUsesDiamondScorebook\(teamId, gameId\) &&\s+canReadGameSubcollectionDocument\(teamId, gameId\);/);
        expect(collectionGroupGamesRules).toContain('allow read: if canReadCollectionGroupGameDocument(path, resource.data);');
        expect(teamGamesRules).not.toContain('allow read: if true;');
        expect(collectionGroupGamesRules).not.toContain('allow read: if true;');
        expect(eventsRules).not.toContain('allow read: if true;');
        expect(aggregatedStatsRules).not.toContain('allow read: if true;');
    });

    it('keeps canonical game and collection-group reads behind authorized roles', () => {
        expect(rules).toContain("data.get('type', 'game') == 'game'");
        expect(rules).toContain("data.get('visibility', '') != 'private'");
        expect(rules).toContain("data.get('isPrivate', false) != true");
        expect(rules).toContain("data.get('private', false) != true");
        expect(rules).toContain("data.get('status', '') != 'deleted'");
        expect(rules).toContain("data.get('liveStatus', '') != 'deleted'");
        expect(rules).toContain("isPublicGameReadTeam(teamData) || isShareableGameDocument(data)");
        expect(rules).toContain("data.get('shareable', false) == true");
        expect(rules).toContain("data.get('publicCalendar', false) == true");
        expect(collectionGroupGamesHelper).toContain('let parentTeamPath = /databases/$(database)/documents/$(teamPath);');
        expect(collectionGroupGamesHelper).toContain('let parentTeam = get(parentTeamPath).data;');
        expect(collectionGroupGamesHelper).toContain('return parentTeam != null &&');
        expect(collectionGroupGamesHelper).toContain('canReadManagedTeamDocument(parentTeam)');
        expect(collectionGroupGamesHelper).not.toContain('canReadPublicGameDocument(parentTeam, data)');
        expect(collectionGroupGamesHelper).not.toContain('canReadManagedTeamDocument(get(/databases/$(database)/documents/$(teamPath)).data)');
        expect(collectionGroupGamesHelper).not.toContain('canReadPublicGameDocument(get(/databases/$(database)/documents/$(teamPath)).data, data)');
        expect(collectionGroupGamesHelper.match(/get\(parentTeamPath\)/g) || []).toHaveLength(1);
        expect(collectionGroupGamesHelper).not.toContain('exists(parentTeamPath)');
        expect(rules).not.toContain('canReadTeamDocument(get(/databases/$(database)/documents/$(teamPath)).data)');
        expect(rules).toContain('canReadGameDocument(teamId, gameId, get(gamePath).data) ||');
        expect(rules).toContain('canReadPublicGameDocument(get(teamPath).data, get(gamePath).data)');
    });

    it('preserves signed-in access for team staff, parents, scoped helpers, and officials', () => {
        expect(rules).toContain('isTeamOwnerOrAdmin(teamId)');
        expect(rules).toContain('isParentForTeam(teamId)');
        expect(rules).toContain('canScorekeepGame(teamId, gameId)');
        expect(rules).toContain('canVideographGame(teamId, gameId)');
        expect(rules).toContain('isAuthorizedOfficialForGame(data)');
        expect(rules).toContain("request.auth.uid in data.get('officiatingAuthorizedUserIds', [])");
    });

    it('requires verified ownership for every email-derived officiating grant', () => {
        expect(authorizedOfficialHelper).toContain(
            "verifiedAuthEmailMatchesAny(data.get('officiatingAuthorizedEmails', []))"
        );
        expect(officialUpdateHelper).toContain(
            "verifiedAuthEmailMatchesAny(resource.data.get('officiatingAuthorizedEmails', []))"
        );
        expect(officiatingNotificationRules).toContain(
            "verifiedAuthEmailMatches(resource.data.get('recipientOfficialEmail', null))"
        );
    });

    it('keeps canonical UID-derived officiating grants independent of email matching', () => {
        expect(authorizedOfficialHelper).toContain(
            "request.auth.uid in data.get('officiatingAuthorizedUserIds', [])"
        );
        expect(officialUpdateHelper).toContain(
            "request.auth.uid in resource.data.get('officiatingAuthorizedUserIds', [])"
        );
    });

    it('keeps shared-game documents private while preserving sanitized live subcollection access', () => {
        expect(rules).toContain('function canReadSharedGameForExistingTeam(data, teamId)');
        expect(rules).toContain('function canReadSharedGameForTeamId(data, teamId)');
        expect(rules).toContain('function canReadCollectionGroupSharedGameDocument(data)');
        expect(rules).toContain('function canReadPublicSharedGameDocument(data)');
        expect(rules).toContain('function canReadSharedGameSubcollectionDocument(sharedGamePath)');
        expect(collectionGroupSharedGamesRules).toContain('allow read: if canReadCollectionGroupSharedGameDocument(resource.data);');
        expect(collectionGroupSharedGamesRules).not.toContain('allow read: if true;');
        expect(collectionGroupSharedGamesHelper).toContain("canReadSharedGameForTeamId(data, data.get('homeTeamId', null))");
        expect(collectionGroupSharedGamesHelper).toContain("canReadSharedGameForTeamId(data, data.get('awayTeamId', null))");
        expect(sharedGamesSubcollectionRules).toContain("liveGameCollection in [");
        expect(sharedGamesSubcollectionRules).toContain("'events'");
        expect(sharedGamesSubcollectionRules).toContain("'aggregatedStats'");
        expect(sharedGamesSubcollectionRules).toContain("'liveEvents'");
        expect(sharedGamesSubcollectionRules).toContain("'liveChat'");
        expect(sharedGamesSubcollectionRules).toContain("'liveReactions'");
        expect(sharedGamesSubcollectionRules).toContain('canReadSharedGameSubcollectionDocument(');
        expect(sharedGamesSubcollectionRules).toContain('/databases/$(database)/documents/$(path)/sharedGames/$(gameId)');
        expect(sharedGamesSubcollectionRules).not.toContain('allow read: if true;');
        expect(rules).toContain('canReadPublicGameDocument(teamData, data)');
        expect(rules).toContain('isTeamOwnerOrAdmin(teamId) ||');
        expect(rules).toContain('isParentForTeam(teamId) ||');
    });
});
