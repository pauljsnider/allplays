'use strict';

const DELEGATED_PERMISSION_KEYS = Object.freeze({
  scorekeeping: 'scorekeeping',
  videography: 'videography',
  streaming: 'streaming',
  media: 'teamMediaManagement'
});

function cleanText(value, maxLength = 256) {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  return String(value).replace(/\s+/g, ' ').trim().slice(0, maxLength);
}

function normalizeId(value, fieldName) {
  if (typeof value !== 'string' || value !== value.trim() || !value || value.length > 128 || value.includes('/')) {
    const error = new Error(`${fieldName} is invalid.`);
    error.code = 'invalid-argument';
    throw error;
  }
  return value;
}

function normalizeEmail(value) {
  return cleanText(value, 320).toLowerCase();
}

function getCanonicalOwnerIdState(team = {}) {
  if (!Object.prototype.hasOwnProperty.call(team || {}, 'ownerId')) {
    return { state: 'legacy', ownerId: '' };
  }
  const ownerId = team.ownerId;
  if (ownerId === '') return { state: 'legacy', ownerId: '' };
  if (typeof ownerId === 'string'
    && ownerId === ownerId.trim()
    && ownerId.length <= 128
    && !ownerId.includes('/')) {
    return { state: 'canonical', ownerId };
  }
  return { state: 'invalid', ownerId: '' };
}

function normalizeStringList(value) {
  return Array.from(new Set(
    (Array.isArray(value) ? value : [])
      .filter((entry) => typeof entry === 'string')
      .map((entry) => entry.trim())
      .filter(Boolean)
  ));
}

