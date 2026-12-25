// Decides when the replay dock may fade. The caller owns the DOM.
export function createDockIdleController({
    timeoutMs = 4000,
    isBlocked,
    onIdleChange,
    setTimer = (callback, delay) => globalThis.setTimeout(callback, delay),
    clearTimer = (timer) => globalThis.clearTimeout(timer)
}) {
    let timer = null;
    let idle = false;

    function stop() {
        if (timer !== null) clearTimer(timer);
        timer = null;
    }

    function setIdle(next) {
        if (idle === next) return;
        idle = next;
        onIdleChange(idle);
    }

    function start() {
        timer = setTimer(() => {
            timer = null;
            if (!isBlocked()) setIdle(true);
        }, timeoutMs);
    }

    return {
        // Viewer input: show the dock and restart the countdown.
        activity() {
            stop();
            setIdle(false);
            if (!isBlocked()) start();
        },
        // Playback or menu state changed. Safe to call every frame.
        evaluate() {
            if (isBlocked()) {
                stop();
                setIdle(false);
            } else if (!idle && timer === null) {
                start();
            }
        },
        dispose() {
            stop();
            setIdle(false);
        }
    };
}
