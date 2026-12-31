import {
    sanitizeTelemetryKey,
    sanitizeTelemetryProperties,
    sanitizeTelemetryRoute
} from './telemetry-utils.js?v=3';
import { getPrimaryAppCheckHeaders } from './firebase-app-check-rest.js?v=2';

const TELEMETRY_VERSION = '2.0.0';
const DEFAULT_ENDPOINT = 'https://us-central1-game-flow-c6311.cloudfunctions.net/collectTelemetry';
// Sized so a burst (app screen mounts emit ~8+ ux-timing events each, batches
// flush 15 at a time behind an async POST) doesn't silently drop the oldest
// events before the next flush completes.
const MAX_QUEUE_SIZE = 120;
const MAX_BATCH_SIZE = 15;
const FLUSH_INTERVAL_MS = 5000;
const MAX_SEND_ATTEMPTS = 3;
const RETRY_BASE_DELAY_MS = 1000;
const RETRY_MAX_DELAY_MS = 10 * 1000;
const SESSION_TIMEOUT_MS = 30 * 60 * 1000;
const SESSION_TOUCH_INTERVAL_MS = 60 * 1000;
const SCROLL_MILESTONES = [25, 50, 75, 90, 100];
const GLOBAL_KEY = '__allplaysTelemetry';
const SESSION_KEY = 'allplays.telemetry.session';
const OPT_OUT_KEY = 'allplays.telemetry.optOut';
const STORAGE_TEST_KEY = '__allplays_storage_test__';
const ANALYTICS_REVISION_KEY = 'allplays.analytics.revision';
const ERROR_DEDUPE_WINDOW_MS = 60 * 1000;
const LOW_VALUE_DEDUPE_WINDOW_MS = 5 * 1000;

let endpoint = null;
let enabled = false;
let queue = [];
let flushTimer = null;
let normalFlushPromise = null;
let retryNotBefore = 0;
const userContext = { userId: null, signedIn: false };
let pageStartedAt = Date.now();
let lastScrollCheck = 0;
let capturedScrollMilestones = new Set();
let recentClicks = [];
let hasSentPageLeave = false;
let historyTrackingInitialized = false;
let globalListenersInitialized = false;
let localStorageAvailable = null;
let analyticsEvidence;
let sessionStorageAvailable = null;
let sessionCache = null;
let lastSessionStorageWrite = 0;
const recentEventFingerprints = new Map();
const sendAttemptsByEvent = new WeakMap();

function canUseStorage(storage, kind) {
    if (kind === 'local' && localStorageAvailable !== null) return localStorageAvailable;
    if (kind === 'session' && sessionStorageAvailable !== null) return sessionStorageAvailable;

    let available = false;
    try {
        storage.setItem(STORAGE_TEST_KEY, '1');
        storage.removeItem(STORAGE_TEST_KEY);
        available = true;
    } catch (error) {
        available = false;
    }

    if (kind === 'local') {
        localStorageAvailable = available;
        if (!available && analyticsEvidence) stopAnalytics(analyticsEvidence);
    }
    if (kind === 'session') sessionStorageAvailable = available;
    return available;
}

