export async function installGameDayControls(page, storeKey) {
    await page.addInitScript((key) => {
        const holds = new Map();
        const listeners = new Map();
        const timers = new Map();
        const timerDelays = new Set();
        let nextTimer = -1;
        const calls = [];
        const hold = (kind, name) => {
            if (holds.has(name)) throw new Error('Duplicate hold: ' + name);
            holds.set(name, { kind });
        };
        const call = (kind, args, value) => {
            const held = [...holds].find(([, entry]) => entry.kind === kind && !entry.resolve);
            calls.push({ kind, args, hold: held?.[0] });
            if (!held) return value;
            return new Promise((resolve, reject) => Object.assign(held[1], { resolve, reject, value }));
        };
        const release = (name, error, ...result) => {
            const entry = holds.get(name);
            if (!entry?.resolve) throw new Error('No pending call: ' + name);
            holds.delete(name);
            if (error) entry.reject(new Error(error));
            else entry.resolve(result.length ? result[0] : entry.value);
        };
        const retain = (kind, callback, ...initial) => {
            const entries = listeners.get(kind) || [];
            const entry = { callback, disposals: 0 };
            entries.push(entry);
            listeners.set(kind, entries);
            if (initial.length && setup.defer !== kind) callback(...initial);
            return () => { entry.disposals++; };
        };
        const emit = (kind, index, value) => listeners.get(kind)[index].callback(value);
        for (const [setter, clearer, repeat] of [
            ['setTimeout', 'clearTimeout', false], ['setInterval', 'clearInterval', true]
        ]) {
            const set = window[setter].bind(window);
            const clear = window[clearer].bind(window);
            window[setter] = (callback, delay, ...args) => {
                if (!timerDelays.has(delay)) return set(callback, delay, ...args);
                const id = nextTimer--;
                timers.set(id, { callback: () => callback(...args), delay, repeat, cleared: false });
                return id;
            };
            window[clearer] = (id) => {
                if (timers.has(id)) timers.get(id).cleared = true;
                else clear(id);
            };
        }
        const setup = JSON.parse(sessionStorage.getItem(key + ':controls') || '{}');
        sessionStorage.removeItem(key + ':controls');
        for (const [kind, name] of setup.holds || []) hold(kind, name);
        for (const delay of setup.timerDelays || []) timerDelays.add(delay);
        const user = JSON.parse(localStorage.getItem(key) || '{}').user || null;
        window.gameDayTest = {
            calls, holds, hold, call, release, retain, emit, listeners, timers, timerDelays,
            fire(id, force = false) {
                const timer = timers.get(id);
                if (!timer.cleared || force) {
                    if (!timer.repeat) timer.cleared = true;
                    timer.callback();
                }
            },
            auth: { currentUser: user },
            profile: user,
            observeRaw(callback) { return retain('raw', callback, this.auth.currentUser); },
            observeProfile(callback) { return retain('profile', callback, this.profile); }
        };
    }, storeKey);
    const authModule = 'export const checkAuth = (callback) => window.gameDayTest.observeProfile(callback);';
    await page.route(/\/js\/auth\.js(?:\?v=\d+)?$/, route => route.fulfill({
        contentType: 'application/javascript', body: authModule
    }));
}

export async function holdGameDayNavigation(page, pattern) {
    let signalArrival;
    let release;
    const arrived = new Promise(resolve => { signalArrival = resolve; });
    const gate = new Promise(resolve => { release = resolve; });
    await page.route(pattern, async route => {
        if (route.request().resourceType() === 'document') {
            signalArrival(route.request().url());
            await gate;
        }
        await route.continue();
    }, { times: 1 });
    return { arrived, release };
}
