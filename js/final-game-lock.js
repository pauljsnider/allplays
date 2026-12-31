// Transient display evidence; raw records cannot supply this property.
// Keep replay, tracking and authorization on their existing strict inputs.
export const publicReportTerminalStatus = Symbol('publicReportTerminalStatus');

export function getReportTerminalStatus(game) {
    if (!game || game.type === 'practice') return '';
    const markers = [game.status, game.liveStatus].map(value =>
        typeof value === 'string' ? value.trim().toLowerCase() : '');
    const publicStatus = game[publicReportTerminalStatus];
    if (game.deleted === true || game.isDeleted === true || markers.includes('deleted')) return 'Deleted';
    if (game.isCancelled === true || markers.includes('cancelled') || markers.includes('canceled')
        || publicStatus === 'cancelled') return 'Cancelled';
    if (markers.some(marker => ['final', 'completed', 'complete', 'finished'].includes(marker)) || publicStatus === 'completed') return 'Final';
    return '';
}

export function parseFinalReportScore(value) {
    if (typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value.trim())) value = Number(value);
    return Number.isFinite(value) && value >= 0 ? value : null;
}