function randomId(prefix) {
    if (window.crypto?.randomUUID) {
        return `${prefix}_${window.crypto.randomUUID()}`;
    }
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

function getLocalStorageValue(key) {
    if (!canUseStorage(window.localStorage, 'local')) return null;
    return window.localStorage.getItem(key);
}

function setLocalStorageValue(key, value) {
    if (!canUseStorage(window.localStorage, 'local')) return;
    window.localStorage.setItem(key, value);
    if (key === OPT_OUT_KEY && value === '0' && analyticsEvidence) analyticsEvidence.sawOptIn = true;
}

function getSessionStorageValue(key) {
    if (!canUseStorage(window.sessionStorage, 'session')) return null;
    return window.sessionStorage.getItem(key);
}

function setSessionStorageValue(key, value) {
    if (!canUseStorage(window.sessionStorage, 'session')) return;
    window.sessionStorage.setItem(key, value);
}

function getVisitorId() {
    // Kept for API compatibility. The identifier rotates with the browser
    // session and is never written to persistent storage or linked to auth.
    return getSessionId();
}

function getSessionId() {
    const now = Date.now();

    if (sessionCache?.id && now - sessionCache.lastSeen < SESSION_TIMEOUT_MS) {
        sessionCache.lastSeen = now;
        if (now - lastSessionStorageWrite >= SESSION_TOUCH_INTERVAL_MS) {
            setSessionStorageValue(SESSION_KEY, JSON.stringify(sessionCache));
            lastSessionStorageWrite = now;
        }
        return sessionCache.id;
    }

    const existing = getSessionStorageValue(SESSION_KEY);
    if (existing) {
        try {
            const parsed = JSON.parse(existing);
            if (parsed?.id && parsed?.lastSeen && now - parsed.lastSeen < SESSION_TIMEOUT_MS) {
                parsed.lastSeen = now;
                sessionCache = parsed;
                setSessionStorageValue(SESSION_KEY, JSON.stringify(sessionCache));
                lastSessionStorageWrite = now;
                return parsed.id;
            }
        } catch (error) {
            // Fall through and create a fresh session.
        }
    }

    sessionCache = { id: randomId('session'), startedAt: now, lastSeen: now };
    setSessionStorageValue(SESSION_KEY, JSON.stringify(sessionCache));
    lastSessionStorageWrite = now;
    return sessionCache.id;
}

function resolveEndpoint() {
    const config = window.__ALLPLAYS_CONFIG__ || {};
    const configuredEndpoint = config.telemetryEndpoint || window.ALLPLAYS_TELEMETRY_ENDPOINT;
    if (typeof configuredEndpoint === 'string' && configuredEndpoint.trim()) {
        return configuredEndpoint.trim();
    }

    const metaEndpoint = document.querySelector('meta[name="allplays-telemetry-endpoint"]')?.content;
    if (typeof metaEndpoint === 'string' && metaEndpoint.trim()) {
        return metaEndpoint.trim();
    }

    return DEFAULT_ENDPOINT;
}

function isLocalDevelopment() {
    return ['localhost', '127.0.0.1', '0.0.0.0', ''].includes(window.location.hostname);
}

function isTelemetryEnabled() {
    const params = new URLSearchParams(window.location.search);
    if (params.get('telemetry') === '0') return false;
    if (params.get('telemetry') === '1') return true;
    if (getLocalStorageValue(OPT_OUT_KEY) === '1') return false;

    const config = window.__ALLPLAYS_CONFIG__ || {};
    if (config.enabled === false || config.telemetryEnabled === false || window.ALLPLAYS_TELEMETRY_ENABLED === false) {
        return false;
    }

    return !isLocalDevelopment() || config.enabled === true || config.telemetryEnabled === true || window.ALLPLAYS_TELEMETRY_ENABLED === true;
}

function getSafePath(url = window.location.href) {
    try {
        const parsed = new URL(url, window.location.origin);
        return getSafeRoutePath(parsed.pathname || '/');
    } catch (error) {
        return getSafeRoutePath(window.location.pathname || '/');
    }
}

function getSafeRoutePath(value) {
    return sanitizeTelemetryRoute(value, 220);
}

function getSafeAppRouteInfo(url = window.location.href) {
    try {
        const parsed = new URL(url, window.location.origin);
        const hash = parsed.hash || '';
        const hashRoute = hash.startsWith('#/') ? hash.slice(1) : '';
        const routeSource = hashRoute || parsed.pathname || '/';
        return {
            appRoute: getSafeRoutePath(routeSource),
            appRouteQueryKeys: []
        };
    } catch (error) {
        return {
            appRoute: getSafeRoutePath(window.location.pathname || '/'),
            appRouteQueryKeys: []
        };
    }
}

function getSafeReferrer() {
    if (!document.referrer) return '';
    try {
        const referrer = new URL(document.referrer);
        return referrer.origin === window.location.origin ? getSafeRoutePath(referrer.pathname) : 'external';
    } catch (error) {
        return '';
    }
}

function closestTrackableElement(target) {
    if (!(target instanceof Element)) return null;
    return target.closest('[data-telemetry-name], button, a, input, select, textarea, label, summary, [role="button"], [role="link"], [contenteditable="true"]');
}

function shouldIgnoreElement(element) {
    return !!element?.closest?.('[data-telemetry-ignore], [data-no-telemetry]');
}

function getHrefPath(element) {
    const href = element.getAttribute('href');
    if (!href) return '';
    try {
        const url = new URL(href, window.location.origin);
        if (url.origin !== window.location.origin) {
            return 'external';
        }
        return getSafeRoutePath(url.pathname || '/');
    } catch (error) {
        return '';
    }
}

function describeElement(element) {
    if (!element) return {};
    const tagName = element.tagName.toLowerCase();
    const dataName = element.getAttribute('data-telemetry-name') || element.getAttribute('data-analytics-name');
    const form = element.closest('form');

    return sanitizeTelemetryProperties({
        telemetryName: dataName || '',
        tagName,
        role: element.getAttribute('role') || '',
        type: element.getAttribute('type') || '',
        href: tagName === 'a' ? getHrefPath(element) : '',
        formType: form?.getAttribute('data-telemetry-name') || ''
    });
}

function getViewportBucket(width = 0) {
    if (width < 480) return 'small';
    if (width < 900) return 'medium';
    if (width < 1440) return 'large';
    return 'xlarge';
}

function getDeviceClass() {
    const userAgent = navigator.userAgent || '';
    if (/tablet|ipad/i.test(userAgent)) return 'tablet';
    if (/mobile|iphone|android/i.test(userAgent)) return 'mobile';
    return 'desktop';
}

function buildBaseEvent(name, properties = {}) {
    const now = Date.now();
    const appRouteInfo = getSafeAppRouteInfo();
    return {
        id: randomId('event'),
        name: sanitizeTelemetryKey(name) || 'unknown',
        version: TELEMETRY_VERSION,
        sessionId: getSessionId(),
        visitorId: getVisitorId(),
        userId: null,
        signedIn: userContext.signedIn,
        clientTimestamp: new Date(now).toISOString(),
        pagePath: getSafePath(),
        appRoute: appRouteInfo.appRoute,
        pageTitle: '',
        queryKeys: [],
        appRouteQueryKeys: appRouteInfo.appRouteQueryKeys,
        referrer: getSafeReferrer(),
        viewport: {
            bucket: getViewportBucket(window.innerWidth || 0)
        },
        screen: {},
        timezone: '',
        language: String(navigator.language || '').split('-')[0].slice(0, 8),
        userAgent: '',
        properties: sanitizeTelemetryProperties({
            ...properties,
            deviceClass: getDeviceClass()
        })
    };
}

function getEventSampleRate(eventName) {
    if (/^(?:js_|security_|operational_|app_load_error)/.test(eventName)) return 1;
    // Keep this event-class policy identical to the server. An anonymous
    // client may decide whether to send an event, but must never choose the
    // aggregate multiplier, and explicit workflow baselines remain complete.
    if (/^(?:interaction_|scroll_depth)/.test(eventName)) return 0.1;
    if (/^(?:page_|visibility_change|app_web_vital)/.test(eventName)) return 0.25;
    return 1;
}

function stableSampleValue(value) {
    let hash = 2166136261;
    for (let index = 0; index < value.length; index += 1) {
        hash ^= value.charCodeAt(index);
        hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0) / 0xffffffff;
}

function eventFingerprint(event) {
    const properties = event.properties || {};
    const eventSpecific = [
        'action', 'button', 'clickCount', 'column', 'depthPercent', 'errorName',
        'errorType', 'fileCount', 'formType', 'hasValue', 'label', 'line', 'loadName',
        'method', 'modifierKey', 'name', 'navigationType', 'operation', 'source',
        'stage', 'telemetryName', 'viewName', 'visibilityState', 'workflowName'
    ].map((key) => `${key}:${String(properties[key] ?? '')}`);
    return [
        event.name,
        event.pagePath,
        event.appRoute,
        ...eventSpecific
    ].join('|');
}

function getEventDedupeWindow(event) {
    if (/^(?:js_|security_|operational_|app_load_error)/.test(event.name)) {
        return ERROR_DEDUPE_WINDOW_MS;
    }
    if (!/^(?:interaction_|page_|scroll_depth|visibility_change|app_web_vital)/.test(event.name)) {
        return 0;
    }

    // An unlabeled control has no privacy-safe stable identity. Treating its
    // tag or form as identity would collapse different controls on the same
    // screen. Keep those sampled events; only dedupe an interaction when the
    // application supplied an explicit code-defined identity.
    if (event.name.startsWith('interaction_')) {
        const properties = event.properties || {};
        return properties.telemetryName
            || (event.name === 'interaction_submit' && properties.formType)
            ? LOW_VALUE_DEDUPE_WINDOW_MS
            : 0;
    }
    return LOW_VALUE_DEDUPE_WINDOW_MS;
}

function shouldKeepEvent(event) {
    const now = Date.now();
    const fingerprint = eventFingerprint(event);
    const previous = recentEventFingerprints.get(fingerprint);
    const dedupeWindow = getEventDedupeWindow(event);
    if (dedupeWindow && previous !== undefined && now - previous < dedupeWindow) return false;

    const sampleRate = getEventSampleRate(event.name);
    if (sampleRate <= 0 || (sampleRate < 1 && stableSampleValue(`${event.sessionId}|${event.name}`) >= sampleRate)) {
        return false;
    }

    if (dedupeWindow) recentEventFingerprints.set(fingerprint, now);
    if (recentEventFingerprints.size > 200) {
        for (const [key, timestamp] of recentEventFingerprints) {
            if (now - timestamp > ERROR_DEDUPE_WINDOW_MS) recentEventFingerprints.delete(key);
        }
    }
    event.sampleRate = sampleRate;
    event.sampleWeight = Math.max(1, Math.round(1 / sampleRate));
    return true;
}

function enqueue(event) {
    if (!enabled || !endpoint || !event || !shouldKeepEvent(event)) return;
    queue.push(event);
    if (queue.length > MAX_QUEUE_SIZE) {
        queue = queue.slice(queue.length - MAX_QUEUE_SIZE);
    }
    if (queue.length >= MAX_BATCH_SIZE) {
        scheduleFlush(0);
    } else {
        scheduleFlush(FLUSH_INTERVAL_MS);
    }
}

function scheduleFlush(delayMs) {
    const effectiveDelayMs = Math.max(0, delayMs, retryNotBefore - Date.now());
    if (flushTimer) {
        if (effectiveDelayMs !== 0) return;
        window.clearTimeout(flushTimer);
    }
    flushTimer = window.setTimeout(flush, effectiveDelayMs);
}

export function captureTelemetryEvent(name, properties = {}, options = {}) {
    const event = buildBaseEvent(name, properties);
    enqueue(event);
    if (options.flush) {
        flush(options.keepalive === true);
    }
    return event;
}

export async function sendEvents(events, keepalive = false) {
    const payloadObject = {
        sentAt: new Date().toISOString(),
        events
    };
    const payload = JSON.stringify(payloadObject);

    // Unload delivery has to begin synchronously. Waiting for App Check here
    // lets page teardown terminate the document before either transport starts,
    // and sendBeacon cannot carry custom App Check headers in any case.
    if (keepalive && navigator.sendBeacon) {
        const blob = new Blob([payload], { type: 'application/json' });
        if (navigator.sendBeacon(endpoint, blob)) return;
    }

    const headers = await getPrimaryAppCheckHeaders({ 'Content-Type': 'application/json' }, endpoint);

    const response = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: payload,
        keepalive
    });

    if (!response.ok) {
        throw new Error(`Telemetry request failed: ${response.status}`);
    }
}

