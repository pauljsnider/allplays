import { act, cleanup, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { HashRouter, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLivePlaysAppUid } from './livePlaysScope';
import type { openStandardLivePlays } from './adapters/legacyLivePlaysHost';
import { useStandardLivePlays } from './useStandardLivePlays';

const { bind } = vi.hoisted(() => ({ bind: vi.fn<typeof openStandardLivePlays>() }));
vi.mock('./adapters/legacyLivePlaysHost', () => ({ openStandardLivePlays: bind }));

const scope = { uid: 'manager', teamId: 'team', gameId: 'game', configId: 'config' };
const path = '/schedule/team/game/track';
const wrapper = ({ children }: { children: ReactNode }) => <HashRouter>{children}</HashRouter>;
const mount = () => renderHook(() => ({ live: useStandardLivePlays(), navigate: useNavigate() }), { wrapper });
const settle = () => act(async () => { await vi.dynamicImportSettled(); });
const evidence = { expiresAt: Number.MAX_SAFE_INTEGER, complete: true, rows: [] };
const open = (mounted: ReturnType<typeof mount>) => act(() => mounted.result.current.live.open(scope));

describe('Standard Live plays scope', () => {
  const close = vi.fn();
  const reload = vi.fn();
  beforeEach(() => {
    history.replaceState({}, '', '#' + path);
    setLivePlaysAppUid(scope.uid);
    bind.mockReset().mockReturnValue({ close, reload });
    close.mockClear();
    reload.mockClear();
  });
  afterEach(() => {
    cleanup();
    setLivePlaysAppUid(null);
    vi.useRealTimers();
  });

  it('never restores confirmed emptiness from a closed reader on browser Back', async () => {
    const mounted = mount();
    open(mounted);
    await settle();
    const old = bind.mock.calls[0][0];
    const empty = { scope, kind: 'evidence', revision: 1, evidence } as const;
    const emitEmpty = (emit: typeof old.emit, revision: number) =>
      emit({ ...empty, revision } as unknown as Parameters<typeof emit>[0]);
    act(() => emitEmpty(old.emit, 1));
    expect(mounted.result.current.live.state?.kind).toBe('evidence');
    act(() => mounted.result.current.navigate(path + '?from=hub'));
    expect(close).toHaveBeenCalledTimes(1);
    act(() => emitEmpty(old.emit, 2));
    act(() => mounted.result.current.navigate(-1));
    await vi.waitFor(() => expect(location.hash).toBe('#' + path));
    expect(mounted.result.current.live.showing).toBe(false);
    expect(mounted.result.current.live.state).toBeUndefined();
    open(mounted);
    await settle();
    expect(bind).toHaveBeenCalledTimes(2);
    act(() => emitEmpty(old.emit, 3));
    expect(mounted.result.current.live.state).toBeUndefined();
    act(() => emitEmpty(bind.mock.calls[1][0].emit, 1));
    expect(mounted.result.current.live.state?.kind).toBe('evidence');
  });

  it('retries a rejected bind once per setup and ignores a discarded setup', async () => {
    bind.mockImplementationOnce(() => { throw Error('setup rejected'); });
    const mounted = mount();
    open(mounted);
    await settle();
    expect(mounted.result.current.live.state?.kind).toBe('unavailable');
    act(() => {
      const retry = mounted.result.current.live.reload;
      retry();
      retry();
    });
    await settle();
    expect(bind).toHaveBeenCalledTimes(2);
    act(() => bind.mock.calls[1][0].emit({ scope, kind: 'unavailable', revision: 1 }));
    act(() => mounted.result.current.live.reload());
    expect(reload).toHaveBeenCalledTimes(1);
    act(() => {
      mounted.result.current.live.back();
      mounted.result.current.live.open(scope);
      mounted.result.current.live.back();
    });
    await settle();
    expect(bind).toHaveBeenCalledTimes(2);
    expect(close).toHaveBeenCalledTimes(1);
    expect(mounted.result.current.live.showing).toBe(false);
  });

  it('counts host loading against the deadline and ignores a late import', async () => {
    vi.useFakeTimers();
    const mounted = mount();
    act(() => {
      mounted.result.current.live.open(scope);
      vi.advanceTimersByTime(10_000);
    });
    expect(mounted.result.current.live.state?.kind).toBe('unavailable');
    await settle();
    expect(bind).not.toHaveBeenCalled();
    act(() => mounted.result.current.live.reload());
    await settle();
    expect(bind).toHaveBeenCalledTimes(1);
  });
  it('closes a bound but stalled reader at the original deadline and isolates its replacement', async () => {
    vi.useFakeTimers();
    const mounted = mount();
    act(() => {
      mounted.result.current.live.open(scope);
      vi.advanceTimersByTime(6_000);
    });
    await settle();
    const old = bind.mock.calls[0][0];
    act(() => old.emit({ scope, kind: 'loading', revision: 1 }));
    act(() => vi.advanceTimersByTime(4_000));
    expect(close).toHaveBeenCalledTimes(1);
    expect(old.isCurrent(scope)).toBe(false);
    expect(mounted.result.current.live.state?.kind).toBe('unavailable');
    act(() => mounted.result.current.live.reload());
    await settle();
    act(() => old.emit({ scope, kind: 'unavailable', revision: 2 }));
    expect(mounted.result.current.live.state).toBeUndefined();
    expect(bind.mock.calls[1][0].isCurrent(scope)).toBe(true);
    mounted.unmount();
    expect(close).toHaveBeenCalledTimes(2);
  });

});
