'use strict';

const { isDeepStrictEqual: equal } = require('node:util');
const { hasRulesManagerGrant } = require('./delegated-team-context-core.cjs');
const { hasRestrictedRosterFieldValues } = require('./player-share-preview-core.cjs');
const { isStrictPublicTeam, normalizeTeamId } = require('./public-team-api-core.cjs');
const { isOpportunityTeamDiscoverable } = require('./public-opportunities-core.cjs');

const MAX_MANIFEST_BYTES = 4 * 1024 * 1024;
const PUBLIC_SCOPE = 'public-games';
const ATHLETE_PROFILE_PROJECTION_SCHEMA_VERSION = 1;

const map = value => !!value && Object.getPrototypeOf(value) === Object.prototype;
const exact = (value, ...keys) => map(value) && Object.keys(value).length === keys.length &&
  keys.every(key => Object.hasOwn(value, key));
const segment = value => typeof value === 'string' && !!value && Buffer.byteLength(value) <= 1500 &&
  !value.includes('/') && value !== '.' && value !== '..' && !/^__.*__$/s.test(value);
const tuple = ({ teamId, playerId }) => ({ teamId, playerId });
const pair = row => map(row) && Object.hasOwn(row, 'teamId') && Object.hasOwn(row, 'playerId') &&
  segment(row.teamId) && segment(row.playerId);
const key = row => JSON.stringify([row.teamId, row.playerId]);
// Rules membership matches list values or map keys, including a false map value.
const indexIncludes = (index, value) => Array.isArray(index) ? index.includes(value) :
  map(index) && Object.hasOwn(index, value);

async function enabledUid(auth, context, HttpsError) {
  const uid = context?.auth?.uid;
  if (!segment(uid)) throw new HttpsError('unauthenticated', 'Sign in to continue.');
  let user;
  try {
    user = await auth.getUser(uid);
  } catch (error) {
    if (error?.code !== 'auth/user-not-found') {
      throw new HttpsError('unavailable', 'The signed-in account could not be verified.');
    }
  }
  if (user?.uid !== uid) throw new HttpsError('unauthenticated', 'The signed-in account no longer exists.');
  if (user.disabled === true) throw new HttpsError('permission-denied', 'This account is disabled.');
  return uid;
}

function noStore(context) {
  const response = context?.rawRequest?.res;
  const set = response?.setHeader || response?.set;
  set?.call(response, 'Cache-Control', 'private, no-store, max-age=0');
}

// Read successful absences separately from incomplete/failed reads.
function readData(snapshot) {
  if (snapshot?.exists === false) return null;
  const data = snapshot?.exists === true ? snapshot.data() : null;
  if (!map(data)) throw new Error('Incomplete profile read');
  return data;
}

const saved = profile => !!profile && (Object.hasOwn(profile, 'athlete') ||
  Array.isArray(profile.seasons) || profile.profileProjectionSchemaVersion === ATHLETE_PROFILE_PROJECTION_SCHEMA_VERSION);

function emptyReservation(profile) {
  const fields = ['parentUserId', 'mediaUploadReservation', 'privacy', 'createdAt', 'updatedAt'];
  return !saved(profile) && profile?.mediaUploadReservation === true &&
    (!Object.hasOwn(profile, 'privacy') || profile.privacy === 'private') &&
    Object.keys(profile).every(key => fields.includes(key)) &&
    ['createdAt', 'updatedAt'].every(key => !Object.hasOwn(profile, key) ||
      profile[key] instanceof require('firebase-admin/firestore').Timestamp);
}

function rowPair(row) {
  if (!map(row)) return null;
  if (pair(row)) {
    return !Object.hasOwn(row, 'seasonKey') || row.seasonKey === row.teamId + '::' + row.playerId ? tuple(row) : null;
  }
  if (typeof row.seasonKey !== 'string' || Buffer.byteLength(row.seasonKey) > 3002) return null;
  let resolved = null;
  for (let i = row.seasonKey.indexOf('::'); i >= 0; i = row.seasonKey.indexOf('::', i + 1)) {
    const teamId = row.seasonKey.slice(0, i), playerId = row.seasonKey.slice(i + 2);
    if (!segment(teamId) || !segment(playerId) ||
        (Object.hasOwn(row, 'teamId') && row.teamId !== teamId) ||
        (Object.hasOwn(row, 'playerId') && row.playerId !== playerId)) continue;
    if (resolved) return null;
    resolved = { teamId, playerId };
  }
  return resolved;
}