export async function getAuthToken() {
    // Deprecated: telemetry deliberately does not identify users or send auth
    // credentials. Preserve the export while old callers migrate.
    return null;
}

export async function flush(keepalive = false) {
    if (flushTimer) {
        window.clearTimeout(flushTimer);
        flushTimer = null;
    }
    if (!enabled || !endpoint || queue.length === 0) return;

    if (!keepalive && retryNotBefore > Date.now()) {
        scheduleFlush(retryNotBefore - Date.now());
        return;
    }

    if (keepalive) {
        // The page is going away — drain everything now. Each batch goes out
        // as a synchronous beacon (no token fetch on this path), so events
        // beyond the first batch are no longer lost at page close.
        while (queue.length > 0) {
            const events = queue.splice(0, MAX_BATCH_SIZE);
            try {
                await sendEvents(events, true);
            } catch (error) {
                // No retry path while the page is unloading.
            }
        }
        return;
    }

    if (normalFlushPromise) return normalFlushPromise;

    normalFlushPromise = flushNextBatch().finally(() => {
        normalFlushPromise = null;
    });
    return normalFlushPromise;
}

async function flushNextBatch() {
    const events = queue.splice(0, MAX_BATCH_SIZE);
    let retryDelayMs = 0;
    try {
        await sendEvents(events, false);
        retryNotBefore = 0;
        events.forEach((event) => sendAttemptsByEvent.delete(event));
    } catch (error) {
        const retryableEvents = events.filter((event) => {
            const attempts = (sendAttemptsByEvent.get(event) || 0) + 1;
            if (attempts >= MAX_SEND_ATTEMPTS) {
                sendAttemptsByEvent.delete(event);
                return false;
            }
            sendAttemptsByEvent.set(event, attempts);
            retryDelayMs = Math.max(
                retryDelayMs,
                Math.min(RETRY_MAX_DELAY_MS, RETRY_BASE_DELAY_MS * (2 ** (attempts - 1)))
            );
            return true;
        });
        queue = retryableEvents.concat(queue).slice(0, MAX_QUEUE_SIZE);
        retryNotBefore = Date.now() + (retryDelayMs || RETRY_BASE_DELAY_MS);
    }

    if (queue.length > 0) {
        scheduleFlush(retryDelayMs || (queue.length >= MAX_BATCH_SIZE ? 0 : FLUSH_INTERVAL_MS));
    }
}

