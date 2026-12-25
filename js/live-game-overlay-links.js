import { getTeamScorePair } from './season-record.js';

function toDocumentId(value) {
    const id = typeof value === 'string' ? value.trim() : '';
    return !id || id === '.' || id === '..' || id.includes('/') ? '' : id;
}

export function legacyTeamHref(teamId) {
    const id = toDocumentId(teamId);
    return id ? `team.html#teamId=${encodeURIComponent(id)}` : null;
}

export function legacyPlayerHref(teamId, playerId) {
    const team = toDocumentId(teamId);
    const player = toDocumentId(playerId);
    return team && player
        ? `player.html#teamId=${encodeURIComponent(team)}&playerId=${encodeURIComponent(player)}`
        : null;
}

// Only link players on the tracked roster. The model names rows without an id
// `player-<index>`, and those have no page to open.
export function rosterPlayerHref(teamId, playerId, playerMap) {
    if (!playerMap?.has(playerId) || /^player-\d+$/.test(playerId)) return null;
    return legacyPlayerHref(teamId, playerId);
}

// The tracked team can be on either side of the scoreboard. Use the same
// orientation rule that the overlay model uses to place the names.
export function scoreboardTeamHrefs(teamId, game = {}) {
    const tracked = legacyTeamHref(teamId);
    const opponent = tracked ? legacyTeamHref(game?.opponentTeamId) : null;
    const trackedIsAway = getTeamScorePair({ ...game, homeScore: 0, awayScore: 1 }).teamScore === 1;
    return trackedIsAway ? { home: opponent, away: tracked } : { home: tracked, away: opponent };
}

// Rendered every frame during replay: leave an unchanged link in place so a
// click is never lost to a node that was replaced mid-press.
export function setLinkedText(container, text, href, doc = globalThis.document) {
    const current = container.firstElementChild;
    if (container.textContent === text && (current?.getAttribute('href') ?? null) === href) return;
    if (!href) {
        container.textContent = text;
        return;
    }
    const link = doc.createElement('a');
    link.className = 'legacy-link';
    link.href = href;
    link.target = '_blank';
    link.rel = 'noopener';
    link.textContent = text;
    container.replaceChildren(link);
}
