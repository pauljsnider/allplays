const TITLES = Object.freeze({
    "/about.html": "ALL PLAYS — About & Leadership",
    "/admin.html": "Admin Dashboard - ALL PLAYS",
    "/app.html": "ALL PLAYS — Get the app",
    "/beta/cheer/track-cheer-mobile.html": "Cheer Track (Beta) - ALL PLAYS",
    "/beta/sub-tracker-prototype.html": "Basketball Substitution & Playing Time - UX Prototype",
    "/beta/track-basketball-mobile-mock.html": "Track Basketball (Mobile Mock) - ALL PLAYS",
    "/beta/track-basketball-mock.html": "Track Basketball (Mock) - ALL PLAYS",
    "/calendar.html": "Calendar - ALL PLAYS",
    "/certificates.html": "Certificates - ALL PLAYS",
    "/compare.html": "ALL PLAYS — How we compare",
    "/dashboard.html": "My Teams - ALL PLAYS",
    "/drills.html": "Practice Command Center - ALL PLAYS",
    "/edit-config.html": "Edit Configs - ALL PLAYS",
    "/edit-roster.html": "Edit Roster - ALL PLAYS",
    "/edit-schedule.html": "Edit Schedule - ALL PLAYS",
    "/edit-team.html": "Edit Team - ALL PLAYS",
    "/game-plan.html": "Game Day Planner - ALL PLAYS",
    "/game.html": "Match Report - ALL PLAYS",
    "/index.html": "ALL PLAYS — Talk to it. It runs the season.",
    "/live-game.html": "Live Game - ALL PLAYS",
    "/live-tracker.html": "Live Tracker - ALL PLAYS",
    "/parent-dashboard.html": "Parent Dashboard - ALL PLAYS",
    "/player.html": "Player Details - ALL PLAYS",
    "/profile.html": "Profile - ALL PLAYS",
    "/team-chat.html": "Team Chat - ALL PLAYS",
    "/team.html": "Team Details - ALL PLAYS",
    "/teams.html": "Browse Teams - ALL PLAYS",
    "/track-basketball.html": "Track Basketball - ALL PLAYS",
    "/track-live.html": "Live Track Game - ALL PLAYS",
    "/track-statsheet.html": "Track from Score Sheet - ALL PLAYS",
    "/track.html": "Track Game - ALL PLAYS",
});
const HOSTS = new Set(['https://allplays.ai', 'https://www.allplays.ai']);
const ALIASES = new Set(['/watch', '/report', '/player-card']);
const ROUTES = ['/teams/:teamId/games/:gameId', '/teams/:teamId', '/games/:gameId',
    '/schedule/:teamId/:eventId', '/players/:teamId/:playerId', '/players/:playerId', '/family/:token']
    .map((route) => [route, new RegExp('^(/app)?' + route.replace(/:\w+/g, '([^/]+)') + '$')]);
const UTM_KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content'];
const TOKEN = '(?:allplays|newsletter|email|google|search|cpc|social|facebook|instagram|referral|share|spring|summer|fall|winter|launch|signup|basketball|soccer|banner|link|button|header|footer|test|qa)';
const CAMPAIGN = new RegExp('^' + TOKEN + '(?:[-_]' + TOKEN + ')*(?:[-_]20[0-9]{2})?$');
const NAMES = new Set('sign_up login invite_accepted team_created game_scheduled rsvp_sent tracking_started game_finished live_game_watched replay_watched ai_used share_link_copied'.split(' '));
const VALUES = { sport: ['basketball', 'soccer'], role: ['coach', 'parent', 'fan'],
    tracker: ['standard', 'basketball'], ai_feature: ['answer', 'import'], share_kind: ['game', 'team', 'replay'] };

