import { deferred } from '../test/deferred';
import { describe, expect, it, vi } from 'vitest';
import { awaitScheduleRead, createScheduleReadLifetime, ScheduleReadRetiredError } from './scheduleReadGuard';

describe('Schedule read lifetime', () => {
  it.each(['resolve', 'reject'] as const)('detaches an observed provider that will %s after retry', async outcome => {
    const first = createScheduleReadLifetime();
    const second = createScheduleReadLifetime();
    const held = deferred<string>();
    const remove = vi.spyOn(first.guard.signal, 'removeEventListener');
    const continuation = vi.fn();
    const pending = awaitScheduleRead(first.guard, () => held.promise).then(continuation);
    const notify = vi.fn();
    first.guard.signal.addEventListener('abort', notify);
    first.retire();
    first.retire();
    await expect(pending).rejects.toBe(first.guard.signal.reason);
    await expect(awaitScheduleRead(second.guard, () => 'fresh')).resolves.toBe('fresh');
    held[outcome]('obsolete');
    await Promise.resolve();
    expect(continuation).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledOnce();
    expect(remove).toHaveBeenCalledWith('abort', expect.any(Function));
    expect(first.guard.signal.reason).toBeInstanceOf(ScheduleReadRetiredError);
  });

  it('does not dispatch before launch or on reentry, and only retires descendants', async () => {
    const parent = createScheduleReadLifetime();
    const child = createScheduleReadLifetime(parent.guard);
    const sibling = createScheduleReadLifetime(parent.guard);
    const stale = vi.fn();
    let reentry: Promise<unknown> | undefined;
    child.guard.signal.addEventListener('abort', () => {
      reentry = awaitScheduleRead(child.guard, stale);
    });
    const first = awaitScheduleRead(child.guard, () => {
      child.retire();
      throw new Error('not the retirement reason');
    });
    await expect(first).rejects.toBe(child.guard.signal.reason);
    await expect(reentry).rejects.toBe(child.guard.signal.reason);
    expect(stale).not.toHaveBeenCalled();
    expect(parent.guard.isCurrent()).toBe(true);
    expect(sibling.guard.isCurrent()).toBe(true);
    parent.retire();
    expect(sibling.guard.isCurrent()).toBe(false);
    expect(createScheduleReadLifetime(parent.guard).guard.signal.aborted).toBe(true);
  });
});