function capturePageView() {
    hasSentPageLeave = false;
    pageStartedAt = Date.now();
    capturedScrollMilestones = new Set();
    captureTelemetryEvent('page_view', {
        hashPresent: !!window.location.hash,
        navigationType: performance.getEntriesByType?.('navigation')?.[0]?.type || ''
    });
}

function capturePerformance() {
    const navigation = performance.getEntriesByType?.('navigation')?.[0];
    if (!navigation) return;

    captureTelemetryEvent('page_performance', {
        domContentLoadedMs: Math.round(navigation.domContentLoadedEventEnd),
        loadMs: Math.round(navigation.loadEventEnd),
        transferSize: navigation.transferSize || 0
    });
}

function handleClick(event) {
    const element = closestTrackableElement(event.target);
    if (!element || shouldIgnoreElement(element)) return;

    captureTelemetryEvent('interaction_click', {
        ...describeElement(element),
        button: event.button,
        modifierKey: event.metaKey || event.ctrlKey || event.shiftKey || event.altKey
    });

    trackRageClick(event, element);
}

function trackRageClick(event, element) {
    const now = Date.now();
    recentClicks = recentClicks
        .filter((click) => now - click.time < 1200)
        .slice(-4);
    recentClicks.push({ time: now, x: event.clientX, y: event.clientY });

    let clusteredClickCount = 0;
    recentClicks.forEach((click) => {
        if (Math.abs(click.x - event.clientX) < 30 && Math.abs(click.y - event.clientY) < 30) {
            clusteredClickCount += 1;
        }
    });

    if (clusteredClickCount >= 3) {
        captureTelemetryEvent('interaction_rage_click', {
            ...describeElement(element),
            clickCount: clusteredClickCount
        });
        recentClicks = [];
    }
}

