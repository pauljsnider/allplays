function createTimeoutError(label) {
    return new Error(`${label} timed out.`);
}

export function isRetryableReadTransportError(error) {
    const code = String(error?.code || '').toLowerCase();
    if (code === 'unavailable' || code.endsWith('/unavailable')) return true;
    const text = `${error?.name || ''} ${error?.message || ''}`.toLowerCase();
    return text.includes('timed out')
        || text.includes('timeout')
        || text.includes('failed to fetch')
        || text.includes('network request failed')
        || text.includes('networkerror')
        || text.includes('aborterror')
        || text.includes('offline');
}

/**
 * Start an authoritative fallback when a primary read is slow, then return the
 * first source that succeeds. A rejection from one source is never converted
 * into an empty result: the read rejects unless the other source completes.
 */
export function raceFirstSuccessfulRead({
    primary,
    fallback,
    label = 'Data read',
    fallbackDelayMs = 750,
    primaryTimeoutMs = 5000,
    fallbackTimeoutMs = primaryTimeoutMs,
    retireBranch, signal,
    shouldFallbackAfterPrimaryError = () => true
}) {
    if (typeof primary !== 'function' || typeof fallback !== 'function') {
        return Promise.reject(new TypeError('Both primary and fallback read functions are required.'));
    }

    if (retireBranch || signal) {
        return raceWithBranchLifetimes({
            primary, fallback, label, fallbackDelayMs, primaryTimeoutMs, fallbackTimeoutMs,
            shouldFallbackAfterPrimaryError, retireBranch, signal
        });
    }

    let fallbackDelayTimerId;
    let fallbackOperationTimerId;
    let primaryTimerId;
    let fallbackStarted = false;
    let startFallback;
    let primaryError;
    let fallbackError;

    let primaryOperation;
    try {
        primaryOperation = Promise.resolve(primary());
    } catch (error) {
        primaryOperation = Promise.reject(error);
    }
    const primaryAttempt = new Promise((resolve, reject) => {
        primaryTimerId = globalThis.setTimeout(() => {
            reject(createTimeoutError(label));
        }, Math.max(0, Number(primaryTimeoutMs) || 0));

        primaryOperation.then(resolve, reject).finally(() => {
            if (primaryTimerId !== undefined) {
                globalThis.clearTimeout(primaryTimerId);
                primaryTimerId = undefined;
            }
        });
    });

    const fallbackAttempt = new Promise((resolve, reject) => {
        startFallback = () => {
            if (fallbackStarted) return;
            fallbackStarted = true;
            if (fallbackDelayTimerId !== undefined) {
                globalThis.clearTimeout(fallbackDelayTimerId);
                fallbackDelayTimerId = undefined;
            }
            fallbackOperationTimerId = globalThis.setTimeout(() => {
                reject(createTimeoutError(`${label} fallback`));
            }, Math.max(0, Number(fallbackTimeoutMs) || 0));
            Promise.resolve().then(fallback).then(resolve, reject).finally(() => {
                if (fallbackOperationTimerId !== undefined) {
                    globalThis.clearTimeout(fallbackOperationTimerId);
                    fallbackOperationTimerId = undefined;
                }
            });
        };
        fallbackDelayTimerId = globalThis.setTimeout(
            startFallback,
            Math.max(0, Number(fallbackDelayMs) || 0)
        );
    });

    return new Promise((resolve, reject) => {
        let failures = 0;
        const fail = () => {
            failures += 1;
            if (failures === 2) {
                reject(fallbackError || primaryError || new Error(`${label} failed.`));
            }
        };

        primaryAttempt.then((value) => {
            if (fallbackDelayTimerId !== undefined) {
                globalThis.clearTimeout(fallbackDelayTimerId);
                fallbackDelayTimerId = undefined;
            }
            resolve({ value, source: 'primary', primaryError: undefined });
        }).catch((error) => {
            primaryError = error;
            if (!shouldFallbackAfterPrimaryError(error)) {
                if (fallbackDelayTimerId !== undefined) {
                    globalThis.clearTimeout(fallbackDelayTimerId);
                    fallbackDelayTimerId = undefined;
                }
                reject(error);
                return;
            }
            startFallback();
            fail();
        });

        fallbackAttempt.then((value) => {
            if (primaryTimerId !== undefined) {
                globalThis.clearTimeout(primaryTimerId);
                primaryTimerId = undefined;
            }
            resolve({ value, source: 'fallback', primaryError });
        }).catch((error) => {
            fallbackError = error;
            fail();
        });
    });
}

function raceWithBranchLifetimes({
    primary, fallback, label, fallbackDelayMs, primaryTimeoutMs, fallbackTimeoutMs,
    shouldFallbackAfterPrimaryError, retireBranch, signal
}) {
    return new Promise((resolve, reject) => {
        const branches = {
            primary: { work: primary, timeout: primaryTimeoutMs },
            fallback: { work: fallback, timeout: fallbackTimeoutMs }
        };
        let terminal = false;
        let delay;
        let primaryError;
        const schedule = (work, ms) => setTimeout(work, Math.max(0, Number(ms) || 0));
        function close(source) {
            const branch = branches[source];
            if (branch.closed) return;
            branch.closed = true;
            clearTimeout(branch.timer);
            retireBranch?.(source);
        }
        function finish(succeeded, result) {
            if (terminal) return;
            terminal = true;
            clearTimeout(delay);
            signal?.removeEventListener('abort', abort);
            for (const source of ['primary', 'fallback']) {
                try { close(source); } catch (error) {
                    if (succeeded) { succeeded = false; result = error; }
                }
            }
            if (signal?.aborted) reject(signal.reason);
            else if (succeeded) resolve(result);
            else reject(result);
        }
        function abort() { finish(false, signal.reason); }
        function startFallback() {
            if (terminal || branches.fallback.started || signal?.aborted) return;
            branches.fallback.started = true;
            clearTimeout(delay);
            branches.fallback.timer = schedule(
                () => settle('fallback', false, createTimeoutError(`${label} fallback`)), fallbackTimeoutMs);
            Promise.resolve().then(() => dispatch('fallback'));
        }
        function settle(source, succeeded, result) {
            const branch = branches[source];
            if (terminal || branch.closed || signal?.aborted) return;
            try {
                close(source);
                if (terminal || signal?.aborted) return;
                if (succeeded) return finish(true, { value: result, source, primaryError });
                branch.error = result;
                if (source === 'primary') {
                    primaryError = result;
                    const eligible = shouldFallbackAfterPrimaryError(result);
                    if (terminal || signal?.aborted) return;
                    if (!eligible) return finish(false, result);
                    startFallback();
                }
                if (branches.primary.closed && branches.fallback.closed) {
                    finish(false, branches.fallback.error || primaryError || new Error(`${label} failed.`));
                }
            } catch (error) {
                finish(false, error);
            }
        }
        function dispatch(source) {
            if (terminal || signal?.aborted || branches[source].closed) return;
            try {
                const work = branches[source].work;
                Promise.resolve(work()).then(
                    value => settle(source, true, value),
                    error => settle(source, false, error)
                );
            } catch (error) {
                settle(source, false, error);
            }
        }
        signal?.addEventListener('abort', abort, { once: true });
        if (signal?.aborted) return abort();
        dispatch('primary');
        if (!terminal && !branches.primary.closed) {
            branches.primary.timer = schedule(() => settle('primary', false, createTimeoutError(label)), primaryTimeoutMs);
            delay = schedule(startFallback, fallbackDelayMs);
        }
    });
}
