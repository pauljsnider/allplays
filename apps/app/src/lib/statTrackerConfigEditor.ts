import {
  PLAYER_STAT_CONFIG_ERROR,
  validatePlayerStatConfig,
  getStatConfigPresetById,
  getStatConfigPresetOptions,
  normalizeStatTrackerConfig
} from './adapters/legacyStatConfig';

type LegacyStatTrackerConfig = {
  id?: string;
  name?: string;
  baseType?: string;
  columns?: string[];
  statDefinitions?: Array<Record<string, unknown>>;
};

type StatConfigPresetOption = {
  id: string;
  label: string;
  description: string;
  baseType: string;
};

export type StatTrackerConfigColumnDraft = {
  uiId: string;
  identity: symbol;
  captionFromKey?: boolean;
  key: string;
  label: string;
  definition: Record<string, unknown>;
};

export type StatTrackerConfigDraft = {
  id?: string;
  name: string;
  baseType: string;
  columns: StatTrackerConfigColumnDraft[];
  invalidSource: boolean;
  bindings: Map<string, StatTrackerConfigColumnDraft>;
  retained: Array<Record<string, unknown>>;
  preservedStatDefinitions: Array<Record<string, unknown>>;
};

export type StatTrackerConfigPayload = {
  name: string;
  baseType: string;
  columns: string[];
  statDefinitions: Array<Record<string, unknown>>;
};

export type StatTrackerConfigDraftValidation = {
  valid: boolean;
  errors: string[];
};

let nextDraftColumnId = 0;

function createColumnUiId() {
  nextDraftColumnId += 1;
  return `stat-col-${nextDraftColumnId}`;
}

function normalizeColumnKey(value: string) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '');
}

function normalizeColumnLabel(value: string, fallback = 'Stat') {
  const trimmed = String(value || '').trim();
  return trimmed || fallback;
}

function buildColumnDefinitionTemplate(definition: Record<string, unknown> = {}, fallbackKey = '', fallbackLabel = '') {
  const label = normalizeColumnLabel(
    String(definition.label || definition.acronym || fallbackLabel || fallbackKey || 'Stat'),
    fallbackLabel || fallbackKey || 'Stat'
  );
  const key = normalizeColumnKey(String(definition.id || fallbackKey || label));
  return {
    ...definition,
    id: key,
    label,
    acronym: label,
    formula: null,
    type: 'base'
  };
}

export function createStatTrackerConfigDraft(config: LegacyStatTrackerConfig | null = null): StatTrackerConfigDraft {
  const invalidSource = !validatePlayerStatConfig(config ?? {});
  const normalized = normalizeStatTrackerConfig(
    invalidSource ? { ...config, statDefinitions: [] } : (config ?? {})
  ) as LegacyStatTrackerConfig;
  const normalizedColumns = Array.isArray(normalized.columns) ? normalized.columns : [];
  const normalizedDefinitions = Array.isArray(normalized.statDefinitions) ? normalized.statDefinitions : [];
  const columnIds = new Set(normalizedColumns.map((column: string) => normalizeColumnKey(column)));
  const definitionsById = new Map(
    normalizedDefinitions.map((definition: Record<string, unknown>) => [String(definition.id || ''), definition])
  );

  const columns = normalizedColumns.map((column: string) => {
    const key = normalizeColumnKey(column);
    const definition = { ...(definitionsById.get(key) || buildColumnDefinitionTemplate({}, key, String(column))) };
    return {
      uiId: createColumnUiId(),
      identity: Symbol(),
      key: String(column || '').trim(),
      label: String(definition.label || column || '').trim(),
      definition
    };
  });

  const preservedStatDefinitions = normalizedDefinitions
    .filter((definition: Record<string, unknown>) => {
      const definitionId = normalizeColumnKey(String(definition.id || ''));
      if (!definitionId) return false;
      if (String(definition.formula || '').trim()) return true;
      return !columnIds.has(definitionId);
    })
    .map((definition: Record<string, unknown>) => ({ ...definition }));

  return {
    id: config?.id ? String(config.id) : undefined,
    name: String(normalized.name || ''),
    baseType: String(normalized.baseType || 'Custom'),
    columns,
    invalidSource,
    bindings: new Map(columns.map((row) => [row.uiId, { ...row, definition: { ...row.definition } }])),
    retained: preservedStatDefinitions.map((row) => ({ ...row })),
    preservedStatDefinitions
  };
}

export function createEmptyStatTrackerConfigDraft() {
  return createStatTrackerConfigDraft({
    name: '',
    baseType: 'Custom',
    columns: [],
    statDefinitions: []
  });
}

export function createStatTrackerConfigDraftFromPreset(presetId: string) {
  const preset = getStatConfigPresetById(presetId) as LegacyStatTrackerConfig | null;
  return createStatTrackerConfigDraft(preset || null);
}

export function getStatTrackerConfigPresetCatalog(): StatConfigPresetOption[] {
  return getStatConfigPresetOptions() as StatConfigPresetOption[];
}

