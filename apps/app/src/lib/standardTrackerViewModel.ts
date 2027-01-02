// Stat columns are not team scores: signed fractions are valid saved totals.
export function statValue(value: unknown): number {
  const parsed = typeof value === 'number' || typeof value === 'string' ? Number(value) : 0;
  return Number.isFinite(parsed) ? parsed : 0;
}

export type StandardTrackerStatDefinition = {
  id?: string | null;
  label?: string | null;
  acronym?: string | null;
  scope?: string | null;
  visibility?: string | null;
};

export type StandardTrackerConfigInput = {
  columns?: unknown[];
  statDefinitions?: StandardTrackerStatDefinition[];
};

export type StandardTrackerRosterPlayerInput = {
  id?: string | null;
  playerId?: string | null;
  opponentStatsEntryId?: string;
  name?: string | null;
  displayName?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  number?: string | number | null;
  playerNumber?: string | number | null;
  photoUrl?: string | null;
  photo?: string | null;
  active?: boolean;
  archived?: boolean;
  status?: string | null;
  points?: number | null;
  fouls?: number | null;
  stats?: Record<string, unknown> | null;
};

export type StandardTrackerColumn = {
  key: string;
  label: string;
};

export type StandardTrackerPlayer = {
  id: string;
  playerId: string | null;
  opponentStatsEntryId?: string;
  name: string;
  number: string;
  photoUrl: string;
  stats: Record<string, number>;
};

export type StandardTrackerCell = {
  playerId: string;
  playerName: string;
  playerNumber: string;
  column: StandardTrackerColumn;
  value: number;
};

export type StandardTrackerRow = {
  player: StandardTrackerPlayer;
  cells: StandardTrackerCell[];
};

export type StandardTrackerTallies = Record<string, Record<string, number>>;

export type StandardTrackerViewModel = {
  columns: StandardTrackerColumn[];
  rows: StandardTrackerRow[];
  totals: Array<StandardTrackerColumn & { value: number }>;
};

export type StandardTrackerOpponentStatsEntry = {
  name: string;
  number: string;
  playerId: string | null;
  photoUrl: string;
  [statKey: string]: string | number | null;
};

function normalizeText(value: unknown) {
  return String(value || '').trim();
}

function normalizeLookupKey(value: unknown) {
  return normalizeText(value).toLowerCase().replace(/[^a-z0-9_]+/g, '');
}

export function normalizeStandardTrackerStatKey(value: unknown) {
  return normalizeText(value).toLowerCase();
}

function normalizePlayerName(player: StandardTrackerRosterPlayerInput) {
  const directName = normalizeText(player.name || player.displayName);
  if (directName) return directName;
  const combinedName = [player.firstName, player.lastName].map(normalizeText).filter(Boolean).join(' ');
  return combinedName || 'Player';
}

function normalizePlayerNumber(player: StandardTrackerRosterPlayerInput) {
  return normalizeText(player.number ?? player.playerNumber ?? '');
}

function normalizePlayerPhotoUrl(player: StandardTrackerRosterPlayerInput) {
  return normalizeText(player.photoUrl || player.photo);
}

function normalizeStatTotals(stats: Record<string, unknown> | null | undefined) {
  return Object.entries(stats || {}).reduce<Record<string, number>>((totals, [key, value]) => {
    const normalizedKey = normalizeStandardTrackerStatKey(key);
    if (!normalizedKey) return totals;
    totals[normalizedKey] = statValue(value);
    return totals;
  }, {});
}

function isActiveRosterPlayer(player: StandardTrackerRosterPlayerInput) {
  const status = normalizeText(player.status).toLowerCase();
  return player.active !== false && player.archived !== true && (!status || status === 'active');
}

function getDefinitionLookup(config: StandardTrackerConfigInput) {
  const lookup = new Map<string, StandardTrackerStatDefinition>();
  (Array.isArray(config.statDefinitions) ? config.statDefinitions : []).forEach((definition) => {
    [definition.id, definition.label, definition.acronym].forEach((candidate) => {
      const key = normalizeLookupKey(candidate);
      if (key) lookup.set(key, definition);
    });
  });
  return lookup;
}

