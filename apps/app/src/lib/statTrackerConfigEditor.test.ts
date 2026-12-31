import { describe, expect, it } from 'vitest';

import { getStatConfigPresetById, getStatConfigPresetOptions } from '../../../../js/stat-config-presets.js';

type PresetOption = { id: string };
import {
  buildStatTrackerConfigPayload,
  createEmptyStatTrackerConfigDraft,
  createStatTrackerConfigDraft,
  createStatTrackerConfigDraftFromPreset,
  patchStatColumn,
  validateStatTrackerConfigDraft
} from './statTrackerConfigEditor';

describe('statTrackerConfigEditor', () => {
  it('builds a legacy-compatible payload from each named preset', () => {
    const presetIds = (getStatConfigPresetOptions() as PresetOption[]).map((preset) => preset.id).filter((presetId) => presetId !== 'blank');

    presetIds.forEach((presetId: string) => {
      const draft = createStatTrackerConfigDraftFromPreset(presetId);
      const payload = buildStatTrackerConfigPayload(draft);
      const expected = getStatConfigPresetById(presetId);

      expect(payload).toEqual(expect.objectContaining({
        name: expected?.name,
        baseType: expected?.baseType,
        columns: expected?.columns,
        statDefinitions: expected?.statDefinitions
      }));
    });
  });

  it('keeps stat ids stable when a label is renamed on an existing config', () => {
    const draft = createStatTrackerConfigDraft(getStatConfigPresetById('basketball'));
    draft.columns[0] = {
      ...draft.columns[0],
      label: 'Points'
    };

    const payload = buildStatTrackerConfigPayload(draft);

    expect(payload.columns[0]).toBe('Points');
    expect(payload.statDefinitions).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'pts', label: 'Points', acronym: 'Points' })
    ]));
  });

  it('matches the validation matrix for empty names, zero columns, duplicates, and reorder persistence', () => {
    const emptyDraft = createEmptyStatTrackerConfigDraft();
    expect(validateStatTrackerConfigDraft(emptyDraft)).toEqual({
      valid: false,
      errors: ['Please add a config name.', 'Please add at least one column.']
    });

    const duplicateDraft = createStatTrackerConfigDraft(getStatConfigPresetById('basketball'));
    duplicateDraft.name = 'Basketball Standard';
    duplicateDraft.columns = [
      duplicateDraft.columns[0],
      { ...duplicateDraft.columns[1], key: 'PTS', label: 'Points again' }
    ];
    expect(validateStatTrackerConfigDraft(duplicateDraft)).toEqual({
      valid: false,
      errors: ['Column keys must be unique.']
    });

    const reorderedDraft = createStatTrackerConfigDraft(getStatConfigPresetById('soccer'));
    reorderedDraft.columns = [reorderedDraft.columns[2], reorderedDraft.columns[0], reorderedDraft.columns[1], reorderedDraft.columns[3], reorderedDraft.columns[4]];
    const payload = buildStatTrackerConfigPayload(reorderedDraft);
    expect(payload.columns.slice(0, 3)).toEqual(['SHOTS_ON_TARGET', 'GOALS', 'SHOTS']);
  });
});