export function createBlankStatTrackerConfigColumnDraft() {
  return {
    uiId: createColumnUiId(),
    identity: Symbol(),
    key: '',
    label: '',
    definition: buildColumnDefinitionTemplate()
  };
}

function columnId(row: StatTrackerConfigColumnDraft) {
  return normalizeColumnKey(row.key.trim() || row.label);
}

export function patchStatColumn(draft: StatTrackerConfigDraft, uiId: string, patch: { key?: string; label?: string }) {
  const bindings = new Map(draft.bindings);
  const columns = draft.columns.map((row) => {
    if (row.uiId !== uiId) return row;
    const next = { ...row, ...patch };
    if (patch.label !== undefined) next.captionFromKey = false;
    const original = bindings.get(uiId);
    if (original && (columnId(next) !== columnId(original) || (!original.definition.formula && next.label.trim() !== original.label))) {
      bindings.delete(uiId);
      if (original.definition.formula) {
        next.definition = buildColumnDefinitionTemplate();
        next.captionFromKey = next.label === original.label;
      }
    }
    return next;
  });
  return { ...draft, bindings, columns };
}

export function removeStatColumn(draft: StatTrackerConfigDraft, uiId: string) {
  const bindings = new Map(draft.bindings);
  bindings.delete(uiId);
  return { ...draft, bindings, columns: draft.columns.filter((row) => row.uiId !== uiId) };
}

function prepareColumns(draft: StatTrackerConfigDraft) {
  return draft.columns.flatMap((row) => {
    const id = columnId(row);
    if (!id) return [];
    const label = normalizeColumnLabel(row.label, row.key.trim());
    const source = draft.bindings.get(row.uiId);
    const bound = source && columnId(source) === id;
    const unchanged =
      bound &&
      source.label === label &&
      source.definition.scope === row.definition.scope &&
      source.definition.visibility === row.definition.visibility;
    // Formula definitions are emitted once, from the retained list, never from a column.
    const formula = bound && Boolean(source.definition.formula);
    const useKey = row.captionFromKey || (source?.definition.formula && !bound && source.label === label);
    const caption = useKey || unchanged ? row.key.trim() || label : label;
    const base = row.definition.formula ? {} : row.definition;
    const definition = unchanged ? source.definition : { ...base, id, label, acronym: label, formula: null, type: 'base' };
    return [{ id, caption, formula, definition }];
  });
}

export function buildStatTrackerConfigPayload(draft: StatTrackerConfigDraft): StatTrackerConfigPayload {
  const columns = prepareColumns(draft);
  return {
    name: String(draft.name || '').trim(),
    baseType: String(draft.baseType || 'Custom').trim() || 'Custom',
    columns: columns.map((row) => row.caption),
    statDefinitions: [
      ...columns.filter((row) => !row.formula).map((row) => ({ ...row.definition })),
      ...draft.preservedStatDefinitions.map((row) => ({ ...row }))
    ]
  };
}

function sameDefinition(a: Record<string, unknown>, b: Record<string, unknown>) {
  return !!b && Object.keys(a).length === Object.keys(b).length && Object.keys(a).every((key) => a[key] === b[key]);
}

function compatible(draft: StatTrackerConfigDraft) {
  if (draft.invalidSource || new Set(draft.columns.map((row) => row.uiId)).size !== draft.columns.length) return false;
  if (
    draft.retained.length !== draft.preservedStatDefinitions.length ||
    draft.retained.some((row, index) => !sameDefinition(row, draft.preservedStatDefinitions[index]))
  )
    return false;
  for (const row of draft.columns) {
    const source = draft.bindings.get(row.uiId);
    if (source && source.identity !== row.identity) return false;
    if (source?.definition.formula && !sameDefinition(source.definition, row.definition)) return false;
  }
  // Captions also seed implicit definitions in the legacy normalizer.
  const reserved = new Set(draft.retained.map((row) => row.id));
  for (const { id, caption, formula } of prepareColumns(draft)) {
    const captionId = normalizeColumnKey(caption);
    if ((reserved.has(id) && !formula) || (reserved.has(captionId) && !(formula && captionId === id))) return false;
  }
  return validatePlayerStatConfig(buildStatTrackerConfigPayload(draft));
}

export function validateStatTrackerConfigDraft(draft: StatTrackerConfigDraft): StatTrackerConfigDraftValidation {
  const errors: string[] = [];
  if (!String(draft.name || '').trim()) {
    errors.push('Please add a config name.');
  }

  const normalizedKeys = draft.columns.map(columnId).filter(Boolean);

  if (!normalizedKeys.length) {
    errors.push('Please add at least one column.');
  }

  const seen = new Set<string>();
  const duplicates = new Set<string>();
  normalizedKeys.forEach((key) => {
    if (seen.has(key)) {
      duplicates.add(key);
      return;
    }
    seen.add(key);
  });

  if (duplicates.size > 0) {
    errors.push('Column keys must be unique.');
  }

  if (!errors.length && !compatible(draft)) errors.push(PLAYER_STAT_CONFIG_ERROR);

  return {
    valid: errors.length === 0,
    errors
  };
}