function parseUrl(value) {
    if (typeof value !== 'string' || !/^https?:\/\/[^/\\?#\s]+/i.test(value) || /[\u0000-\u0020\u007f]/.test(value)) return null;
    try { return new URL(value); } catch { return null; }
}

function urlContext(value, referrer, discarded) {
    const url = parseUrl(value);
    if (!url) return {};
    const { origin, pathname, hash, username, password } = url;
    const search = value.split('#', 1)[0].match(/\?.*$/)?.[0] || '';
    const params = new URLSearchParams(search);
    const credentials = username || password || /^https?:\/\/[^/\\?#]*@/i.test(value);
    const canonical = !credentials && HOSTS.has(origin);
    const alias = !credentials && referrer && origin === 'https://share.allplays.ai' && ALIASES.has(pathname);
    const title = TITLES[pathname] || TITLES['/index.html'];
    let path = pathname;
    const exclude = (raw) => {
        try { discarded.add(decodeURIComponent(raw).toLowerCase()); } catch { /* malformed */ }
    };
    if (!Object.hasOwn(TITLES, path) && path !== '/' && path !== '/app/' && !ALIASES.has(path)) {
        const route = ROUTES.find(([, pattern]) => pattern.test(path));
        if (route) {
            const [, prefix, ...slots] = route[1].exec(path);
            slots.forEach(exclude);
            path = (prefix || '') + route[0];
        } else {
            path.split('/').forEach(exclude);
            path = '/:unknown';
        }
    }
    // A fragment is never a campaign source, even on hash-routed product pages.
    hash.slice(1).split(/[/?&#=]/).forEach(exclude);
    const candidates = new Map();
    for (const field of search.slice(1).split('&')) {
        const split = field.indexOf('=');
        const name = split < 0 ? field : field.slice(0, split);
        const raw = split < 0 ? '' : field.slice(split + 1);
        const [key, decoded] = new URLSearchParams('?' + field).entries().next().value ?? ['', ''];
        if (canonical && UTM_KEYS.includes(key) && name === key &&
            params.getAll(key).length === 1 && raw.length <= 64 && CAMPAIGN.test(raw) && raw === decoded) {
            candidates.set(key, raw);
        } else {
            discarded.add(decoded.toLowerCase());
        }
    }
    return { base: canonical || alias ? origin + path : '', title, candidates };
}

export function buildAnalyticsContext(location, referrer) {
    const discarded = new Set();
    const page = urlContext(location, false, discarded);
    const refer = urlContext(referrer, true, discarded);
    const serialize = ({ base, candidates }) => {
        if (!base) return '';
        const query = UTM_KEYS.flatMap((key) => {
            const value = candidates.get(key);
            return value && !discarded.has(value) ? [key + '=' + value] : [];
        });
        return base + (query.length ? '?' + query.join('&') : '');
    };
    return { page_location: serialize(page), page_referrer: serialize(refer), page_title: page.title || TITLES['/index.html'] };
}

export function sanitizeAnalyticsEvent(name, details) {
    if (!NAMES.has(name)) return null;
    try {
        const proto = Object.getPrototypeOf(details);
        if (proto !== null && proto !== Object.prototype) return null;
        const copy = {};
        for (const key of Reflect.ownKeys(details)) {
            const field = Object.getOwnPropertyDescriptor(details, key);
            if (!Object.hasOwn(VALUES, key) || !field || !Object.hasOwn(field, 'value') ||
                !VALUES[key].includes(field.value)) return null;
            copy[key] = field.value;
        }
        return copy;
    } catch { return null; }
}

const PROPERTY = 'G-3J13LHWFT3';
const FRAME_PATH = '/js/analytics-frame.html';
const REVISION = 'allplays.analytics.revision';
const PREFERENCE = 'allplays.telemetry.optOut';
const BOOT = Symbol.for('allplays.analytics.initialized');
const STOP = 'allplays:analytics-stop';
const isRevision = (value) => typeof value === 'string' && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/.test(value);
const data = (object, key, writable = false) => {
    const field = object && Object.getOwnPropertyDescriptor(object, key);
    if (!field || !Object.hasOwn(field, 'value') || (writable && !field.writable)) throw new Error();
    return field.value;
};

function excluded(url) {
    const config = window.__ALLPLAYS_CONFIG__;
    return window.top !== window || navigator.webdriver || !HOSTS.has(url.origin) || url.username ||
        url.password || url.searchParams.getAll('telemetry').includes('0') || config?.enabled === false ||
        config?.telemetryEnabled === false || window.ALLPLAYS_TELEMETRY_ENABLED === false;
}

export function initializeAnalytics() {
    if (window[BOOT]) return;
    window[BOOT] = true;
    const listeners = new AbortController();
    const pending = [];
    let ended = false, paused = false, viewed = false, crossed = false;
    let current, pin, proof, queueCount = 0, top = document.scrollingElement?.scrollTop ?? 0;
    let sawOptIn = false;
    let storage, entryRevision, context, frameUrl, initial, restore = 0;

    function shutdown() {
        const old = current;
        current = null; // Fence callbacks before the frame can run close handlers.
        if (!old) return;
        if (old.doc) {
            try { old.win['ga-disable-' + PROPERTY] = true; } catch { /* inaccessible frame */ }
            try {
                const meta = old.doc.createElement('meta');
                meta.httpEquiv = 'Content-Security-Policy';
                meta.content = ["connect", "img", "script", "frame", "media"].map((kind) => kind + "-src 'none'").join('; ');
                old.doc.head.prepend(meta);
            } catch { /* still detach */ }
        }
        try { old.frame.remove(); } catch { /* terminal or paused */ }
    }

    function stop() {
        ended = true;
        shutdown();
        pending.length = 0;
        listeners.abort();
    }

    function eligible() {
        const value = storage.getItem(PREFERENCE);
        if (value === '0') sawOptIn = true;
        return !excluded(initial) && !excluded(new URL(location.href)) &&
            (value === '0' || (value === null && !sawOptIn));
    }

    function evidence() {
        const singleton = data(window, '__allplaysTelemetry');
        const signal = data(singleton, 'analytics');
        const api = data(window, 'AllPlaysTelemetry');
        const optOut = data(api, 'optOut', true);
        const writeRevision = data(signal, 'writeRevision');
        if (data(singleton, 'started') !== true || data(signal, 'stopped') !== false ||
            data(signal, 'ready') !== true ||
            data(signal, 'api') !== api || data(signal, 'optOut') !== optOut || typeof optOut !== 'function' ||
            typeof writeRevision !== 'function') throw new Error();
        if (data(signal, 'sawOptIn') === true) sawOptIn = true;
        return { singleton, signal, api, optOut, writeRevision };
    }

    function check(active) {
        if (ended || paused || (active && current !== active)) return false;
        try {
            if (proof) {
                const now = evidence();
                if (Object.keys(proof).some((key) => proof[key] !== now[key]) ||
                    storage.getItem(REVISION) !== pin) throw new Error();
            } else if (storage.getItem(REVISION) !== entryRevision) throw new Error();
            if (!eligible()) throw new Error();
            if (active && (!active.frame.isConnected || (active.doc &&
                (active.frame.contentDocument !== active.doc || active.doc.URL !== frameUrl)))) throw new Error();
            return true;
        } catch { stop(); return false; }
    }

    function send(active, ...args) {
        if (!check(active)) return false;
        active.win.gtag(...args);
        return true;
    }

    function drain(active) {
        while (active?.ready && pending.length && check(active)) {
            const [name, details] = pending.shift();
            if (name !== 'scroll') queueCount--;
            send(active, 'event', name, { ...details, ...context });
        }
    }

    function safe(fn) {
        return (...args) => {
            if (ended) return;
            try { fn(...args); } catch { stop(); }
        };
    }

    function attach() {
        if (current || !check()) return;
        const frame = document.createElement('iframe');
        const active = { frame };
        current = active;
        frame.setAttribute('aria-hidden', 'true');
        frame.tabIndex = -1;
        frame.inert = true;
        frame.setAttribute('referrerpolicy', 'no-referrer');
        frame.style.cssText = 'position:fixed;width:200px;height:200px;border:0;clip-path:inset(100%);pointer-events:none';
        const fail = () => { if (current === active) stop(); };
        frame.addEventListener('error', fail);
        frame.addEventListener('load', safe(() => {
            if (!check(active)) return;
            if (active.doc) return fail();
            const doc = frame.contentDocument;
            const win = frame.contentWindow;
            if (doc?.URL !== frameUrl || doc.querySelector('meta[name="allplays-analytics-frame"]')?.content !== '1' ||
                !Array.isArray(win.dataLayer) || win.dataLayer.length || typeof win.gtag !== 'function') return fail();
            Object.assign(active, { doc, win });
            // A downloaded script can throw and still fire load. Fence that handoff.
            win.addEventListener('error', fail);
            const script = doc.createElement('script');
            script.async = true;
            script.src = 'https://www.googletagmanager.com/gtag/js?id=' + PROPERTY;
            script.onerror = fail;
            script.onload = safe(() => {
                if (!send(active, 'js', new Date())) return;
                if (!send(active, 'config', PROPERTY, { ...context, send_page_view: false,
                    allow_google_signals: false, allow_ad_personalization_signals: false })) return;
                if (!viewed && check(active)) {
                    viewed = true;
                    send(active, 'event', 'page_view', { ...context, send_to: PROPERTY });
                }
                active.ready = true;
                drain(active);
            });
            if (check(active)) doc.head.append(script);
        }));
        frame.src = frameUrl;
        if (check()) document.body.append(frame);
    }

    const start = safe(() => {
        if (!check()) return;
        const candidate = evidence();
        if (!eligible() || data(candidate.signal, 'revision') !== entryRevision) return stop();
        // Test availability without consulting or changing first-party's memoized probe.
        const probe = '__allplays_analytics_storage_test__';
        storage.setItem(probe, '1');
        storage.removeItem(probe);
        if (!check()) return;
        pin = entryRevision;
        if (pin === null) pin = candidate.writeRevision(storage);
        if (!isRevision(pin)) return stop();
        proof = candidate;
        attach();
    });

    const listen = (name, fn) => window.addEventListener(name, safe(fn), { passive: true, signal: listeners.signal });
    const baseline = () => { top = document.scrollingElement?.scrollTop ?? 0; };
    try {
        initial = new URL(performance.getEntriesByType('navigation')[0]?.name || location.href);
        storage = window.localStorage;
        entryRevision = storage.getItem(REVISION);
        if (!eligible() || (entryRevision !== null && !isRevision(entryRevision))) return stop();
        frameUrl = initial.origin + FRAME_PATH;
        context = buildAnalyticsContext(initial.href, document.referrer);
        listen(STOP, stop);
        listen('storage', (event) => {
            if (event.storageArea !== storage) return;
            if (event.key === null || event.key === REVISION ||
                (event.key === PREFERENCE && (event.newValue !== '0' ||
                    (event.oldValue !== null && event.oldValue !== '0')))) stop();
            else if (event.key === PREFERENCE) {
                sawOptIn = true;
                check();
            }
        });
        for (const event of ['allplays:navigation', 'popstate', 'hashchange']) listen(event, () => check());
        listen('pagehide', (event) => {
            if (!event.persisted) return stop();
            paused = true;
            restore++;
            shutdown();
        });
        listen('pageshow', (event) => {
            if (!event.persisted || !paused) return;
            paused = false;
            baseline();
            if (!check()) return;
            // Let the browser finish restoring child history before attaching a fresh frame.
            const generation = restore;
            window.setTimeout(safe(() => {
                if (generation !== restore || paused) return;
                if (proof) attach();
                else if (document.readyState === 'complete') start();
            }), 0);
        });
        listen('resize', () => { if (check()) baseline(); });
        listen('scroll', () => {
            const element = document.scrollingElement;
            if (!element || !check()) return;
            const old = top;
            const { scrollTop, scrollHeight, clientHeight } = element;
            top = scrollTop;
            const threshold = scrollHeight * 0.9;
            if (!crossed && scrollTop > old && scrollHeight > clientHeight &&
                old + clientHeight < threshold && scrollTop + clientHeight >= threshold) {
                crossed = true;
                pending.push(['scroll', { percent_scrolled: 90 }]);
                drain(current);
            }
        });
        window.AllPlaysAnalytics = { track: safe((name, details = {}) => {
            if (!check()) return;
            const copy = sanitizeAnalyticsEvent(name, details);
            if (copy && queueCount < 20) {
                queueCount++;
                pending.push([name, copy]);
                drain(current);
            }
        }) };
        if (document.readyState === 'complete') start();
        else window.addEventListener('load', start, { once: true, signal: listeners.signal });
    } catch { stop(); }
}