function handleChange(event) {
    const element = closestTrackableElement(event.target);
    if (!element || shouldIgnoreElement(element)) return;
    if (!(element instanceof HTMLInputElement || element instanceof HTMLSelectElement || element instanceof HTMLTextAreaElement)) return;

    const properties = describeElement(element);
    properties.hasValue = element.type === 'checkbox' || element.type === 'radio'
        ? element.checked
        : !!element.value;
    if (element instanceof HTMLInputElement && element.type === 'file') {
        properties.fileCount = element.files?.length || 0;
    }

    captureTelemetryEvent('interaction_change', properties);
}

function handleSubmit(event) {
    const form = event.target;
    if (!(form instanceof HTMLFormElement) || shouldIgnoreElement(form)) return;

    captureTelemetryEvent('interaction_submit', {
        formType: form.getAttribute('data-telemetry-name') || '',
        method: form.getAttribute('method') || 'get',
        action: form.getAttribute('action') ? getSafePath(form.getAttribute('action')) : '',
        fieldCount: form.querySelectorAll('input, select, textarea').length
    });
}

function handleScroll() {
    const now = Date.now();
    if (now - lastScrollCheck < 500) return;
    lastScrollCheck = now;

    const scrollTop = window.scrollY || document.documentElement.scrollTop || 0;
    const scrollable = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
    const depth = Math.min(100, Math.round((scrollTop / scrollable) * 100));
    const nextMilestone = SCROLL_MILESTONES.find((milestone) => depth >= milestone && !capturedScrollMilestones.has(milestone));

    if (nextMilestone) {
        capturedScrollMilestones.add(nextMilestone);
        captureTelemetryEvent('scroll_depth', { depthPercent: nextMilestone });
    }
}