export function buildStandardTrackerColumns(config: StandardTrackerConfigInput): StandardTrackerColumn[] {
  const definitionsByLabel = getDefinitionLookup(config || {});
  const seen = new Set<string>();

  return (Array.isArray(config?.columns) ? config.columns : [])
    .map((column) => {
      const label = normalizeText(column);
      if (!label) return null;
      const definition = definitionsByLabel.get(normalizeLookupKey(label));
      const key = normalizeStandardTrackerStatKey(definition?.id || label);
      if (!key || seen.has(key)) return null;
      seen.add(key);
      return { key, label };
    })
    .filter(Boolean) as StandardTrackerColumn[];
}

export function buildStandardTrackerPlayers(roster: StandardTrackerRosterPlayerInput[] = []): StandardTrackerPlayer[] {
  return (Array.isArray(roster) ? roster : [])
    .filter(isActiveRosterPlayer)
    .map((player) => {
      const id = normalizeText(player.id);
      if (!id) return null;
      const stats = normalizeStatTotals(player.stats);
      if (stats.pts === undefined && player.points !== undefined && player.points !== null) {
        stats.pts = statValue(player.points);
      }
      if (stats.fouls === undefined && player.fouls !== undefined && player.fouls !== null) {
        stats.fouls = statValue(player.fouls);
      }
      return {
        id,
        playerId: normalizeText(player.playerId) || null,
        ...(player.opponentStatsEntryId ? { opponentStatsEntryId: player.opponentStatsEntryId } : {}),
        name: normalizePlayerName(player),
        number: normalizePlayerNumber(player),
        photoUrl: normalizePlayerPhotoUrl(player),
        stats
      };
    })
    .filter(Boolean) as StandardTrackerPlayer[];
}

export function buildStandardTrackerTallies(
  players: StandardTrackerPlayer[],
  columns: StandardTrackerColumn[],
  cached: StandardTrackerTallies = {}
) {
  return players.reduce<StandardTrackerTallies>((tallies, player) => {
    tallies[player.id] = {};
    columns.forEach((column) => {
      const directValue = player.stats[column.key];
      const aliasValue = column.key === 'points' ? player.stats.pts : column.key === 'goal' ? player.stats.goals : undefined;
      tallies[player.id][column.key] = statValue(directValue ?? aliasValue ?? cached[player.id]?.[column.key]);
    });
    return tallies;
  }, {});
}

export function applyStandardTrackerTallyDelta(tallies: StandardTrackerTallies, playerId: string, statKey: string, delta: number) {
  const normalizedPlayerId = normalizeText(playerId);
  const normalizedStatKey = normalizeStandardTrackerStatKey(statKey);
  if (!normalizedPlayerId || !normalizedStatKey) return { ...tallies };
  const playerTallies = { ...(tallies[normalizedPlayerId] || {}) };
  playerTallies[normalizedStatKey] = statValue(statValue(playerTallies[normalizedStatKey]) + statValue(delta));
  return {
    ...tallies,
    [normalizedPlayerId]: playerTallies
  };
}

export function buildStandardTrackerOpponentStatsEntry({
  player,
  columns,
  tallies
}: {
  player: StandardTrackerPlayer;
  columns: StandardTrackerColumn[];
  tallies: StandardTrackerTallies;
}): StandardTrackerOpponentStatsEntry {
  const stats = tallies[player.id] || {};
  const entry: StandardTrackerOpponentStatsEntry = {
    name: player.name || '',
    number: player.number || '',
    playerId: player.playerId || null,
    photoUrl: player.photoUrl || ''
  };

  columns.forEach((column) => {
    entry[column.key] = statValue(stats[column.key]);
  });
  entry.fouls = statValue(stats.fouls);

  return entry;
}

export function buildStandardTrackerViewModel({
  config,
  roster,
  tallies
}: {
  config: StandardTrackerConfigInput;
  roster: StandardTrackerRosterPlayerInput[];
  tallies?: StandardTrackerTallies;
}): StandardTrackerViewModel {
  const columns = buildStandardTrackerColumns(config);
  const players = buildStandardTrackerPlayers(roster);
  const resolvedTallies = tallies || buildStandardTrackerTallies(players, columns);
  const rows = players.map((player) => ({
    player,
    cells: columns.map((column) => ({
      playerId: player.id,
      playerName: player.name,
      playerNumber: player.number,
      column,
      value: statValue(resolvedTallies[player.id]?.[column.key])
    }))
  }));
  const totals = columns.map((column) => ({
    ...column,
    value: rows.reduce((sum, row) => sum + statValue(resolvedTallies[row.player.id]?.[column.key]), 0)
  }));
  return { columns, rows, totals };
}
