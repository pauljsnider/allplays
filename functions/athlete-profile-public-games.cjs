'use strict';

const { canProjectPublicGame, normalizeTeamId, serializePublicGame } = require('./public-team-api-core.cjs');
const { projectSharedGameForPublicTeam } = require('./public-homepage-games-core.cjs');

const compare = (a, b) => a === b ? 0 : a < b ? -1 : 1;

async function readPublicSeasonGames({
  firestore, transaction, teamId, team, maxDocuments, loadServerReplayProjection, decodePublicSharedGamePath
}) {
  const teamPath = `teams/${teamId}/games`;
  const group = firestore.collectionGroup('sharedGames');
  const [teamGames, ...sharedGames] = await Promise.all([
    firestore.collection(teamPath), group.where('homeTeamId', '==', teamId), group.where('awayTeamId', '==', teamId)
  ].map(query => transaction.get(query.limit(maxDocuments + 1))));
  const inventory = new Map(), sharedLeaves = new Map();
  const broken = () => { throw new Error('Incomplete public season inventory'); };
  const serialize = game => canProjectPublicGame(team, game)
    ? serializePublicGame(game, { team, recordedReplayMarkerOnly: true }) : null;
  for (const [i, snapshot] of [teamGames, ...sharedGames].entries()) {
    if (!Array.isArray(snapshot?.docs) || snapshot.size !== snapshot.docs.length || snapshot.size > maxDocuments) broken();
    for (const doc of snapshot.docs) {
      const path = doc.ref?.path, id = doc.id, raw = doc.data();
      const shared = i !== 0;
      if (!raw || typeof id !== 'string' || typeof path !== 'string' ||
        (shared ? !path.endsWith('/sharedGames/' + id) && path !== 'sharedGames/' + id : path !== teamPath + '/' + id) ||
        (shared && raw[i === 1 ? 'homeTeamId' : 'awayTeamId'] !== teamId)) broken();
      if (inventory.has(path)) continue;
      const game = shared
        ? projectSharedGameForPublicTeam({ ...raw, id, _sharedGamePath: path }, teamId)
        : { ...raw, id };
      if (!game || !serialize(game)) continue;
      const loaded = await loadServerReplayProjection(game, path, { readDocument: ref => transaction.get(firestore.doc(ref)) });
      const projected = serialize(loaded);
      if (!projected) continue;
      inventory.set(path, { raw, projected, id, shared });
      if (shared) sharedLeaves.set(id, (sharedLeaves.get(id) || 0) + 1);
    }
  }

  const games = [], ids = new Set();
  for (const [path, row] of inventory) {
    const { raw, shared, id, projected } = row;
    const matches = !shared && raw.sharedGameId && sharedLeaves.get(raw.sharedGameId);
    if (matches > 1) broken();
    if (matches === 1) continue;

    const wireId = shared ? 'shared_' + encodeURIComponent(path) : id;
    const decoded = decodePublicSharedGamePath(wireId);
    // For shared IDs strict decode plus canonical encoding imply client decoder parity.
    // Ordinary normalized IDs cannot contain the legacy prefix or an encoded slash.
    if ((Object.hasOwn(raw, 'id') && raw.id !== id) || wireId.length > 128 ||
      projected.id !== wireId || Boolean(projected.isSharedGame) !== shared || ids.has(wireId) ||
      (shared ? decoded !== path : normalizeTeamId(id) !== id || decoded) ||
      (projected.trackingEngine === 'diamond-v2' &&
        [projected.sourceStatus, projected.liveStatus].includes('invalid'))) broken();
    ids.add(wireId);
    games.push({
      id: wireId, startsAt: projected.startsAt, sourceStatus: projected.sourceStatus,
      liveStatus: projected.liveStatus, isSharedGame: shared, trackingEngine: projected.trackingEngine || null
    });
  }
  return games.sort((a, b) => compare(a.startsAt, b.startsAt) || compare(a.id, b.id));
}

module.exports = { readPublicSeasonGames };
