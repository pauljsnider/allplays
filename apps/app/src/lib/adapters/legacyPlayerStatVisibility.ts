import * as shared from '@legacy/player-stat-visibility.js';

type Refused = { ok: false };
type Policy = Refused | { ok: true; readonly signature: string; readonly bind: unknown };
type Columns = readonly { label: string; key: string }[];
type Mode = 'public' | 'split' | 'adapted';
type Stats = Record<string, unknown>;
type Players = Record<string, Stats>;
type Scope = {
  uid: string;
  session: string;
  generation: number;
  teamId: string;
  gameId: string;
  gamePath: string;
  configId: string | null;
  configPath: string | null;
  config: unknown;
  epoch: string;
};
type Readers = {
  current: () => Scope | null;
  readGame: (path: string) => Promise<unknown>;
  readConfig: (path: string) => Promise<unknown>;
  getLiveStatsEpoch: (game: Stats) => string;
};

export const buildPlayerStatPolicy: (raw: unknown) => Policy = shared.buildPlayerStatPolicy;
export const canUsePlayerStatRoute: (policy: Policy, columns: Columns, mode: Mode) => { ok: boolean } = shared.canUsePlayerStatRoute;
export const canDisplayPlayerStatRoute: (option: unknown, columns: Columns, mode: Mode) => { ok: boolean } =
  shared.canDisplayPlayerStatRoute;
export const preparePlayerStats: (policy: Policy, columns: Columns, players: Players) => Refused | { ok: true; players: Players } =
  shared.preparePlayerStats;
export const projectStaffStats: (
  policy: Policy,
  columns: Columns,
  pair: { publicStats: Stats; privateStats: Stats }
) => { ok: false; stats?: Stats } | { ok: true; stats: Stats } = shared.projectStaffStats;
export const checkPlayerStatFreshness: (expected: Scope, readers: Readers) => Promise<'ready' | 'unassigned' | 'not-ready' | 'retired'> =
  shared.checkPlayerStatFreshness;