function retainedRows(profile) {
  const rows = Array.isArray(profile?.seasons) ? profile.seasons : [];
  const pairs = rows.map(rowPair), seen = new Set(), duplicates = new Set();
  for (const value of pairs.filter(Boolean)) {
    if (seen.has(key(value))) duplicates.add(key(value));
    seen.add(key(value));
  }
  return rows.map((row, savedIndex) => {
    const value = pairs[savedIndex];
    return { row, identity: value && !duplicates.has(key(value)) ? value : { savedIndex } };
  });
}

const wireTime = value => Number.isSafeInteger(value?.seconds) &&
  Number.isInteger(value.nanoseconds) && value.nanoseconds >= 0 && value.nanoseconds < 1e9 ?
  { seconds: value.seconds, nanoseconds: value.nanoseconds } : null;
function versions(snapshot) {
  const createTime = wireTime(snapshot.createTime), updateTime = wireTime(snapshot.updateTime);
  if (!createTime || !updateTime || createTime.seconds > updateTime.seconds ||
    (createTime.seconds === updateTime.seconds && createTime.nanoseconds > updateTime.nanoseconds)) {
    throw new Error('Incomplete profile version');
  }
  return { createTime, updateTime };
}

function baseline(snapshot, profile) {
  const tagged = field => {
    if (!Object.hasOwn(profile, field)) return { state: 'absent' };
    const value = profile[field];
    if (value === null) return { state: 'null' };
    const serialized = field === 'updatedAt' ? wireTime(value) : value;
    if (field === 'updatedAt' ? !serialized : typeof serialized !== 'string') throw new Error('Invalid audit field');
    return { state: 'value', value: serialized };
  };
  if (!segment(snapshot.id)) throw new Error('Invalid profile snapshot ID');
  return { profileId: snapshot.id, ...versions(snapshot), updatedAt: tagged('updatedAt'),
    privacy: tagged('privacy'), selection: retainedRows(profile).map(({ identity }) => identity) };
}

async function seasonScope(transaction, firestore, uid, token) {
  const get = async path => readData(await transaction.get(firestore.doc(path)));
  const user = await get('users/' + uid);
  const links = user && Object.hasOwn(user, 'parentOf') ? user.parentOf : [];
  if (!Array.isArray(links) || links.some(row => !map(row))) throw new Error('Incomplete parent links');
  const linked = new Map(links.filter(pair).map(row => [key(row), tuple(row)]));
  const teams = new Map();
  async function readTeam({ teamId }) {
    if (!teams.has(teamId)) teams.set(teamId, get('teams/' + teamId).then(team => {
      const manager = !!team && hasRulesManagerGrant(team, uid, user, token);
      return { manager, rawTeam: team, team: manager || indexIncludes(user?.parentTeamIds, teamId) ? team : null };
    }));
    return teams.get(teamId);
  }
  async function readSource(identity, editor = false) {
    const { manager, rawTeam, team: canonical } = await readTeam(identity);
    const { teamId, playerId } = identity;
    const team = canonical || (editor && normalizeTeamId(teamId) === teamId &&
      playerId.length <= 128 && playerId.trim() === playerId &&
      [user?.parentTeamIds, user?.parentPlayerKeys].every(index => index === undefined || Array.isArray(index) || map(index)) &&
      isStrictPublicTeam(rawTeam) && isOpportunityTeamDiscoverable(rawTeam) ? rawTeam : null);
    if (!team) return null;
    const player = await get('teams/' + teamId + '/players/' + playerId);
    return player && (manager || indexIncludes(user?.parentPlayerKeys, teamId + '::' + playerId) ||
      (team.isPublic === true && !hasRestrictedRosterFieldValues(player))) ? { team, canonical: !!canonical } : null;
  }
  return { linked, readTeam, readSource };
}

