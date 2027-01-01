export function compareRosterPlayers(a, b) {
    const an = (a.number ?? '').toString().trim();
    const bn = (b.number ?? '').toString().trim();
    const ai = an === '' ? NaN : Number.parseInt(an, 10);
    const bi = bn === '' ? NaN : Number.parseInt(bn, 10);
    const aIsNum = Number.isFinite(ai);
    const bIsNum = Number.isFinite(bi);
    if (aIsNum && bIsNum) return ai - bi;
    if (aIsNum && !bIsNum) return -1;
    if (!aIsNum && bIsNum) return 1;
    if (an !== bn) return an.localeCompare(bn);
    return String(a.name || '').localeCompare(String(b.name || ''));
}
