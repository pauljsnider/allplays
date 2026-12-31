export class ScheduleReadRetiredError extends Error {
  constructor() {
    super('Schedule read retired.');
    this.name = 'ScheduleReadRetiredError';
  }
}

export type ScheduleReadGuard = {
  readonly signal: AbortSignal;
  isCurrent(): boolean;
  assertCurrent(): void;
};

export function createScheduleReadLifetime(parent?: ScheduleReadGuard) {
  const controller = new AbortController();
  const retire = () => {
    parent?.signal.removeEventListener('abort', retire);
    if (!controller.signal.aborted) controller.abort(new ScheduleReadRetiredError());
  };
  const guard: ScheduleReadGuard = {
    signal: controller.signal,
    isCurrent: () => !controller.signal.aborted && (parent?.isCurrent() ?? true),
    assertCurrent: () => {
      if (controller.signal.aborted) throw controller.signal.reason;
      parent?.assertCurrent();
    }
  };
  parent?.signal.addEventListener('abort', retire, { once: true });
  if (parent && !parent.isCurrent()) retire();
  return { guard, retire };
}

export function awaitScheduleRead<T>(guard: ScheduleReadGuard, work: () => T | PromiseLike<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => {
      guard.signal.removeEventListener('abort', abort);
      reject(guard.signal.reason);
    };
    const settle = (complete: () => void) => {
      guard.signal.removeEventListener('abort', abort);
      try {
        guard.assertCurrent();
        complete();
      } catch (error) {
        reject(error);
      }
    };
    guard.signal.addEventListener('abort', abort, { once: true });
    try {
      guard.assertCurrent();
      Promise.resolve(work()).then(
        value => settle(() => resolve(value)),
        error => settle(() => reject(error))
      );
    } catch (error) {
      settle(() => reject(error));
    }
  });
}
