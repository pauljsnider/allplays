type CatalogRow = [id: string, data: Record<string, unknown>];
export function catalogEntries(
  rows: CatalogRow[],
  constraints: { field: string; direction: string }[]
): CatalogRow[];
export const reportCatalogCases: {
  name: string;
  rows: CatalogRow[];
  game: Record<string, string>;
  fields: [key: string, label: string][];
  teamLabel: string;
}[];
export const exactReportCatalogCases: {
  name: string;
  rows: CatalogRow[];
  game: Record<string, string>;
  playerFields: [key: string, label: string][];
  opponentFields: [key: string, label: string][];
  teamCells: [label: string, value: string][];
  refused: boolean;
}[];
