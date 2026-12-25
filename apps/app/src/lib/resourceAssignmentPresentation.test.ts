import { describe, expect, it } from 'vitest';
import {
  assignmentPath,
  assignmentProgress,
  describeAssignmentItemStatus,
  describeAssignmentStatus,
  videoPreview
} from './resourceAssignmentPresentation';
import type { PacketTask } from './resourcePacketsService';

describe('assignment presentation', () => {
  it('derives completion only from all deliberate opens, never self-reported watching', () => {
    const task = {
      items: [{ resourceId: 'a' }, { resourceId: 'b' }],
      signals: { a: { opened: { value: true } }, b: { watched: { value: true } } }
    } as unknown as PacketTask;
    expect(assignmentProgress(task)).toEqual({ opened: 1, total: 2, complete: false });
    task.signals.b.opened = { value: true, at: 'now', actorUid: 'guardian' };
    expect(assignmentProgress(task).complete).toBe(true);
  });

  it('exposes distinct authorized, handoff, opened, practiced, and legacy open-to-complete states without claiming verified video completion', () => {
    const items = [{ resourceId: 'a' }, { resourceId: 'b' }];

    const authorized = describeAssignmentStatus({ items, signals: {} });
    expect(authorized).toMatchObject({
      state: 'authorized',
      label: 'Authorized',
      authorization: 'authorized',
      handoff: 'pending',
      openedCount: 0,
      practicedCount: 0,
      legacyComplete: false,
      verifiedPlayback: false
    });

    const handedOff = describeAssignmentStatus({ items, handoffState: 'handed_off', signals: {} });
    expect(handedOff).toMatchObject({
      state: 'handed_off',
      label: 'Handed off',
      handoff: 'handed_off',
      legacyComplete: false,
      verifiedPlayback: false
    });

    const opened = describeAssignmentStatus({
      items,
      signals: { a: { opened: { value: true } }, b: { watched: { value: true } } }
    });
    expect(opened).toMatchObject({
      state: 'opened',
      label: 'Link opened',
      openedCount: 1,
      legacyComplete: false,
      verifiedPlayback: false
    });

    const legacyComplete = describeAssignmentStatus({
      items,
      signals: { a: { opened: { value: true } }, b: { opened: { value: true } } }
    });
    expect(legacyComplete).toMatchObject({
      state: 'legacy_open_complete',
      label: 'All links opened',
      openedCount: 2,
      legacyComplete: true,
      verifiedPlayback: false
    });

    const practiced = describeAssignmentStatus({
      items,
      signals: { a: { opened: { value: true }, practiced: { value: true } } }
    });
    expect(practiced).toMatchObject({
      state: 'practiced_self_reported',
      label: 'Self-reported practiced',
      practicedCount: 1,
      verifiedPlayback: false
    });

    const itemStates = [
      describeAssignmentItemStatus(undefined),
      describeAssignmentItemStatus({ handoff: { state: 'handed_off' } }),
      describeAssignmentItemStatus({ opened: { value: true } }),
      describeAssignmentItemStatus({ practiced: { value: true } }),
      describeAssignmentItemStatus({ watched: { value: true } })
    ];
    expect(itemStates.map((s) => s.state)).toEqual(['authorized', 'handed_off', 'opened', 'practiced_self_reported', 'authorized']);

    for (const status of [authorized, handedOff, opened, legacyComplete, practiced, ...itemStates]) {
      expect(status.verifiedPlayback).toBe(false);
      expect(status.label.toLowerCase()).not.toContain('watched');
      expect(status.label.toLowerCase()).not.toContain('verified');
      expect(status.detail.toLowerCase()).not.toContain('watched');
      expect(status.detail.toLowerCase()).not.toContain('verified');
    }
  });

  it.each([
    [{ authorizationState: 'unauthorized' }, 'unauthorized', 'Not authorized'],
    [{ authorizationState: 'revoked' }, 'revoked', 'Access revoked'],
    [{ withdrawn: true, authorizationState: 'authorized' }, 'revoked', 'Access revoked']
  ] as const)('prioritizes access for %o over current or historical activity', (options, state, label) => {
    const items = [{ resourceId: 'a' }];
    const expected = { state, label, authorization: state, verifiedPlayback: false };
    const history = { opened: { value: true }, practiced: { value: true }, handoff: { state: 'handed_off' } } as const;

    for (const signal of [undefined, { handoff: history.handoff }, { opened: history.opened }, history]) {
      const item = describeAssignmentItemStatus(signal, options);
      const task = describeAssignmentStatus({ ...options, items, signals: signal ? { a: signal } : {} });
      for (const status of [item, task]) {
        expect(status).toMatchObject(expected);
        expect(status.detail).not.toMatch(/opened|practic|handoff|watched|verified/i);
      }
    }

    const prior = { legacyComplete: true, handoff: 'handed_off' };
    expect(describeAssignmentItemStatus(history, options)).toMatchObject(prior);
    expect(describeAssignmentStatus({ ...options, items, signals: { a: history } })).toMatchObject({
      ...prior,
      openedCount: 1,
      practicedCount: 1,
      totalCount: 1
    });
  });

  it('does not treat legacy open evidence as proof of a successful handoff', () => {
    const signal = { opened: { value: true } };
    const task = { items: [{ resourceId: 'a' }], signals: { a: signal } };
    expect(describeAssignmentItemStatus(signal)).toMatchObject({ state: 'opened', handoff: 'pending' });
    expect(describeAssignmentStatus(task)).toMatchObject({ state: 'legacy_open_complete', handoff: 'pending' });
    expect(describeAssignmentStatus({ ...task, handoffState: 'failed' }).handoff).toBe('failed');
  });

  it('uses only recognized YouTube IDs for a thumbnail; other HTTPS sites get an honest placeholder', () => {
    expect(videoPreview('https://youtu.be/abcdefghijk')?.thumbnail).toBe('https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg');
    expect(videoPreview('https://youtube.com.evil.test/watch?v=abcdefghijk')?.thumbnail).toBeNull();
    expect(videoPreview('javascript:alert(1)')).toBeNull();
  });

  it('builds assignment links with an explicit child context', () => {
    expect(assignmentPath('team', 'assignment', 'child')).toBe('/players/team/child/resources?assignmentId=assignment');
  });
});
