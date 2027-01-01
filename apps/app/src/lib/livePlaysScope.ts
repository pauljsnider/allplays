let uid: string | null = null;
const listeners = new Set<() => void>();

export function setLivePlaysAppUid(next: string | null) {
  if (uid === next) return;
  uid = next;
  for (const notify of [...listeners]) notify();
}

export const isLivePlaysAppUid = (expected: string) => uid === expected;
export function subscribeLivePlaysAppUid(expected: string, notify: () => void) {
  const check = () => { if (!isLivePlaysAppUid(expected)) notify(); };
  listeners.add(check);
  check();
  return () => { listeners.delete(check); };
}
