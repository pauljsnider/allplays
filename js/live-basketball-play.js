// Venue determines presentation, not score slots or player ownership.
export function basketballPlaySide(game, team) {
    const sport = String(game?.sport ?? '').trim() || String(team?.sport ?? '').trim();
    if (sport.toLowerCase() !== 'basketball') return null;
    return game?.isHome === false ? 'away' : 'home';
}

export function basketballPlayDisplay(game, team, event) {
    if (event.type !== 'stat') return null;
    const managedSide = basketballPlaySide(game, team);
    if (!managedSide) return null;

    const away = Boolean(event.isOpponent) !== (managedSide === 'away');
    const key = String(event.statKey ?? '').trim().toLowerCase();
    const isPoints = key === 'pts' || key === 'points';
    const value = event.value;
    const number = typeof value === 'number' || (typeof value === 'string' && value.trim()) ? Number(value) : 0;
    const points = isPoints && Number.isFinite(number) ? number : 0;
    return {
        side: away ? 'away' : 'home',
        isPoints,
        points,
        pointsLabel: points < 0 ? `Undo ${points}` : points > 0 ? `+${points}` : ''
    };
}