function seasonUnavailable(HttpsError) {
  return new HttpsError('failed-precondition', 'A selected season is unavailable.', { reason: 'season-unavailable' });
}

// Opaque or duplicate rows can be kept exactly but cannot provide public retention.
// An ambiguous legacy key may still describe this pair; do not count it as a new pair.
function publicChoice(stored, identity, team) {
  const matches = stored.filter(({ row }) => {
    if (pair(row) && equal(tuple(row), identity)) return true;
    const resolved = rowPair(row);
    if (resolved) return equal(resolved, identity);
    return map(row) && row.seasonKey === identity.teamId + '::' + identity.playerId &&
      optional(row, 'teamId', value => value === identity.teamId) &&
      optional(row, 'playerId', value => value === identity.playerId);
  });
  if (!matches.length) return team.athleteProfilesEnabled !== false;
  return matches.length === 1 && equal(matches[0].identity, identity) &&
    validLimitedRow(matches[0].row) && !Object.hasOwn(matches[0].row.statEvidence, 'publicManifest');
}

async function freshManifest({ build, transaction, identity, team, HttpsError }) {
  try {
    const games = await build(transaction, identity.teamId, team);
    const manifest = { ...identity, readComplete: true, games };
    if (Buffer.byteLength(JSON.stringify(manifest)) > MAX_MANIFEST_BYTES) throw new Error();
    return manifest;
  } catch {
    throw new HttpsError('unavailable', 'Public season games are unavailable.');
  }
}

function createAthleteSeasonOptionsHandler({ firestore, auth, HttpsError, loadPublicManifest }) {
  return async (data, context = {}) => {
    noStore(context);
    const uid = await enabledUid(auth, context, HttpsError);
    const editor = !!loadPublicManifest && map(data) && data.editor === true &&
      Object.keys(data).every(field => ['editor', 'profileId', 'manifestFor'].includes(field)) &&
      optional(data, 'profileId', segment) &&
      optional(data, 'manifestFor', value => exact(value, 'teamId', 'playerId') && pair(value));
    const reservation = exact(data, 'profileId', 'reservation') && data.reservation === true && segment(data.profileId);
    if (!reservation && !editor && !exact(data) && !(exact(data, 'profileId') && segment(data.profileId))) {
      throw new HttpsError('invalid-argument', 'Invalid athlete profile options request.');
    }
    try {
      const result = await firestore.runTransaction(async transaction => {
        let opened = null, stored = [], rows = [];
        if (data.profileId) {
          const snap = await transaction.get(firestore.doc('athleteProfiles/' + data.profileId));
          const profile = readData(snap);
          if (reservation) {
            if (profile?.parentUserId !== uid || !emptyReservation(profile)) {
              throw new HttpsError('permission-denied', 'No owned media reservation at this ID.');
            }
            if (snap.id !== data.profileId) throw new Error('Incomplete reservation read');
            return { profileId: snap.id, createTime: versions(snap).createTime };
          }
          if (!saved(profile) || profile.parentUserId !== uid) {
            throw new HttpsError('permission-denied', 'You do not own a saved athlete profile at this ID.');
          }
          opened = baseline(snap, profile);
          stored = opened.selection;
          if (editor) rows = retainedRows(profile);
        }
        const scope = await seasonScope(transaction, firestore, uid, context.auth.token);
        const retained = new Set(stored.filter(pair).map(key));
        let manifest;
        const options = await Promise.all([...scope.linked.values()].map(async identity => {
          if (editor) {
            const source = await scope.readSource(identity, true);
            const publicEligible = source && !source.canonical && publicChoice(rows, identity, source.team);
            if (publicEligible && equal(data.manifestFor, identity)) {
              manifest = await freshManifest({ build: loadPublicManifest, transaction, identity, team: source.team, HttpsError });
            }
            return { ...identity, linked: true, retained: retained.has(key(identity)),
              status: publicEligible ? 'available' : !source?.canonical ? 'unavailable' :
                source.team.athleteProfilesEnabled === false ? 'off' : 'available',
              ...(publicEligible ? { scope: PUBLIC_SCOPE } : {}) };
          }
          const { team } = await scope.readTeam(identity);
          return { ...identity, linked: true, retained: retained.has(key(identity)),
            status: !team ? 'unavailable' : team.athleteProfilesEnabled === false ? 'off' : 'available' };
        }));
        for (const identity of stored) {
          if (!pair(identity) || !scope.linked.has(key(identity))) {
            options.push({ ...identity, linked: false, retained: true, status: 'unavailable' });
          }
        }
        if (editor && data.manifestFor && !manifest) throw seasonUnavailable(HttpsError);
        return { baseline: opened, options, ...(manifest ? { manifest } : {}) };
      }, { readOnly: true });
      await enabledUid(auth, context, HttpsError);
      return result;
    } catch (error) {
      if (error instanceof HttpsError) throw error;
      throw new HttpsError('unavailable', 'Athlete profile options are unavailable.');
    }
  };
}

