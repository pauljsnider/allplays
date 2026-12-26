// Layout preferences only. Never add team, game, player, chat or account data.
export const VIEW_STATE_KEY = 'allplays.overlayView.v1';
export const REPLAY_SPEEDS = Object.freeze([1, 2, 3, 4, 10, 20, 50]);

export const DEFAULT_VIEW_STATE = Object.freeze({
    v: 1,
    panels: Object.freeze({ plays: true, insights: true }),
    mobilePanel: null,
    insight: 'lineup',
    focus: false,
    scoreboardHidden: false,
    speed: 1,
    dockPosition: 'bottom',
    dockCollapsed: false,
    autoHide: true
});

const pick = (value, allowed, fallback) => (allowed.includes(value) ? value : fallback);
const flag = (value, fallback) => (typeof value === 'boolean' ? value : fallback);

export function sanitizeViewState(raw) {
    const base = DEFAULT_VIEW_STATE;
    const source = raw && typeof raw === 'object' && raw.v === base.v ? raw : {};
    const panels = source.panels && typeof source.panels === 'object' ? source.panels : {};
    return {
        v: base.v,
        panels: {
            plays: flag(panels.plays, base.panels.plays),
            insights: flag(panels.insights, base.panels.insights)
        },
        mobilePanel: pick(source.mobilePanel, ['plays', 'insights'], null),
        insight: pick(source.insight, ['lineup', 'leaders', 'opponent', 'chat'], base.insight),
        focus: flag(source.focus, base.focus),
        scoreboardHidden: flag(source.scoreboardHidden, base.scoreboardHidden),
        speed: pick(source.speed, REPLAY_SPEEDS, base.speed),
        dockPosition: pick(source.dockPosition, ['bottom', 'top'], base.dockPosition),
        dockCollapsed: flag(source.dockCollapsed, base.dockCollapsed),
        autoHide: flag(source.autoHide, base.autoHide)
    };
}

// Reading window.localStorage can itself throw, so resolve it inside each try.
export function loadViewState(getStorage = () => globalThis.localStorage) {
    try {
        return sanitizeViewState(JSON.parse(getStorage().getItem(VIEW_STATE_KEY)));
    } catch {
        return sanitizeViewState(null);
    }
}

export function saveViewState(state, getStorage = () => globalThis.localStorage) {
    try {
        getStorage().setItem(VIEW_STATE_KEY, JSON.stringify(sanitizeViewState(state)));
        return true;
    } catch {
        return false;
    }
}

export function clearViewState(getStorage = () => globalThis.localStorage) {
    try {
        getStorage().removeItem(VIEW_STATE_KEY);
        return true;
    } catch {
        return false;
    }
}

// Above 2x the replay scans the timeline with the video paused. Opening a page
// or jumping to an action must show video, so neither starts in a scan.
export function getVideoReplaySpeed(speed) {
    return speed === 2 ? 2 : 1;
}
