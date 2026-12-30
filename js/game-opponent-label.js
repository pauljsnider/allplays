export function resolveGameOpponentLabel(game, fallback = 'TBD') {
    return String(game?.opponent || '').trim()
        || String(game?.opponentTeamName || '').trim()
        || fallback;
}