function capturePageLeave() {
    if (hasSentPageLeave) return;
    hasSentPageLeave = true;
    captureTelemetryEvent('page_leave', {
        engagementMs: Date.now() - pageStartedAt,
        visibilityState: document.visibilityState
    }, { flush: true, keepalive: true });
}

function setupHistoryTracking() {
    if (historyTrackingInitialized) return;
    historyTrackingInitialized = true;

    const originalPushState = history.pushState;
    const originalReplaceState = history.replaceState;

    history.pushState = function (...args) {
        const result = originalPushState.apply(this, args);
        window.dispatchEvent(new Event('allplays:navigation'));
        return result;
    };

    history.replaceState = function (...args) {
        const result = originalReplaceState.apply(this, args);
        window.dispatchEvent(new Event('allplays:navigation'));
        return result;
    };

    window.addEventListener('popstate', capturePageView);
    window.addEventListener('hashchange', capturePageView);
    window.addEventListener('allplays:navigation', capturePageView);
}

function setupGlobalListeners() {
    if (globalListenersInitialized) return;
    globalListenersInitialized = true;

    document.addEventListener('click', handleClick, true);
    document.addEventListener('change', handleChange, true);
    document.addEventListener('submit', handleSubmit, true);
    window.addEventListener('scroll', handleScroll, { passive: true });
    window.addEventListener('pagehide', capturePageLeave);
    document.addEventListener('visibilitychange', () => {
        captureTelemetryEvent('visibility_change', { visibilityState: document.visibilityState });
        if (document.visibilityState === 'hidden') {
            capturePageLeave();
        }
    });
    window.addEventListener('error', (event) => {
        captureTelemetryEvent('js_error', {
            errorName: event.error?.name || 'Error',
            errorType: event.error?.code || 'runtime',
            source: getSafePath(event.filename || ''),
            line: event.lineno || 0,
            column: event.colno || 0
        }, { flush: true });
    });
    window.addEventListener('unhandledrejection', (event) => {
        captureTelemetryEvent('js_unhandled_rejection', {
            errorName: event.reason?.name || 'Error',
            errorType: event.reason?.code || 'promise_rejection'
        }, { flush: true });
    });
}

