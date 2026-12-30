import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { loadScheduleStatTrackerConfigsForApp, type ScheduleStatTrackerConfigOption } from '../../lib/scheduleService';
import type { TrackerInventory } from '../../lib/scheduleTrackerInventory';
import type { AuthState } from '../../lib/types';

const NO_CONFIG = 'No tracker config';
const CHOOSE_CONFIG = 'Choose a tracker config';
const EMPTY_OPTIONS: ScheduleStatTrackerConfigOption[] = [];

function labelOptions(options: ScheduleStatTrackerConfigOption[]) {
  const counts = new Map<string, number>();
  for (const { name } of options) counts.set(name, (counts.get(name) ?? 0) + 1);
  const used = new Set([NO_CONFIG, CHOOSE_CONFIG]);
  const needsSuffix = (name: string) => counts.get(name) !== 1 || name === NO_CONFIG || name === CHOOSE_CONFIG;
  for (const { name } of options) if (!needsSuffix(name)) used.add(name);
  return options.map(({ id, name }) => {
    if (!needsSuffix(name)) return { id, name };
    const base = `${name} (${id})`;
    let label = base;
    for (let suffix = 2; used.has(label); suffix++) label = `${base} (${suffix})`;
    used.add(label);
    return { id, name: label };
  });
}

type Read = { state: 'loading' | 'failed' } | { state: 'ready'; inventory: TrackerInventory };

export function useScheduleTrackerLookup(teamId: string | undefined, user: AuthState['user'], open: boolean) {
  const uid = user?.uid;
  const scope = useMemo(() => ({ uid, teamId }), [uid, teamId]);
  const owner = useRef<typeof scope | null>(null);
  const request = useRef<{ recovering: boolean } | null>(null);
  const [snapshot, setSnapshot] = useState<{ scope: typeof scope; ticket: { recovering: boolean }; read: Read }>();
  const [selection, setSelection] = useState<{ scope: typeof scope; id: string | null | false }>();
  const read = snapshot?.scope === scope ? snapshot.read : undefined;
  // undefined is untouched; null means a selected ID disappeared; false is an unanswered cap or partial read.
  const intent = selection?.scope === scope ? selection.id : undefined;

  useLayoutEffect(() => {
    owner.current = scope;
    return () => {
      owner.current = null;
      request.current = null;
    };
  }, [scope]);

  function start() {
    if (!open || !teamId || !uid || !user || owner.current !== scope) return;
    const ticket = { recovering: read?.state === 'failed' };
    request.current = ticket;
    const isCurrent = () => owner.current === scope && request.current === ticket;
    setSnapshot({ scope, ticket, read: { state: 'loading' } });
    // Skip dispatch if the layout was retired (including StrictMode's mount probe).
    void Promise.resolve().then(async () => {
      if (!isCurrent()) return;
      try {
        const inventory = await loadScheduleStatTrackerConfigsForApp(teamId, user, { purpose: 'single-create', isCurrent, includeNameWindow: true });
        if (!isCurrent()) return;
        if (!Array.isArray(inventory.options) || typeof inventory.capped !== 'boolean') throw new Error('Unverified tracker inventory');
        setSelection((previous) => {
          const id = previous?.scope === scope ? previous.id : undefined;
          if (typeof id === 'string' && id && !inventory.options.some(option => option.id === id)) return { scope, id: null };
          if (id === undefined && (inventory.capped || inventory.nameWindowOnly)) return { scope, id: false };
          return previous;
        });
        setSnapshot({ scope, ticket, read: { state: 'ready', inventory } });
      } catch {
        if (isCurrent()) setSnapshot({ scope, ticket, read: { state: 'failed' } });
      }
    });
  }

  useLayoutEffect(() => {
    if (!request.current) start();
  });

  const options = read?.state === 'ready' ? read.inventory.options : EMPTY_OPTIONS;
  const labels = useMemo(() => labelOptions(options), [options]);
  const loading = !read || read.state === 'loading';
  const failed = read?.state === 'failed';
  const capped = read?.state === 'ready' && read.inventory.capped;
  const partial = read?.state === 'ready' && read.inventory.nameWindowOnly;
  const needsChoice = read?.state === 'ready' && (intent === null || intent === false);
  const ready = open && ((read?.state === 'ready' && !needsChoice) || (failed && intent === ''));
  const placeholder = '/choose-tracker-config';
  return {
    scope,
    labels,
    isCurrent: () => owner.current === scope,
    optedOut: failed && intent === '',
    recovering: failed || (loading && snapshot?.scope === scope && snapshot.ticket.recovering),
    loading,
    failed,
    ready,
    needsChoice,
    placeholder,
    value: loading || (failed && intent !== '') || needsChoice ? placeholder : intent || '',
    noConfigLabel: NO_CONFIG,
    placeholderLabel: CHOOSE_CONFIG,
    status: loading ? 'Verifying tracker configs…'
      : failed ? (intent === '' ? 'No tracker config selected.' : 'Retry or choose no tracker config.')
      : [
        partial ? 'Only the verified name-window configs are shown.' : capped ? 'Only a limited set of tracker configs is shown.' : '',
        intent === null ? 'Selected tracker config is no longer listed.' : '',
        needsChoice ? 'Choose a listed config or None.'
          : options.length ? `Selected: ${labels.find(({ id }) => id === intent)?.name ?? NO_CONFIG}.`
          : 'No tracker configs found.'
      ].filter(Boolean).join(' '),
    canSubmit: () => ready && owner.current === scope && request.current === snapshot?.ticket,
    choose(id: string) {
      if (owner.current !== scope || request.current !== snapshot?.ticket || id === intent) return;
      if ((failed && id === '') || (read?.state === 'ready' && (id === '' || options.some((option) => option.id === id)))) {
        setSelection({ scope, id });
      }
    },
    retry() {
      if (!loading && request.current === snapshot?.ticket) start();
    },
    reset() {
      if (owner.current !== scope) return false;
      request.current = null;
      setSelection(undefined);
      setSnapshot(undefined);
      return true;
    }
  };
}