const optional = (value, key, validate) => !Object.hasOwn(value, key) || validate(value[key]);
const nullableNumber = value => value === null || Number.isFinite(value);
const statMap = (value, validate) => map(value) && Object.values(value).every(validate);
const validTotals = (value, timeKey) => optional(value, 'gamesPlayed', Number.isFinite)
  && optional(value, timeKey, nullableNumber)
  && optional(value, 'statTotals', stats => statMap(stats, Number.isFinite));

// The editor serializes per-game averages as decimal strings via toFixed.
const validAverage = value => Number.isFinite(value) || (typeof value === 'string'
  && /^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(value) && Number.isFinite(Number(value)));
const validCareerSummary = summary => validTotals(summary, 'totalMinutes')
  && optional(summary, 'statAverages', stats => statMap(stats, validAverage));

function validLimitedRow(row) {
  const evidence = row.statEvidence;
  return map(evidence) && evidence.scope === PUBLIC_SCOPE && evidence.visibility === 'public' &&
    evidence.complete === false && evidence.readComplete === true &&
    Number.isSafeInteger(row.gamesPlayed) && row.gamesPlayed >= 0 &&
    (row.totalTimeMs === null ? row.playingTimeComplete === false :
      Number.isFinite(row.totalTimeMs) && row.totalTimeMs >= 0) &&
    statMap(row.statTotals, Number.isFinite) && Array.isArray(row.gameClips) && !row.gameClips.length;
}

const omittedStatKeys = evidence => Array.isArray(evidence?.omittedOrIncompleteStatKeys)
  ? evidence.omittedOrIncompleteStatKeys.filter(key => typeof key === 'string') : [];
const includesOmittedStat = (stats, keys) => stats && keys.some(key => Object.hasOwn(stats, key));

function consistentLimitedCareer(summary, seasons) {
  const evidence = summary.statEvidence;
  if (evidence?.complete !== false || Object.hasOwn(evidence, 'publicManifest')) return false;
  if (seasons.some(row => row?.playingTimeComplete === false) &&
    (summary.totalMinutes !== null || summary.playingTimeComplete !== false)) return false;
  const omitted = [...new Set(seasons.flatMap(row => omittedStatKeys(row?.statEvidence)))];
  return !includesOmittedStat(summary.statTotals, omitted) && !includesOmittedStat(summary.statAverages, omitted);
}