function stopAnalytics(evidence) {
    evidence.stopped = true;
    try { window.dispatchEvent(new Event('allplays:analytics-stop')); } catch { /* first-party is independent */ }
}

function watchAnalyticsPreference(evidence) {
    try {
        const storage = window.localStorage;
        evidence.revision = storage.getItem(ANALYTICS_REVISION_KEY);
        const allowed = (value) => value === null || value === '0';
        const value = storage.getItem(OPT_OUT_KEY);
        evidence.sawOptIn = value === '0';
        if (!allowed(value)) evidence.stopped = true;
        window.addEventListener('storage', (event) => {
            if (event.storageArea !== storage) return;
            if (event.key === null || event.key === ANALYTICS_REVISION_KEY ||
                (event.key === OPT_OUT_KEY && (event.newValue !== '0' || !allowed(event.oldValue)))) {
                stopAnalytics(evidence);
            } else if (event.key === OPT_OUT_KEY) {
                evidence.sawOptIn = true;
            }
        });
    } catch {
        evidence.stopped = true;
    }
}

function rotateAnalyticsRevision() {
    const storage = window.localStorage;
    const revision = window.crypto.randomUUID();
    const growth = revision.length - (storage.getItem(ANALYTICS_REVISION_KEY)?.length ?? -ANALYTICS_REVISION_KEY.length);
    if (growth > 0) {
        const preferenceRoom = 1 - (storage.getItem(OPT_OUT_KEY)?.length ?? -OPT_OUT_KEY.length);
        const probeRoom = localStorageAvailable === null
            ? 1 - (storage.getItem(STORAGE_TEST_KEY)?.length ?? -STORAGE_TEST_KEY.length) : 0;
        const headroom = Math.max(preferenceRoom, probeRoom);
        if (headroom > 0) {
            // Test the combined footprint without changing the legacy storage probe or writing consent.
            const reserve = 'allplays.analytics.reserve';
            if (storage.getItem(reserve) !== null) return;
            storage.setItem(reserve, '0'.repeat(Math.max(0, growth + headroom - reserve.length)));
            storage.removeItem(reserve);
        }
    }
    storage.setItem(ANALYTICS_REVISION_KEY, revision);
}

function exposeApi(evidence) {
    window.AllPlaysTelemetry = {
        capture: captureTelemetryEvent,
        flush,
        optOut() {
            stopAnalytics(evidence);
            try {
                rotateAnalyticsRevision();
            } catch { /* preference revision is best effort */ }
            setLocalStorageValue(OPT_OUT_KEY, '1');
            enabled = false;
            queue = [];
        },
        optIn() {
            setLocalStorageValue(OPT_OUT_KEY, '0');
            enabled = true;
            endpoint = resolveEndpoint();
            setupHistoryTracking();
            setupGlobalListeners();
            capturePageView();
        },
        getSessionId,
        getVisitorId
    };
    evidence.api = window.AllPlaysTelemetry;
    evidence.optOut = evidence.api.optOut;
}

function startTelemetry() {
    if (window[GLOBAL_KEY]?.started) return;

    const analytics = analyticsEvidence = { stopped: false, ready: false, sawOptIn: false, revision: null };
    window[GLOBAL_KEY] = { started: true, analytics };
    watchAnalyticsPreference(analytics);
    endpoint = resolveEndpoint();
    enabled = isTelemetryEnabled();
    exposeApi(analytics);

    if (!enabled || !endpoint) return;

    setupHistoryTracking();
    setupGlobalListeners();

    const captureInitialView = () => {
        capturePageView();
        analytics.ready = true;
    };
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', captureInitialView, { once: true });
    } else {
        captureInitialView();
    }

    window.addEventListener('load', () => {
        window.setTimeout(capturePerformance, 0);
    }, { once: true });
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    startTelemetry();
}