function cleanHttpUrl(value) {
  const text = cleanText(value, 2048);
  if (!text) return null;
  try {
    const url = new URL(text);
    return (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password
      ? url.toString()
      : null;
  } catch {
    return null;
  }
}

function getRecordedReplayPaywallSetting(team = {}) {
  return [
    team?.teamPassConfig?.recordedReplayPaywallEnabled,
    team?.teamPass?.recordedReplayPaywallEnabled,
    team?.premiumFeatures?.recordedReplayPaywallEnabled,
    team?.recordedReplayPaywallEnabled,
    team?.recordedReplayTeamPassRequired
  ].find((value) => typeof value === 'boolean');
}

function hasSelectedGrant(team, permissionName, uid) {
  const permission = team?.teamPermissions?.[permissionName];
  return permission?.mode === 'selected' && normalizeStringList(permission.memberIds).includes(uid);
}

function hasConfirmedRsvp(rsvp) {
  const response = cleanText(rsvp?.response || rsvp?.status, 32).toLowerCase();
  return ['going', 'yes', 'confirmed', 'attending'].includes(response);
}

function isGameDayEligible(game) {
  if (!game || typeof game !== 'object') return false;
  const status = cleanText(game.status || 'scheduled', 32).toLowerCase();
  const liveStatus = cleanText(game.liveStatus, 32).toLowerCase();
  const terminalStatuses = ['cancelled', 'canceled', 'completed', 'finished', 'final', 'deleted'];
  return !terminalStatuses.includes(status) && !terminalStatuses.includes(liveStatus);
}

function hasAllConfirmedGrant(team, permissionName, rsvp, game) {
  return team?.teamPermissions?.[permissionName]?.mode === 'all_confirmed'
    && isGameDayEligible(game)
    && hasConfirmedRsvp(rsvp);
}

function hasFullTeamAccess({ uid, email, user }, team) {
  if (user?.isAdmin === true || user?.isPlatformAdmin === true) return true;
  const owner = getCanonicalOwnerIdState(team);
  if (owner.state === 'canonical' && owner.ownerId === uid) return true;
  if (!email) return false;
  const adminEmails = normalizeStringList(team?.adminEmails).map(normalizeEmail);
  if (adminEmails.includes(email)) return true;
  const legacyOwnerEmails = Array.from(new Set(
    [team?.ownerEmail, team?.ownerEmailLower].map(normalizeEmail).filter(Boolean)
  ));
  return owner.state === 'legacy'
    && legacyOwnerEmails.length === 1
    && legacyOwnerEmails[0] === email;
}

function resolveDelegatedAccess({ uid, email, emailVerified = false, user, teamId, team, game, rsvp }) {
  const full = hasFullTeamAccess({ uid, email, user }, team);
  const parent = normalizeStringList(user?.parentTeamIds).includes(teamId);
  const scorekeeping = full
    || hasSelectedGrant(team, DELEGATED_PERMISSION_KEYS.scorekeeping, uid)
    || hasAllConfirmedGrant(team, DELEGATED_PERMISSION_KEYS.scorekeeping, rsvp, game);
  const videography = full
    || hasSelectedGrant(team, DELEGATED_PERMISSION_KEYS.videography, uid)
    || hasAllConfirmedGrant(team, DELEGATED_PERMISSION_KEYS.videography, rsvp, game);
  const streamingPermission = team?.teamPermissions?.streaming;
  const legacyStreamMode = cleanText(team?.streamAccessMode, 40).toLowerCase();
  const legacySelectedStreaming = Boolean(
    email
    && emailVerified === true
    && ['selected_volunteers', 'selected'].includes(legacyStreamMode)
    && normalizeStringList(team?.streamVolunteerEmails).map(normalizeEmail).includes(email)
  );
  const legacyConfirmedStreaming = ['confirmed_members', 'all_confirmed'].includes(legacyStreamMode)
    && isGameDayEligible(game)
    && hasConfirmedRsvp(rsvp);
  const selectedStreaming = streamingPermission?.mode === 'selected'
    && normalizeStringList(streamingPermission.memberIds).includes(uid);
  const confirmedStreaming = hasAllConfirmedGrant(team, DELEGATED_PERMISSION_KEYS.streaming, rsvp, game);
  const streaming = full
    || selectedStreaming
    || confirmedStreaming
    || legacySelectedStreaming
    || legacyConfirmedStreaming;
  const streamingMode = full
    ? 'full'
    : (selectedStreaming || legacySelectedStreaming ? 'selected' : 'all_confirmed');
  const media = full || hasSelectedGrant(team, DELEGATED_PERMISSION_KEYS.media, uid);

  return {
    full,
    parent,
    scorekeeping,
    videography,
    streaming,
    media,
    modes: {
      ...(scorekeeping ? { scorekeeping: full ? 'full' : cleanText(team?.teamPermissions?.scorekeeping?.mode, 32) || 'selected' } : {}),
      ...(videography ? { videography: full ? 'full' : cleanText(team?.teamPermissions?.videography?.mode, 32) || 'selected' } : {}),
      ...(streaming ? { streaming: streamingMode } : {}),
      ...(media ? { media: full ? 'full' : 'selected' } : {})
    }
  };
}

function buildCompatibilityPermissions(uid, access) {
  const permissions = {};
  for (const [accessKey, permissionKey] of Object.entries(DELEGATED_PERMISSION_KEYS)) {
    if (!access[accessKey]) continue;
    const reportedMode = access.modes?.[accessKey];
    const mode = reportedMode === 'all_confirmed' ? 'all_confirmed' : 'selected';
    permissions[permissionKey] = {
      mode,
      memberIds: mode === 'selected' ? [uid] : []
    };
  }
  return permissions;
}

function serializeDelegatedTeamContext(teamId, team, uid, access) {
  const photoUrl = cleanHttpUrl(
    team?.photoUrl || team?.teamPhotoUrl || team?.logoUrl || team?.teamLogoUrl || team?.imageUrl
  );
  const item = {
    id: teamId,
    name: cleanText(team?.name || team?.teamName, 160) || 'Team',
    sport: cleanText(team?.sport, 80) || null,
    photoUrl,
    active: team?.active !== false,
    archived: team?.archived === true,
    status: cleanText(team?.status, 32) || null,
    isPublic: team?.isPublic === true,
    isDelegatedTeamContext: true,
    delegatedAccess: {
      full: access.full === true,
      parent: access.parent === true,
      scorekeeping: access.scorekeeping === true,
      videography: access.videography === true,
      streaming: access.streaming === true,
      media: access.media === true,
      modes: { ...access.modes }
    },
    teamPermissions: buildCompatibilityPermissions(uid, access)
  };

  const recordedReplayPaywallEnabled = getRecordedReplayPaywallSetting(team);
  if (typeof recordedReplayPaywallEnabled === 'boolean') {
    item.recordedReplayPaywallEnabled = recordedReplayPaywallEnabled;
  }
  if (team?.excludePlayingTime === true) {
    item.excludePlayingTime = true;
  }

  if (access.full || access.parent || access.streaming) {
    item.twitchChannel = cleanText(team?.twitchChannel, 160) || null;
    item.streamEmbedUrl = cleanHttpUrl(team?.streamEmbedUrl);
    item.youtubeEmbedUrl = cleanHttpUrl(team?.youtubeEmbedUrl);
    item.youtubeVideoId = cleanText(team?.youtubeVideoId, 160) || null;
    item.streamUrl = cleanHttpUrl(team?.streamUrl || team?.livestreamUrl);
  }
  return item;
}

function createDelegatedTeamContextHandler({ loadTeam, loadUser, loadGame, loadRsvp, makeError }) {
  return async function getDelegatedTeamContext(data = {}, context = {}) {
    const uid = cleanText(context?.auth?.uid, 128);
    if (!uid) throw makeError('unauthenticated', 'Authentication is required.');

    let teamId;
    let gameId = null;
    try {
      teamId = normalizeId(data?.teamId, 'teamId');
      gameId = data?.gameId == null || data.gameId === '' ? null : normalizeId(data.gameId, 'gameId');
    } catch (error) {
      throw makeError('invalid-argument', error.message);
    }

    const [team, user] = await Promise.all([loadTeam(teamId), loadUser(uid)]);
    if (!team) throw makeError('not-found', 'Team not found.');
    const [game, rsvp] = gameId
      ? await Promise.all([loadGame(teamId, gameId), loadRsvp(teamId, gameId, uid)])
      : [null, null];
    if (gameId && !game) throw makeError('not-found', 'Game not found.');

    const email = normalizeEmail(context?.auth?.token?.email);
    const emailVerified = context?.auth?.token?.email_verified === true;
    const access = resolveDelegatedAccess({ uid, email, emailVerified, user: user || {}, teamId, team, game, rsvp });
    if (!access.full && !access.parent && !access.scorekeeping && !access.videography && !access.streaming && !access.media) {
      throw makeError('permission-denied', 'No current delegated team access was found.');
    }
    const item = serializeDelegatedTeamContext(teamId, team, uid, access);
    if (gameId && game) {
      item.delegatedAccess.classicStatsManager = access.full === true
        && hasRulesManagerGrant(team, uid, user, context.auth.token);
    }
    return { item };
  };
}

const reservedCandidateId = /^(?:\.{1,2}|__[\s\S]*__)$/;
const sharedCandidateId = /^(?:shared_|shared::|sharedh_)/;
const maxDateMs = 8_640_000_000_000_000;
const discardedGameStatuses = ['cancelled', 'canceled', 'deleted'];
const confirmedResponses = ['going', 'yes', 'confirmed', 'attending'];

function candidateId(value, name) {
  const id = normalizeId(value, name);
  if (reservedCandidateId.test(id)) throw new Error(`${name} is invalid.`);
  return id;
}

function candidateDate(value) {
  if (typeof value === 'string') {
    const iso = /^([0-9]{4}-[0-9]{2}-[0-9]{2})(?:T[0-9]{2}:[0-9]{2}(?::[0-9]{2}(?:\.[0-9]+)?)?(?:Z|[+-][0-9]{2}:[0-9]{2}))?$/.exec(value);
    if (!iso || iso[0] !== value) return null;
    const day = new Date(iso[1]);
    if (!Number.isFinite(day.getTime()) || !day.toISOString().startsWith(iso[1])) return null;
    value = Date.parse(value);
  } else if (value instanceof Date) {
    value = value.getTime();
  } else if (typeof value?.toMillis === 'function') {
    value = value.toMillis();
  }
  return Number.isFinite(value) && Math.abs(value) <= maxDateMs ? value : null;
}

function projectCandidate({ id, fields }) {
  try {
    candidateId(id, 'gameId');
  } catch {
    return null;
  }
  if (sharedCandidateId.test(id) || (fields.type != null && typeof fields.type !== 'string')) return null;
  const type = cleanText(fields.type, 32).toLowerCase() || 'game';
  const status = cleanText(fields.status, 32).toLowerCase() || 'scheduled';
  const liveStatus = cleanText(fields.liveStatus, 32).toLowerCase();
  if (type !== 'game' || [status, liveStatus].some(value => discardedGameStatuses.includes(value))) return null;
  return { id, type, date: candidateDate(fields.date), status, liveStatus };
}

function rawListIncludes(list, value) {
  return Array.isArray(list) && list.includes(value);
}

// Mirror hasTeamOwnerOrAdminAccess for this read. Resolver-only matches (such
// as platform admin or normalized legacy membership) do not grant inventory.
function hasRulesManagerGrant(team, uid, user, token) {
  if (team.ownerId === uid || user?.isAdmin === true) return true;
  const email = token?.email;
  if (token?.email_verified !== true || typeof email !== 'string' || !email) return false;
  const lower = email.toLowerCase();
  if ([email, lower].some(value => [value, ` ${value}`, `${value} `, ` ${value} `]
    .some(entry => rawListIncludes(team.adminEmails, entry)))) return true;
  const { ownerEmail = '', ownerEmailLower = '', ownerId = '' } = team;
  return ownerId === ''
    && typeof ownerEmail === 'string' && typeof ownerEmailLower === 'string'
    && (!ownerEmail || !ownerEmailLower || ownerEmail.toLowerCase() === ownerEmailLower.toLowerCase())
    && [ownerEmail, ownerEmailLower].some(value => value.toLowerCase() === lower);
}

function createListGameDayCandidatesHandler({ withSnapshot, makeError }) {
  return async function listGameDayCandidates(data, context = {}) {
    const auth = context?.auth;
    if (!auth) throw makeError('unauthenticated', 'Authentication is required.');
    let teamId;
    let uid;
    try {
      if (!data || Array.isArray(data) || Reflect.ownKeys(data).length !== 1 || !Object.hasOwn(data, 'teamId')) {
        throw new Error('Expected only teamId.');
      }
      teamId = candidateId(data.teamId, 'teamId');
      uid = candidateId(auth.uid, 'uid');
    } catch (error) {
      throw makeError('invalid-argument', error.message);
    }

    let result;
    try {
      result = await withSnapshot(teamId, async ({ loadTeam, loadUser, loadGames, loadRsvps }) => {
        const team = await loadTeam();
        if (!team || team.active === false || team.archived === true
          || ['archived', 'inactive', 'disabled'].includes(String(team.status || '').trim().toLowerCase())) {
          return 'not-found';
        }
        const user = await loadUser(uid);
        const token = auth.token;
        const email = typeof token?.email === 'string' ? token.email.toLowerCase() : '';
        const emailVerified = token?.email_verified === true;
        const input = { uid, email: normalizeEmail(email), emailVerified, user, teamId, team };
        const access = resolveDelegatedAccess(input);
        const permissions = team.teamPermissions;
        const legacyMode = team.streamAccessMode;
        const unconditional = (access.full && hasRulesManagerGrant(team, uid, user, token))
          || ['scorekeeping', 'streaming', 'videography'].some(key => access[key]
            && permissions?.[key]?.mode === 'selected' && rawListIncludes(permissions[key].memberIds, uid))
          || (access.streaming && email && emailVerified && ['selected_volunteers', 'selected'].includes(legacyMode)
            && rawListIncludes(team.streamVolunteerEmails, email));
        const confirmedScore = permissions?.scorekeeping?.mode === 'all_confirmed';
        const confirmedStream = permissions?.streaming?.mode === 'all_confirmed'
          || ['confirmed_members', 'all_confirmed'].includes(legacyMode);
        if (!unconditional && !confirmedScore && !confirmedStream) return 'permission-denied';

        const candidates = (await loadGames()).map(projectCandidate).filter(Boolean);
        let items = candidates;
        if (!unconditional) {
          const eligible = candidates.filter(isGameDayEligible);
          items = [];
          for (let offset = 0; offset < eligible.length; offset += 25) {
            const batch = eligible.slice(offset, offset + 25);
            const rsvps = await loadRsvps(batch.map(({ id }) => id), uid);
            batch.forEach((game, index) => {
              const rsvp = rsvps[index];
              if (!rsvp || !confirmedResponses.includes(Object.hasOwn(rsvp, 'response') ? rsvp.response : rsvp.status)) return;
              const scoped = resolveDelegatedAccess({ ...input, game, rsvp });
              if ((confirmedScore && scoped.scorekeeping) || (confirmedStream && scoped.streaming)) items.push(game);
            });
          }
          if (!items.length) return 'permission-denied';
        }
        items.sort((a, b) => (a.date ?? Infinity) - (b.date ?? Infinity) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
        return { items };
      });
    } catch {
      throw makeError('internal', 'Unable to list Game Day candidates.');
    }
    if (result === 'not-found') throw makeError(result, 'Team not found.');
    if (result === 'permission-denied') throw makeError(result, 'No current Game Day access was found.');
    return result;
  };
}

function createGameDayEntryContextHandler({ withSnapshot, makeError }) {
  return async function getGameDayEntryContext(data, context = {}) {
    const auth = context?.auth;
    if (!auth) throw makeError('unauthenticated', 'Authentication is required.');
    let teamId, uid, gameId = null;
    try {
      if (!data || typeof data !== 'object' || Array.isArray(data) || !Object.hasOwn(data, 'teamId')
        || Reflect.ownKeys(data).some(key => key !== 'teamId' && key !== 'gameId')) {
        throw new Error('Expected teamId and optional gameId.');
      }
      teamId = candidateId(data.teamId, 'teamId');
      uid = candidateId(auth.uid, 'uid');
      if (Object.hasOwn(data, 'gameId') && data.gameId !== null) {
        gameId = candidateId(data.gameId, 'gameId');
        if (sharedCandidateId.test(gameId)) throw new Error('gameId is invalid.');
      }
    } catch (error) {
      throw makeError('invalid-argument', error.message);
    }

    let result;
    try {
      result = await withSnapshot(teamId, async ({ loadTeam, loadUser, loadGame, loadRsvp }) => {
        const team = await loadTeam();
        if (!team || team.active === false || team.archived === true
          || ['archived', 'inactive', 'disabled'].includes(String(team.status || '').trim().toLowerCase())) {
          return 'missing-team';
        }
        const user = await loadUser(uid);
        const fields = gameId ? await loadGame(gameId) : null;
        if (gameId && !fields) return 'missing-game';
        if (fields?.type != null && (typeof fields.type !== 'string'
          || (cleanText(fields.type, 32).toLowerCase() || 'game') !== 'game')) return 'denied';

        const token = auth.token;
        const email = typeof token?.email === 'string' ? token.email.toLowerCase() : '';
        const emailVerified = token?.email_verified === true;
        const input = { uid, email: normalizeEmail(email), emailVerified, user, teamId, team };
        const resolver = resolveDelegatedAccess(input);
        const full = resolver.full && hasRulesManagerGrant(team, uid, user, token);
        const parent = rawListIncludes(user?.parentTeamIds, teamId);
        const access = { full, parent, modes: {} };
        const workspaceKeys = ['scorekeeping', 'streaming', 'videography'];
        const permissions = team.teamPermissions;
        const legacyMode = team.streamAccessMode;

        // Each capability needs its own strict grant, even when the general resolver is full.
        for (const [key, permission] of Object.entries(DELEGATED_PERMISSION_KEYS)) {
          const stored = permissions?.[permission];
          const selected = stored?.mode === 'selected' && rawListIncludes(stored.memberIds, uid);
          const legacyStream = key === 'streaming' && email && emailVerified
            && ['selected_volunteers', 'selected'].includes(legacyMode) && rawListIncludes(team.streamVolunteerEmails, email);
          if (full || (resolver[key] && (selected || legacyStream))) {
            access[key] = true;
            access.modes[key] = full ? 'full' : 'selected';
          }
        }

        if (!full && gameId) {
          const game = projectCandidate({ id: gameId, fields });
          if (!game) return 'denied';
          const possible = ['scorekeeping', 'streaming'].filter(key => !access[key]
            && (permissions?.[key]?.mode === 'all_confirmed'
              || (key === 'streaming' && ['confirmed_members', 'all_confirmed'].includes(legacyMode))));
          if (possible.length && isGameDayEligible(game)) {
            const rsvp = await loadRsvp(gameId, uid);
            if (rsvp && confirmedResponses.includes(Object.hasOwn(rsvp, 'response') ? rsvp.response : rsvp.status)) {
              const scoped = resolveDelegatedAccess({ ...input, game, rsvp });
              for (const key of possible) if (scoped[key]) {
                access[key] = true;
                access.modes[key] = 'all_confirmed';
              }
            }
          }
        }
        if (!workspaceKeys.some(key => access[key])) return 'denied';
        return { item: serializeDelegatedTeamContext(teamId, team, uid, access) };
      });
    } catch {
      throw makeError('internal', 'Unable to load Game Day context.');
    }
    if (result === 'missing-team') throw makeError('not-found', 'Team not found.');
    if (result === 'missing-game') throw makeError('not-found', 'Game not found.');
    if (result === 'denied') throw makeError('permission-denied', 'No current Game Day access was found.');
    return result;
  };
}

const scoringLifecycle = ['scheduled', 'live'];
const scoringEngines = [undefined, null, '', 'legacy', 'legacy-v1', 'classic', 'standard'];
const scoringNames = ['name', 'displayName', 'playerName'];
const scoringNumbers = ['number', 'num', 'jerseyNumber', 'playerNumber'];

function isScoringRecordAvailable(record) {
  return record.active !== false && record.archived !== true
    && record.deleted !== true && record.deletedAt == null;
}

function scoringDisplay(record, keys, allowNumber = false) {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (allowNumber && Number.isFinite(value)) return String(value);
  }
  return allowNumber ? '' : 'Player';
}

function readScoringIdentity(record, expected) {
  return Object.entries(expected).every(([key, value]) => !Object.hasOwn(record, key) || record[key] === value);
}

function createGameScoringPlayersHandler({ firestore, makeError }) {
  return async function getGameScoringPlayers(data, context) {
    if (!context?.auth) throw makeError('unauthenticated', 'Authentication is required.');
    let teamId, gameId, uid;
    try {
      teamId = candidateId(data?.teamId, 'teamId');
      gameId = candidateId(data?.gameId, 'gameId');
      uid = candidateId(context.auth.uid, 'uid');
    } catch (error) {
      throw makeError('invalid-argument', error.message);
    }

    const unavailable = 'Scoring roster unavailable.';
    if (sharedCandidateId.test(gameId)) throw makeError('permission-denied', unavailable);
    const teamPath = `teams/${teamId}`;
    const gamePath = `${teamPath}/games/${gameId}`;
    let result;
    try {
      // The roster and the grant that authorizes it must be from the same read timestamp.
      result = await firestore.runTransaction(async (transaction) => {
        const [team, game, rsvp] = await Promise.all([teamPath, gamePath, `${gamePath}/rsvps/${uid}`]
          .map(async path => {
            const snapshot = await transaction.get(firestore.doc(path));
            return snapshot.exists ? snapshot.data() : null;
          }));
        if (!team || !game || !isScoringRecordAvailable(team) || !isScoringRecordAvailable(game)
          || ['archived', 'inactive', 'disabled', 'deleted'].includes(String(team.status ?? '').trim().toLowerCase())
          || !readScoringIdentity(team, { id: teamId, teamId })
          || !readScoringIdentity(game, { id: gameId, gameId, teamId })
          || game.isSharedGame === true || game.isDbGame === false
          || (Object.hasOwn(game, 'type') && game.type !== 'game')
          || !['status', 'liveStatus'].every(key => !Object.hasOwn(game, key) || scoringLifecycle.includes(game[key]))
          || !scoringEngines.includes(game.trackingEngine)) return null;

        const permission = team.teamPermissions?.scorekeeping;
        const selected = permission?.mode === 'selected' && rawListIncludes(permission.memberIds, uid);
        const confirmed = permission?.mode === 'all_confirmed' && rsvp
          && confirmedResponses.includes(Object.hasOwn(rsvp, 'response') ? rsvp.response : rsvp.status);
        if (!selected && !confirmed) return null;

        const roster = await transaction.get(firestore.collection(`${teamPath}/players`).select(
          'active', 'archived', 'status', 'deleted', 'deletedAt', ...scoringNames, ...scoringNumbers));
        const items = [];
        for (const doc of roster.docs) {
          const row = doc.data();
          if (!isScoringRecordAvailable(row) || (Object.hasOwn(row, 'status') && row.status !== 'active')) continue;
          items.push({ id: doc.id, name: scoringDisplay(row, scoringNames), number: scoringDisplay(row, scoringNumbers, true) });
        }
        return { items };
      }, { readOnly: true });
    } catch {
      throw makeError('unavailable', unavailable);
    }
    if (!result) throw makeError('permission-denied', unavailable);
    return result;
  };
}

module.exports = {
  createGameDayEntryContextHandler,
  createGameScoringPlayersHandler,
  createListGameDayCandidatesHandler,
  createDelegatedTeamContextHandler,
  getRecordedReplayPaywallSetting,
  hasRulesManagerGrant,
  resolveDelegatedAccess,
  serializeDelegatedTeamContext
};