async function verifySeasons({ transaction, firestore, uid, token, existing, profile, selection, HttpsError, loadPublicManifest }) {
  const invalid = () => { throw new HttpsError('invalid-argument', 'Invalid athlete season selection or summary.'); };
  const unavailable = () => { throw seasonUnavailable(HttpsError); };
  const stored = retainedRows(existing);
  const byPair = new Map(stored.filter(value => pair(value.identity)).map(value => [key(value.identity), value.row]));
  const used = new Set(), needsSource = [];
  const seasons = profile.seasons.map((row, index) => {
    const identity = selection ? selection[index] : rowPair(row);
    const opaque = selection ?
      exact(identity, 'savedIndex') && Number.isSafeInteger(identity.savedIndex) &&
        stored[identity.savedIndex]?.identity.savedIndex === identity.savedIndex ? identity.savedIndex : -1 :
      stored.findIndex((value, i) => !pair(value.identity) && !used.has(i) && equal(row, value.row));
    if (opaque >= 0) {
      if (used.has(opaque) || !equal(row, stored[opaque].row)) invalid();
      used.add(opaque);
      return stored[opaque].row;
    }
    if (!pair(identity) || (selection && !exact(identity, 'teamId', 'playerId'))) invalid();
    const id = key(identity);
    if (used.has(id)) invalid();
    used.add(id);
    if (byPair.has(id) && equal(row, byPair.get(id))) return byPair.get(id);
    if (!pair(row) || !equal(rowPair(row), identity) || !Array.isArray(row.gameClips) ||
        !validTotals(row, 'totalTimeMs') || row.gameClips.some(clip =>
          (Object.hasOwn(clip, 'teamId') && clip.teamId !== identity.teamId) ||
          !['startMs', 'endMs'].every(field => optional(clip, field, nullableNumber)))) invalid();
    const marked = row.statEvidence?.scope === PUBLIC_SCOPE;
    if (selection && !marked && row.statEvidence && Object.hasOwn(row.statEvidence, 'publicManifest')) invalid();
    if (selection && marked && (!validLimitedRow(row) ||
      (row.playingTimeComplete === false && row.totalTimeMs !== null) ||
      includesOmittedStat(row.statTotals, omittedStatKeys(row.statEvidence)))) invalid();
    needsSource.push({ identity, id, retained: byPair.has(id), index, marked });
    return row;
  });
  // Check the resulting selection, including exact keeps, without re-reading their sources.
  if (selection && seasons.some(row => row?.statEvidence?.scope === PUBLIC_SCOPE) &&
    !consistentLimitedCareer(profile.careerSummary, seasons)) invalid();
  if (!needsSource.length) return seasons;
  const scope = await seasonScope(transaction, firestore, uid, token);
  for (const { id, retained } of needsSource) {
    if (!scope.linked.has(id)) {
      if (retained) unavailable();
      throw new HttpsError('permission-denied', 'A selected season is not linked to your account.');
    }
  }
  const sources = await Promise.all(needsSource.map(({ identity, marked }) =>
    scope.readSource(identity, !!loadPublicManifest && marked)));
  const inventories = new Map();
  const build = (tx, teamId, team) => {
    if (!inventories.has(teamId)) inventories.set(teamId, loadPublicManifest(tx, teamId, team));
    return inventories.get(teamId);
  };
  if (sources.some(source => !source)) unavailable();
  for (const [i, { index, identity, marked }] of needsSource.entries()) {
    const source = sources[i];
    if (!selection || !marked) continue;
    if (!loadPublicManifest || source.canonical || !publicChoice(stored, identity, source.team)) unavailable();
    const manifest = await freshManifest({ build, transaction, identity, team: source.team, HttpsError });
    const row = seasons[index], { publicManifest, ...statEvidence } = row.statEvidence;
    if (!equal(publicManifest, manifest)) unavailable();
    const completed = game => [game.sourceStatus, game.liveStatus].some(status => ['completed', 'final'].includes(status));
    const eligible = manifest.games.filter(game => !game.trackingEngine || completed(game)).length;
    if (row.gamesPlayed > eligible || (!eligible && (row.totalTimeMs !== 0 || Object.keys(row.statTotals).length))) invalid();
    seasons[index] = { ...row, statEvidence };
  }
  const off = needsSource.filter(({ retained, marked }, i) => !retained && (!selection || !marked) &&
    sources[i].team.athleteProfilesEnabled === false)
    .map(({ identity }) => identity);
  if (off.length) throw new HttpsError('failed-precondition', 'A selected team is not accepting new seasons.',
    { reason: 'season-off', seasons: off });
  return seasons;
}

module.exports = { ATHLETE_PROFILE_PROJECTION_SCHEMA_VERSION, baseline, createAthleteSeasonOptionsHandler, enabledUid, exact, noStore, readData,
  emptyReservation, saved, segment, validCareerSummary, verifySeasons, versions };