describe('repeat saves', () => {
  const rate = { id: 'Rate_2', label: 'New Rate', acronym: 'NR', visibility: 'private', formula: 'PTS/3', precision: 0 };
  const load = { id: 'load_1', label: 'Training Load', acronym: 'TL', visibility: 'private' };
  const source = { name: 'Training', columns: ['Rate_2', 'Load_1', 'PTS'], statDefinitions: [rate, load, { id: 'total', scope: 'team' }] };

  it('keeps each caption and original definition after a move, save and reopen', () => {
    const draft = createStatTrackerConfigDraft(source);
    draft.columns.reverse();
    const payload = buildStatTrackerConfigPayload(draft);
    expect(payload.columns).toEqual(['PTS', 'Load_1', 'Rate_2']);
    expect(payload.statDefinitions).toHaveLength(4);
    expect(payload.statDefinitions).toContainEqual(expect.objectContaining({ ...rate, id: 'rate_2' }));
    expect(payload.statDefinitions).toContainEqual(expect.objectContaining(load));
    expect(buildStatTrackerConfigPayload(createStatTrackerConfigDraft(payload))).toEqual(payload);
    expect(JSON.stringify(payload)).not.toContain('uiId');
  });

  it('retains the formula for caption edits, free keys and removal', () => {
    const draft = createStatTrackerConfigDraft(source);
    draft.columns[0].label = 'Edited';
    expect(buildStatTrackerConfigPayload(draft).columns[0]).toBe('Edited');
    for (const key of ['Rate_2', 'Other', '']) {
      if (key) draft.columns[0].key = key;
      else draft.columns.shift();
      expect(validateStatTrackerConfigDraft(draft).valid).toBe(true);
      const rows = buildStatTrackerConfigPayload(draft).statDefinitions;
      expect(rows.filter((row) => row.id === 'rate_2')).toEqual([expect.objectContaining({ formula: 'PTS/3', label: 'New Rate' })]);
      if (key === 'Other') expect(rows).toContainEqual(expect.objectContaining({ id: 'other', type: 'base', formula: null }));
    }
  });

  it('checks original and retained identities before building a write', () => {
    for (const statDefinitions of [[rate, { id: 'rate_2' }], [{ id: 'rate_2' }, rate], [null], null]) {
      expect(validateStatTrackerConfigDraft(createStatTrackerConfigDraft({ ...source, statDefinitions } as any)).valid).toBe(false);
    }
    for (const change of [{ key: 'total' }, { label: 'Total' }, { label: 'Rate_2' }, { uiId: 'same' }]) {
      const draft = createStatTrackerConfigDraft(source);
      draft.columns[1].uiId = 'same';
      Object.assign(draft.columns[2], change);
      expect(validateStatTrackerConfigDraft(draft).valid).toBe(false);
    }
    const draft = createStatTrackerConfigDraft(source);
    draft.columns.shift();
    draft.columns[0].key = 'Rate_2';
    expect(validateStatTrackerConfigDraft(draft).valid).toBe(false);
    for (const mutation of ['drop', 'duplicate', 'edit', 'binding']) {
      const next = createStatTrackerConfigDraft(source);
      if (mutation === 'drop') next.preservedStatDefinitions.shift();
      if (mutation === 'duplicate') next.preservedStatDefinitions.push(next.preservedStatDefinitions[0]);
      if (mutation === 'edit') next.preservedStatDefinitions[0].precision = 4;
      if (mutation === 'binding') next.columns[0].definition.formula = 'PTS/2';
      expect(validateStatTrackerConfigDraft(next).valid).toBe(false);
    }
  });
});

it('retires a private binding on edit and a formula on key change, even after a change back', () => {
  const source = {
    name: 'Settings',
    columns: ['Rate', 'Load'],
    statDefinitions: [
      { id: 'rate', formula: 'PTS/2', visibility: 'private', label: 'Rate' },
      { id: 'load', label: 'Training', acronym: 'TL', visibility: 'private' }
    ]
  };
  let draft = createStatTrackerConfigDraft(source);
  const [rate, load] = draft.columns;
  draft = patchStatColumn(draft, load.uiId, { label: 'Other' });
  draft = patchStatColumn(draft, load.uiId, { label: 'Training' });
  expect(buildStatTrackerConfigPayload(draft).statDefinitions[0].acronym).toBe('Training');
  draft = patchStatColumn(draft, rate.uiId, { key: 'Free' });
  expect(validateStatTrackerConfigDraft(draft).valid).toBe(true);
  expect(buildStatTrackerConfigPayload(draft).columns[0]).toBe('Free');
  draft = patchStatColumn(draft, rate.uiId, { key: 'Rate' });
  expect(validateStatTrackerConfigDraft(draft).valid).toBe(false);
});
