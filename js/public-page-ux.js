import { escapeHtml } from './utils.js?v=443433';
import {
    gameCountsTowardSeasonRecord,
    getTeamScorePair,
    inferSeasonLabelFromGame,
    isCompletedGame
} from './season-record.js';

const SHORT_STAT_LABELS = {
    SHOTS_ON_TARGET: { short: 'SOT', full: 'Shots on Target' },
    FIELD_GOALS_MADE: { short: 'FGM', full: 'Field Goals Made' },
    FIELD_GOALS_ATTEMPTED: { short: 'FGA', full: 'Field Goals Attempted' },
    THREE_POINTERS_MADE: { short: '3PM', full: '3-Pointers Made' },
    THREE_POINTERS_ATTEMPTED: { short: '3PA', full: '3-Pointers Attempted' },
    FREE_THROWS_MADE: { short: 'FTM', full: 'Free Throws Made' },
    FREE_THROWS_ATTEMPTED: { short: 'FTA', full: 'Free Throws Attempted' },
    TURNOVERS: { short: 'TO', full: 'Turnovers' },
    YELLOW_CARDS: { short: 'YC', full: 'Yellow Cards' },
    RED_CARDS: { short: 'RC', full: 'Red Cards' }
};

const SINGULAR_STAT_WORDS = {
    GOALS: ['Goal', 'Goals'],
    SHOTS: ['Shot', 'Shots'],
    SHOTS_ON_TARGET: ['Shot on Target', 'Shots on Target'],
    ASSISTS: ['Assist', 'Assists'],
    SAVES: ['Save', 'Saves'],
    POINTS: ['Point', 'Points'],
    REBOUNDS: ['Rebound', 'Rebounds'],
    STEALS: ['Steal', 'Steals'],
    BLOCKS: ['Block', 'Blocks'],
    FOULS: ['Foul', 'Fouls'],
    TURNOVERS: ['Turnover', 'Turnovers'],
    HITS: ['Hit', 'Hits'],
    RUNS: ['Run', 'Runs'],
    STRIKEOUTS: ['Strikeout', 'Strikeouts'],
    WALKS: ['Walk', 'Walks'],
    ACES: ['Ace', 'Aces'],
    KILLS: ['Kill', 'Kills'],
    DIGS: ['Dig', 'Digs']
};

export function toDateSafe(value) {
    if (!value) return null;
    if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
    if (typeof value.toDate === 'function') {
        const d = value.toDate();
        return d instanceof Date && !Number.isNaN(d.getTime()) ? d : null;
    }
    if (typeof value.seconds === 'number') {
        const d = new Date(value.seconds * 1000);
        return Number.isNaN(d.getTime()) ? null : d;
    }
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d;
}

export function getInitials(name, fallback = 'AP') {
    const cleaned = String(name || '').trim();
    if (!cleaned) return fallback;
    const parts = cleaned.split(/\s+/).filter(Boolean);
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return `${parts[0][0] || ''}${parts[parts.length - 1][0] || ''}`.toUpperCase();
}

export function renderAvatarMarkup({
    photoUrl = '',
    name = '',
    sizeClass = 'w-10 h-10',
    roundedClass = 'rounded-full',
    fallbackClass = 'bg-gradient-to-br from-primary-100 to-primary-200 text-primary-700',
    textSizeClass = 'text-sm',
    ringClass = 'border border-gray-200',
    eager = false
} = {}) {
    const safeName = escapeHtml(name || '');
    const safeUrl = String(photoUrl || '').trim();
    if (safeUrl) {
        return `<span class="inline-flex ${sizeClass} ${roundedClass} bg-gray-100 overflow-hidden ${ringClass} flex-shrink-0"><img ${eager ? '' : 'loading="lazy" '}decoding="async" src="${escapeHtml(safeUrl)}" alt="${safeName}" class="w-full h-full object-cover"></span>`;
    }
    return `<span class="inline-flex ${sizeClass} ${roundedClass} ${fallbackClass} ${ringClass} items-center justify-center font-bold ${textSizeClass} flex-shrink-0" aria-hidden="true">${escapeHtml(getInitials(name, '?'))}</span>`;
}

export function formatStatColumnHeader(key, customLabel = '') {
    const rawKey = String(key || '').trim();
    const rawLabel = String(customLabel || '').trim();
    const normalizedKey = rawKey.toUpperCase().replace(/[\s-]+/g, '_');
    const normalizedLabel = rawLabel.toUpperCase().replace(/[\s-]+/g, '_');

    const mapped = SHORT_STAT_LABELS[normalizedKey] || SHORT_STAT_LABELS[normalizedLabel];
    if (mapped && (!rawLabel || normalizedLabel === normalizedKey)) {
        return mapped;
    }

    const base = rawLabel || rawKey;
    if (base.includes('_')) {
        const pretty = base
            .toLowerCase()
            .split('_')
            .filter(Boolean)
            .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
            .join(' ');
        return { short: pretty, full: pretty };
    }
    return { short: base, full: base };
}

export function formatStatLabelForCount(key, count, customLabel = '') {
    const normalized = String(key || '').trim().toUpperCase().replace(/[\s-]+/g, '_');
    const numeric = Number(count);
    const isSingular = Number.isFinite(numeric) && Math.abs(numeric) === 1;
    if (SINGULAR_STAT_WORDS[normalized]) {
        return isSingular ? SINGULAR_STAT_WORDS[normalized][0] : SINGULAR_STAT_WORDS[normalized][1];
    }
    const header = formatStatColumnHeader(key, customLabel);
    const label = header.full || header.short;
    if (isSingular && label.length > 3 && /s$/i.test(label) && !/ss$/i.test(label)) {
        return label.slice(0, -1);
    }
    return label;
}

export function getScoringUnitForSport(sport = '') {
    const s = String(sport || '').trim().toLowerCase();
    if (s.includes('baseball') || s.includes('softball') || s.includes('diamond')) {
        return { plural: 'Runs', singular: 'Run', shortFor: 'RF', shortAgainst: 'RA' };
    }
    if (s.includes('soccer') || s.includes('hockey') || s.includes('lacrosse') || s.includes('futsal')) {
        return { plural: 'Goals', singular: 'Goal', shortFor: 'GF', shortAgainst: 'GA' };
    }
    return { plural: 'Points', singular: 'Point', shortFor: 'PF', shortAgainst: 'PA' };
}

export function cleanPlayByPlayText(text = '') {
    return String(text || '').replace(/(^|\s)#-\s+/g, '$1');
}

export function filterMeaningfulOpponentPlayers(opponentPlayers = [], statKeys = []) {
    const list = Array.isArray(opponentPlayers) ? opponentPlayers : [];
    if (list.length <= 1) return list;

    const hasNonZero = (player) => {
        const stats = player?.stats || {};
        const keys = statKeys.length ? statKeys : Object.keys(stats);
        return keys.some((key) => Number(stats[key]) > 0);
    };

    const isGenericPlaceholder = (player) => {
        const name = String(player?.name || '').trim().toLowerCase();
        const num = String(player?.number || '').trim();
        return (!name || name === 'opponent player') && (!num || num === '-');
    };

    const filtered = list.filter((player) => hasNonZero(player) || !isGenericPlaceholder(player));
    return filtered.length > 0 ? filtered : list.slice(0, 1);
}

export function filterRecentAndUpcomingScheduleEvents(events = [], {
    cutoff = new Date(Date.now() - 3 * 60 * 60 * 1000),
    recentLimit = 3
} = {}) {
    const safeEvents = Array.isArray(events) ? events : [];
    const completedGames = safeEvents
        .filter((event) => (
            event
            && event.type === 'db'
            && !event.isPractice
            && !event.isCancelled
            && event.status === 'completed'
        ))
        .sort((a, b) => (toDateSafe(b.date)?.getTime() || 0) - (toDateSafe(a.date)?.getTime() || 0))
        .slice(0, recentLimit);

    const completedIds = new Set(completedGames.map((event) => event.id || event.gameId).filter(Boolean));

    const upcomingEvents = safeEvents
        .filter((event) => {
            if (!event || event.isCancelled || event.status === 'completed') return false;
            const d = toDateSafe(event.date);
            if (!d || d < cutoff) return false;
            const id = event.id || event.gameId;
            if (id && completedIds.has(id)) return false;
            return true;
        })
        .sort((a, b) => (toDateSafe(a.date)?.getTime() || 0) - (toDateSafe(b.date)?.getTime() || 0));

    return {
        completedGames,
        upcomingEvents,
        combined: [...completedGames, ...upcomingEvents]
    };
}

export function resolveGameScoresForTeam(game = {}) {
    const normalizedGame = game && game.isHome === undefined
        && (game.isAway === true || String(game.homeAway || '').toLowerCase() === 'away')
        ? { ...game, isHome: false }
        : game;
    const pair = getTeamScorePair(normalizedGame || {});
    const rawTeam = Number(pair?.teamScore);
    const rawOpponent = Number(pair?.opponentScore);
    const teamScore = Number.isFinite(rawTeam) ? rawTeam : 0;
    const opponentScore = Number.isFinite(rawOpponent) ? rawOpponent : 0;
    const result = teamScore > opponentScore ? 'W' : teamScore < opponentScore ? 'L' : 'T';
    return { teamScore, opponentScore, result };
}

export function renderTeamPerformanceGraphs({
    games = [],
    sport = '',
    teamName = 'Team',
    teamId = '',
    seasonLabel = ''
} = {}) {
    const selectedSeason = String(seasonLabel || '').trim();
    const completed = (Array.isArray(games) ? games : [])
        .filter((g) => (
            g
            && !g.isPractice
            && g.isCancelled !== true
            && isCompletedGame(g)
            && gameCountsTowardSeasonRecord(g)
            && (!selectedSeason || inferSeasonLabelFromGame(g) === selectedSeason)
        ))
        .map((g) => {
            const date = toDateSafe(g.date);
            const scores = resolveGameScoresForTeam(g);
            return {
                id: g.id || g.gameId || '',
                opponent: g.opponent || 'Opponent',
                date,
                ...scores
            };
        })
        .filter((g) => g.date)
        .sort((a, b) => a.date - b.date);

    if (completed.length === 0) {
        return '';
    }

    const unit = getScoringUnitForSport(sport);
    const wins = completed.filter((g) => g.result === 'W').length;
    const losses = completed.filter((g) => g.result === 'L').length;
    const ties = completed.filter((g) => g.result === 'T').length;
    const total = completed.length;

    const totalFor = completed.reduce((sum, g) => sum + g.teamScore, 0);
    const totalAgainst = completed.reduce((sum, g) => sum + g.opponentScore, 0);
    const avgFor = (totalFor / total).toFixed(1);
    const avgAgainst = (totalAgainst / total).toFixed(1);
    const avgDiffNum = (totalFor - totalAgainst) / total;
    const avgDiff = `${avgDiffNum >= 0 ? '+' : ''}${avgDiffNum.toFixed(1)}`;

    const recentForm = completed.slice(-5);
    const chartGames = completed.slice(-10);
    const maxVal = Math.max(...chartGames.flatMap((g) => [g.teamScore, g.opponentScore]), 4);

    const svgW = Math.max(520, chartGames.length * 64);
    const svgH = 212;
    const padL = 34;
    const padR = 14;
    const padT = 22;
    const padB = 38;
    const chartH = svgH - padT - padB;
    const slotW = (svgW - padL - padR) / chartGames.length;
    const ticks = [0, Math.round(maxVal / 2), maxVal];

    const gridSvg = ticks.map((tick) => {
        const y = padT + chartH - (tick / maxVal) * chartH;
        return `
            <line x1="${padL}" y1="${y.toFixed(1)}" x2="${svgW - padR}" y2="${y.toFixed(1)}" stroke="#e5e7eb" stroke-dasharray="3 3" />
            <text x="${padL - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end" fill="#6b7280" font-size="11">${tick}</text>
        `;
    }).join('');

    const barsSvg = chartGames.map((g, index) => {
        const cx = padL + index * slotW + slotW / 2;
        const barW = Math.min(18, Math.max(10, slotW * 0.28));
        const hFor = g.teamScore > 0 ? Math.max(4, (g.teamScore / maxVal) * chartH) : 2;
        const hAgainst = g.opponentScore > 0 ? Math.max(4, (g.opponentScore / maxVal) * chartH) : 2;
        const yFor = padT + chartH - hFor;
        const yAgainst = padT + chartH - hAgainst;
        const dotColor = g.result === 'W' ? '#10b981' : g.result === 'L' ? '#f43f5e' : '#94a3b8';
        const shortDate = g.date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
        const gameHref = g.id && teamId ? `game.html#teamId=${encodeURIComponent(teamId)}&gameId=${encodeURIComponent(g.id)}` : '';
        const titleText = `${shortDate} vs. ${g.opponent}: ${g.teamScore}-${g.opponentScore} (${g.result})`;

        const inner = `
            <title>${escapeHtml(titleText)}</title>
            <circle cx="${cx.toFixed(1)}" cy="${(padT - 10).toFixed(1)}" r="4" fill="${dotColor}" />
            <rect x="${(cx - barW - 1.5).toFixed(1)}" y="${yFor.toFixed(1)}" width="${barW.toFixed(1)}" height="${hFor.toFixed(1)}" rx="3" fill="#4f46e5" />
            <rect x="${(cx + 1.5).toFixed(1)}" y="${yAgainst.toFixed(1)}" width="${barW.toFixed(1)}" height="${hAgainst.toFixed(1)}" rx="3" fill="#cbd5e1" />
            <text x="${cx.toFixed(1)}" y="${(svgH - 18).toFixed(1)}" text-anchor="middle" fill="#374151" font-size="11" font-weight="600">${escapeHtml(shortDate)}</text>
            <text x="${cx.toFixed(1)}" y="${(svgH - 4).toFixed(1)}" text-anchor="middle" fill="#6b7280" font-size="10">${g.teamScore}-${g.opponentScore}</text>
        `;
        return gameHref
            ? `<a href="${gameHref}" class="hover:opacity-80 transition-opacity">${inner}</a>`
            : `<g>${inner}</g>`;
    }).join('');

    const circumference = 2 * Math.PI * 42;
    const winLen = (wins / total) * circumference;
    const lossLen = (losses / total) * circumference;
    const tieLen = (ties / total) * circumference;

    return `
        <div class="grid grid-cols-1 lg:grid-cols-3 gap-6">
            <div class="lg:col-span-2 bg-white rounded-2xl border border-gray-200 p-5 md:p-6 ap-card-shadow">
                <div class="flex flex-wrap items-center justify-between gap-3 mb-4">
                    <div>
                        <p class="ap-eyebrow text-xs font-bold text-primary-600">Season Trend</p>
                        <h3 class="text-lg md:text-xl font-bold text-gray-900 mt-0.5">${escapeHtml(unit.plural)} For vs. Against</h3>
                        <p class="text-xs text-gray-500 mt-0.5">Last ${chartGames.length} completed game${chartGames.length === 1 ? '' : 's'} — click any game bar to open its report.</p>
                    </div>
                    <div class="flex items-center gap-4 text-xs font-semibold text-gray-600">
                        <span class="inline-flex items-center gap-1.5"><span class="w-2.5 h-2.5 rounded-sm bg-primary-600"></span>${escapeHtml(teamName)}</span>
                        <span class="inline-flex items-center gap-1.5"><span class="w-2.5 h-2.5 rounded-sm bg-slate-300"></span>Opponent</span>
                    </div>
                </div>
                <div class="w-full overflow-x-auto">
                    <svg viewBox="0 0 ${svgW} ${svgH}" class="w-full min-w-[440px] h-auto" role="img" aria-label="${escapeHtml(teamName)} ${escapeHtml(unit.plural)} for versus against chart">
                        ${gridSvg}
                        ${barsSvg}
                    </svg>
                </div>
            </div>

            <div class="bg-white rounded-2xl border border-gray-200 p-5 md:p-6 ap-card-shadow flex flex-col justify-between">
                <div>
                    <p class="ap-eyebrow text-xs font-bold text-primary-600">Results Split</p>
                    <h3 class="text-lg md:text-xl font-bold text-gray-900 mt-0.5">Season Breakdown</h3>
                    <div class="my-4 flex items-center justify-center gap-6">
                        <svg viewBox="0 0 112 112" class="w-28 h-28 flex-shrink-0" role="img" aria-label="${wins} wins, ${losses} losses, ${ties} ties">
                            <circle cx="56" cy="56" r="42" fill="none" stroke="#f3f4f6" stroke-width="13" />
                            ${losses > 0 ? `<circle cx="56" cy="56" r="42" fill="none" stroke="#f43f5e" stroke-width="13" stroke-dasharray="${lossLen.toFixed(1)} ${circumference.toFixed(1)}" stroke-dashoffset="0" transform="rotate(-90 56 56)" />` : ''}
                            ${wins > 0 ? `<circle cx="56" cy="56" r="42" fill="none" stroke="#10b981" stroke-width="13" stroke-dasharray="${winLen.toFixed(1)} ${circumference.toFixed(1)}" stroke-dashoffset="${(-lossLen).toFixed(1)}" transform="rotate(-90 56 56)" />` : ''}
                            ${ties > 0 ? `<circle cx="56" cy="56" r="42" fill="none" stroke="#94a3b8" stroke-width="13" stroke-dasharray="${tieLen.toFixed(1)} ${circumference.toFixed(1)}" stroke-dashoffset="${(-(lossLen + winLen)).toFixed(1)}" transform="rotate(-90 56 56)" />` : ''}
                            <text x="56" y="53" text-anchor="middle" fill="#111827" font-size="18" font-weight="800">${total}</text>
                            <text x="56" y="69" text-anchor="middle" fill="#6b7280" font-size="11" font-weight="600">Games</text>
                        </svg>
                        <div class="space-y-1.5 text-xs">
                            <div class="flex items-center gap-2"><span class="w-2.5 h-2.5 rounded-full bg-emerald-500"></span><span class="text-gray-600 w-12">Wins</span><strong class="text-gray-900 font-mono">${wins}</strong></div>
                            <div class="flex items-center gap-2"><span class="w-2.5 h-2.5 rounded-full bg-rose-500"></span><span class="text-gray-600 w-12">Losses</span><strong class="text-gray-900 font-mono">${losses}</strong></div>
                            ${ties > 0 ? `<div class="flex items-center gap-2"><span class="w-2.5 h-2.5 rounded-full bg-slate-400"></span><span class="text-gray-600 w-12">Ties</span><strong class="text-gray-900 font-mono">${ties}</strong></div>` : ''}
                        </div>
                    </div>

                    <div class="mt-3">
                        <div class="text-xs font-semibold uppercase tracking-wider text-gray-500 mb-2">Recent Form</div>
                        <div class="flex items-center gap-1.5">
                            ${recentForm.map((g) => {
                                const cls = g.result === 'W'
                                    ? 'bg-emerald-100 text-emerald-800 border-emerald-200'
                                    : g.result === 'L'
                                        ? 'bg-rose-100 text-rose-800 border-rose-200'
                                        : 'bg-gray-100 text-gray-700 border-gray-200';
                                return `<span title="${escapeHtml(`vs. ${g.opponent} (${g.teamScore}-${g.opponentScore})`)}" class="flex-1 h-8 rounded-lg border ${cls} flex items-center justify-center text-xs font-bold">${g.result}</span>`;
                            }).join('')}
                        </div>
                    </div>
                </div>

                <div class="grid grid-cols-3 gap-2 pt-4 mt-4 border-t border-gray-100 text-center">
                    <div class="p-2 rounded-xl bg-primary-50/70">
                        <div class="text-lg font-extrabold text-primary-700 font-mono">${avgFor}</div>
                        <div class="text-[11px] text-gray-600 font-medium">${escapeHtml(unit.shortFor)} / gm</div>
                    </div>
                    <div class="p-2 rounded-xl bg-gray-50">
                        <div class="text-lg font-extrabold text-gray-800 font-mono">${avgAgainst}</div>
                        <div class="text-[11px] text-gray-600 font-medium">${escapeHtml(unit.shortAgainst)} / gm</div>
                    </div>
                    <div class="p-2 rounded-xl ${avgDiffNum >= 0 ? 'bg-emerald-50/70' : 'bg-rose-50/70'}">
                        <div class="text-lg font-extrabold ${avgDiffNum >= 0 ? 'text-emerald-700' : 'text-rose-700'} font-mono">${avgDiff}</div>
                        <div class="text-[11px] text-gray-600 font-medium">Avg Diff</div>
                    </div>
                </div>
            </div>
        </div>
    `;
}

const BASKETBALL_PERIODS = ['Q1', 'Q2', 'Q3', 'Q4', 'OT'];
const BASKETBALL_POINTS_KEYS = ['PTS', 'POINTS', 'GOALS'];
const BASKETBALL_STAT_KEYS = ['REB', 'AST', 'STL', 'BLK', 'TO', 'PF', 'FOULS', 'FGM', 'FGA'];
const normalizePeriodStat = value => typeof value === 'string' ? value.trim().toUpperCase() : '';

function readPeriodInteger(value, pattern) {
    const number = typeof value === 'string' && pattern.test(value.trim()) ? Number(value) : value;
    return Number.isSafeInteger(number) ? number : NaN;
}

function periodTimestampMs(value) {
    if (typeof value === 'number') return value;
    if (!value || typeof value !== 'object') return NaN;
    if (typeof value.toMillis === 'function') return value.toMillis();
    if (value instanceof Date) return value.getTime();
    const nanos = value.nanoseconds ?? 0;
    if (!Number.isSafeInteger(value.seconds) || !Number.isInteger(nanos) || nanos < 0 || nanos >= 1e9) return NaN;
    return value.seconds * 1000 + nanos / 1e6;
}

function getBasketballPeriodScores(events, { configId, config, teamFinal, opponentFinal }) {
    const finals = [teamFinal, opponentFinal].map(value => readPeriodInteger(value, /^\d+$/));
    if (finals.some(value => !Number.isSafeInteger(value) || value < 0)) return null;

    const expectedConfigId = String(configId ?? '').trim();
    let scoringKeys = BASKETBALL_POINTS_KEYS;
    let configEditedAt = null;
    let configuredColumns = [];
    if (expectedConfigId) {
        if (String(config?.id ?? '').trim() !== expectedConfigId || !Array.isArray(config.columns)) return null;
        configuredColumns = config.columns.map(normalizePeriodStat).filter(Boolean);
        const configured = normalizePeriodStat(config.scoringColumn);
        const key = configured && configuredColumns.includes(configured)
            ? configured : configuredColumns.find(column => BASKETBALL_POINTS_KEYS.includes(column));
        if (!key) return null;
        scoringKeys = [key];
        // Config IDs are mutable; a later edit cannot identify the historical scoring key.
        if (Object.hasOwn(config, 'updatedAt')) {
            configEditedAt = periodTimestampMs(config.updatedAt);
            if (!Number.isFinite(configEditedAt)) return null;
        }
    }

    // Only interpret signed stat lines, not matching words buried in notes or names.
    const knownKeys = new Set([...BASKETBALL_POINTS_KEYS, ...BASKETBALL_STAT_KEYS, ...configuredColumns]);
    const statPatterns = new Map();
    const parseStatText = (text, explicitKey) => {
        if (!statPatterns.has(explicitKey)) {
            const keys = [...new Set([...knownKeys, explicitKey].filter(Boolean))];
            const pattern = keys.map(key => key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
            statPatterns.set(explicitKey, new RegExp(
                `^(?:\\(opp\\)\\s*|Opp\\s+.+?\\s+|#\\S*\\s+)?(?:([+-]\\S+?)\\s*(${pattern})|(${pattern})\\s+([+-]\\S+?))$`, 'i'
            ));
        }
        const match = statPatterns.get(explicitKey).exec(text);
        return match && { key: normalizePeriodStat(match[2] || match[3]), delta: readPeriodInteger(match[1] || match[4], /^[+-]\d+$/) };
    };

    const sums = BASKETBALL_PERIODS.map(() => [0, 0]);
    const evidencedPeriods = new Set();
    let scored = false;
    for (const event of events) {
        const period = normalizePeriodStat(event?.period);
        const index = BASKETBALL_PERIODS.indexOf(period);
        const type = normalizePeriodStat(event?.type);
        const explicitKey = normalizePeriodStat(event?.statKey);
        const typeKey = knownKeys.has(type) ? type : '';
        const texts = [event?.text, event?.message].filter(text => typeof text === 'string').map(text => text.trim());
        const parsedTexts = texts.flatMap(text => {
            const stat = parseStatText(text, explicitKey);
            return stat ? [{ ...stat, opponent: /^(?:\(opp\)|Opp\s)/i.test(text) }] : [];
        });
        const key = explicitKey || typeKey || parsedTexts[0]?.key;
        if (type === 'STAT' && !key) return null;
        if (configEditedAt !== null && key) {
            const timestamp = periodTimestampMs(event.timestamp);
            if (!Number.isFinite(timestamp) || timestamp <= configEditedAt) return null;
        }
        const delta = event?.value == null ? parsedTexts[0]?.delta : readPeriodInteger(event.value, /^[+-]?\d+$/);
        if (!scoringKeys.includes(key)) {
            const validNonScoringStat = key && Number.isSafeInteger(delta) && delta !== 0
                && (event.value != null || parsedTexts.every(stat => stat.key === key && stat.delta === delta));
            const transition = texts.some(text => /^Period changed:\s*(Q[1-4]|OT)\s*→\s*(Q[1-4]|OT)$/i.exec(text)?.[2]?.toUpperCase() === period);
            if (index >= 0 && (validNonScoringStat || transition)) evidencedPeriods.add(period);
            continue;
        }
        if (index < 0 || (explicitKey && typeKey && explicitKey !== typeKey)) return null;
        if (!Number.isSafeInteger(delta) || !delta || parsedTexts.some(stat => stat.key !== key || stat.delta !== delta)) return null;

        const sides = [];
        if (event.isOpponent != null) {
            if (typeof event.isOpponent !== 'boolean') return null;
            sides.push(event.isOpponent);
        }
        if (event.side != null) {
            const side = normalizePeriodStat(event.side);
            if (side !== 'TEAM' && side !== 'OPPONENT') return null;
            sides.push(side === 'OPPONENT');
        }
        const legacySides = parsedTexts.map(stat => stat.opponent);
        if (sides.length) {
            if (texts.some(text => /^\(opp\)(?=\s|$)/i.test(text)) || legacySides.includes(true)) sides.push(true);
        } else {
            sides.push(...legacySides);
        }
        if (!sides.length || sides.some(side => side !== sides[0])) return null;

        const sideIndex = sides[0] ? 1 : 0;
        sums[index][sideIndex] += delta;
        if (!Number.isSafeInteger(sums[index][sideIndex])) return null;
        evidencedPeriods.add(period);
        scored = true;
    }
    if (!scored || BASKETBALL_PERIODS.slice(0, 4).some(period => !evidencedPeriods.has(period))) return null;
    if (finals.some((total, side) => sums.some(pair => pair[side] < 0)
        || sums.reduce((sum, pair) => sum + pair[side], 0) !== total)) return null;

    const periods = BASKETBALL_PERIODS.filter(period => evidencedPeriods.has(period));
    return { periods, rows: finals.map((total, side) => [...sums.slice(0, periods.length).map(pair => pair[side]), total]) };
}

function renderBasketballPeriodScores(events, options) {
    const scores = options && getBasketballPeriodScores(events, options);
    if (!scores) return '';
    const headers = [...scores.periods, 'Total'].map(label =>
        `<th scope="col" class="px-2 py-2 text-right">${label}</th>`).join('');
    const rows = scores.rows.map((cells, side) => `
        <tr class="border-t border-gray-200">
            <th scope="row" class="px-2 py-2 text-left break-words">${escapeHtml(side ? options.opponentName : options.teamName)}</th>
            ${cells.map((score, column) => `<td class="px-2 py-2 text-right tabular-nums ${column === cells.length - 1 ? 'font-bold' : ''}">${score}</td>`).join('')}
        </tr>`).join('');
    return `
        <div role="region" aria-label="Scoring by period" tabindex="0"
            class="min-w-0 overflow-x-auto rounded-2xl border border-gray-200 bg-white p-3 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary-600">
            <table class="w-full table-fixed text-sm text-gray-900" style="min-width: 18rem">
                <caption class="pb-2 text-left text-lg font-bold">Scoring by period</caption>
                <thead><tr><th scope="col" class="w-1/3 px-2 py-2 text-left">Team</th>${headers}</tr></thead>
                <tbody>${rows}</tbody>
            </table>
        </div>`;
}

export function renderGameVisualsMarkup({
    teamName = 'Team',
    opponentName = 'Opponent',
    teamScore = 0,
    opponentScore = 0,
    statsMap = {},
    statKeys = [],
    statLabels = {},
    events = [],
    periodScoring = null
} = {}) {
    const periodTable = renderBasketballPeriodScores(Array.isArray(events) ? events : [], periodScoring);
    const totals = [];
    (Array.isArray(statKeys) ? statKeys : []).forEach((key) => {
        let sum = 0;
        Object.values(statsMap || {}).forEach((playerStats) => {
            const val = Number(playerStats?.[key]);
            if (Number.isFinite(val) && val > 0) sum += val;
        });
        if (sum > 0) {
            const header = formatStatColumnHeader(key, statLabels?.[key] || '');
            totals.push({ key, label: header.full || header.short, value: sum });
        }
    });
    totals.sort((a, b) => b.value - a.value);

    // Build scoring progression points from play-by-play events when available
    const scoringPoints = [{ step: 0, team: 0, opp: 0, label: 'Start' }];
    let runningTeam = 0;
    let runningOpp = 0;
    const isScoringEvent = (ev) => {
        const key = String(ev?.statKey || ev?.type || '').toLowerCase();
        const text = String(ev?.text || ev?.message || '').toLowerCase();
        if (key === 'goals' || key === 'goal' || key === 'pts' || key === 'points' || key === 'runs' || key === 'run') return true;
        return /[+-]\d+\s*(goal|goals|pts|points|run|runs)\b/i.test(text);
    };
    const extractDelta = (ev) => {
        if (ev?.value != null && ev.value !== '' && Number.isFinite(Number(ev.value)) && Number(ev.value) !== 0) {
            return Number(ev.value);
        }
        const text = String(ev?.text || ev?.message || '');
        const match = text.match(/([+-]\d+)\s*(?:goal|goals|pts|points|run|runs)\b/i)
            || text.match(/([+-]\d+)/);
        return match ? Number(match[1]) : 1;
    };

    (Array.isArray(events) ? events : []).forEach((ev) => {
        if (!isScoringEvent(ev)) return;
        const delta = extractDelta(ev);
        const isOpp = ev?.isOpponent === true
            || String(ev?.side || '').toLowerCase() === 'opponent'
            || /\(opp\)/i.test(String(ev?.text || ev?.message || ''));
        if (isOpp) runningOpp = Math.max(0, runningOpp + delta);
        else runningTeam = Math.max(0, runningTeam + delta);
        scoringPoints.push({
            step: scoringPoints.length,
            team: runningTeam,
            opp: runningOpp,
            label: ev?.period || ''
        });
    });

    const hasTimeline = scoringPoints.length >= 2;
    if (!hasTimeline && totals.length === 0 && !periodTable) return '';

    const hasAuthoritativeTeamScore = teamScore != null && teamScore !== '' && Number.isFinite(Number(teamScore));
    const hasAuthoritativeOppScore = opponentScore != null && opponentScore !== '' && Number.isFinite(Number(opponentScore));
    const finalTeam = hasAuthoritativeTeamScore ? Math.max(0, Number(teamScore)) : runningTeam;
    const finalOpp = hasAuthoritativeOppScore ? Math.max(0, Number(opponentScore)) : runningOpp;
    if (hasTimeline && (runningTeam !== finalTeam || runningOpp !== finalOpp)) {
        scoringPoints.push({ step: scoringPoints.length, team: finalTeam, opp: finalOpp, label: 'Final' });
    }

    let leftCard = '';
    if (hasTimeline) {
        const maxScore = Math.max(
            ...scoringPoints.flatMap((p) => [p.team, p.opp]),
            finalTeam,
            finalOpp,
            4
        );
        const w = 480;
        const h = 185;
        const padL = 32;
        const padR = 16;
        const padT = 16;
        const padB = 28;
        const cw = w - padL - padR;
        const ch = h - padT - padB;
        const maxStep = Math.max(scoringPoints.length - 1, 1);
        const x = (s) => padL + (s / maxStep) * cw;
        const y = (v) => padT + ch - (v / maxScore) * ch;
        const buildPath = (field) => scoringPoints
            .map((p, i) => `${i === 0 ? 'M' : 'L'} ${x(p.step).toFixed(1)} ${y(p[field]).toFixed(1)}`)
            .join(' ');
        const ticks = [0, Math.round(maxScore / 2), maxScore];

        leftCard = `
            <div class="bg-white rounded-2xl border border-gray-200 p-5 md:p-6 ap-card-shadow">
                <div class="flex flex-wrap items-center justify-between gap-2 mb-4">
                    <div>
                        <p class="ap-eyebrow text-xs font-bold text-primary-600">Game Flow</p>
                        <h3 class="text-lg font-bold text-gray-900 mt-0.5">Scoring Progression</h3>
                    </div>
                    <div class="flex items-center gap-3 text-xs font-semibold text-gray-600">
                        <span class="inline-flex items-center gap-1.5"><span class="w-2.5 h-2.5 rounded-full bg-primary-600"></span>${escapeHtml(teamName)} (${finalTeam})</span>
                        <span class="inline-flex items-center gap-1.5"><span class="w-2.5 h-2.5 rounded-full bg-rose-500"></span>${escapeHtml(opponentName)} (${finalOpp})</span>
                    </div>
                </div>
                <div class="w-full overflow-x-auto">
                    <svg viewBox="0 0 ${w} ${h}" class="w-full min-w-[320px] h-auto" role="img" aria-label="Scoring progression chart">
                        ${ticks.map((t) => `
                            <line x1="${padL}" y1="${y(t).toFixed(1)}" x2="${w - padR}" y2="${y(t).toFixed(1)}" stroke="#e5e7eb" stroke-dasharray="3 3" />
                            <text x="${padL - 8}" y="${(y(t) + 4).toFixed(1)}" text-anchor="end" fill="#6b7280" font-size="11">${t}</text>
                        `).join('')}
                        <path d="${buildPath('opp')}" fill="none" stroke="#f43f5e" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" />
                        <path d="${buildPath('team')}" fill="none" stroke="#4f46e5" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" />
                        <text x="${padL}" y="${h - 8}" fill="#6b7280" font-size="11">Start</text>
                        <text x="${w - padR}" y="${h - 8}" text-anchor="end" fill="#6b7280" font-size="11">Final</text>
                    </svg>
                </div>
            </div>
        `;
    }

    let rightCard = '';
    if (totals.length > 0) {
        const topTotals = totals.slice(0, 5);
        const maxTotal = Math.max(...topTotals.map((t) => t.value), 1);
        rightCard = `
            <div class="bg-white rounded-2xl border border-gray-200 p-5 md:p-6 ap-card-shadow">
                <p class="ap-eyebrow text-xs font-bold text-primary-600">Team Output</p>
                <h3 class="text-lg font-bold text-gray-900 mt-0.5 mb-4">${escapeHtml(teamName)} Key Totals</h3>
                <div class="space-y-3.5">
                    ${topTotals.map((item, idx) => {
                        const pct = Math.max(8, Math.round((item.value / maxTotal) * 100));
                        const barColor = idx === 0 ? 'from-primary-500 to-primary-700' : idx === 1 ? 'from-sky-500 to-primary-500' : 'from-emerald-400 to-emerald-600';
                        return `
                            <div>
                                <div class="flex justify-between items-center text-xs font-semibold mb-1.5">
                                    <span class="text-gray-700">${escapeHtml(item.label)}</span>
                                    <span class="text-primary-700 font-mono font-bold">${item.value}</span>
                                </div>
                                <div class="w-full h-2.5 bg-gray-100 rounded-full overflow-hidden">
                                    <div class="h-full rounded-full bg-gradient-to-r ${barColor}" style="width: ${pct}%"></div>
                                </div>
                            </div>
                        `;
                    }).join('')}
                </div>
            </div>
        `;
    }

    const scoringCards = periodTable ? `<div class="grid min-w-0 grid-cols-1 gap-6">${leftCard}${periodTable}</div>` : leftCard;
    const gridCols = scoringCards && rightCard ? 'grid-cols-1 lg:grid-cols-2' : 'grid-cols-1';
    return `<div class="grid ${gridCols} gap-6">${scoringCards}${rightCard}</div>`;
}

export function renderPlayerTrendChartMarkup({
    perGameStats = [],
    statKeys = [],
    selectedStat = '',
    selectedGameId = '',
    teamId = ''
} = {}) {
    const safeKeys = Array.isArray(statKeys) ? statKeys.filter(Boolean) : [];
    const games = (Array.isArray(perGameStats) ? perGameStats : [])
        .map((g) => ({ ...g, date: toDateSafe(g.date) }))
        .filter((g) => g.date)
        .sort((a, b) => a.date - b.date)
        .slice(-12);

    if (games.length < 2 || safeKeys.length === 0) return '';

    const tabKeys = safeKeys.slice(0, 5);
    const defaultStat = tabKeys.reduce((best, key) => {
        const keyTotal = games.reduce((sum, g) => {
            const raw = Number((g.completeStats || g.stats || {})[key]);
            return sum + (Number.isFinite(raw) ? raw : 0);
        }, 0);
        return keyTotal > best.total ? { key, total: keyTotal } : best;
    }, { key: tabKeys[0], total: -1 }).key;
    const activeStat = safeKeys.includes(selectedStat) ? selectedStat : defaultStat;
    const activeHeader = formatStatColumnHeader(activeStat);
    const values = games.map((g) => {
        const raw = Number((g.completeStats || g.stats || {})[activeStat]);
        return Number.isFinite(raw) ? raw : 0;
    });
    const avg = values.reduce((a, b) => a + b, 0) / values.length;
    const maxVal = Math.max(...values, 2);

    const w = Math.max(540, games.length * 56);
    const h = 198;
    const padL = 32;
    const padR = 16;
    const padT = 22;
    const padB = 34;
    const ch = h - padT - padB;
    const slotW = (w - padL - padR) / games.length;
    const avgY = padT + ch - (avg / maxVal) * ch;

    const bars = games.map((g, i) => {
        const val = values[i];
        const cx = padL + i * slotW + slotW / 2;
        const bw = Math.min(24, Math.max(12, slotW * 0.45));
        const bh = val > 0 ? Math.max(8, (val / maxVal) * ch) : 3;
        const by = padT + ch - bh;
        const isSelected = Boolean(selectedGameId && g.gameId === selectedGameId);
        const fill = isSelected ? '#4f46e5' : (val > 0 ? '#818cf8' : '#e5e7eb');
        const shortDate = g.date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
        const href = g.gameId && teamId ? `game.html#teamId=${encodeURIComponent(teamId)}&gameId=${encodeURIComponent(g.gameId)}` : '';
        const title = `${shortDate} vs. ${g.opponent || 'Opponent'}: ${val} ${activeHeader.full}`;
        const inner = `
            <title>${escapeHtml(title)}</title>
            <rect x="${(cx - bw / 2).toFixed(1)}" y="${by.toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" rx="5" fill="${fill}" />
            ${val > 0 ? `<text x="${cx.toFixed(1)}" y="${(by - 5).toFixed(1)}" text-anchor="middle" fill="${isSelected ? '#4338ca' : '#374151'}" font-size="11" font-weight="700">${val}</text>` : ''}
            <text x="${cx.toFixed(1)}" y="${(h - 10).toFixed(1)}" text-anchor="middle" fill="${isSelected ? '#4338ca' : '#6b7280'}" font-size="11" font-weight="${isSelected ? '700' : '500'}">${escapeHtml(shortDate)}</text>
        `;
        return href ? `<a href="${href}">${inner}</a>` : `<g>${inner}</g>`;
    }).join('');

    return `
        <div class="bg-white rounded-2xl border border-gray-200 p-5 md:p-6 ap-card-shadow">
            <div class="flex flex-wrap items-center justify-between gap-3 mb-4">
                <div>
                    <p class="ap-eyebrow text-xs font-bold text-primary-600">Season Trend</p>
                    <div class="flex flex-wrap items-center gap-2.5 mt-0.5">
                        <h2 class="text-xl font-bold text-gray-900">Game-by-Game Production</h2>
                        <span class="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 border border-emerald-200 px-2.5 py-0.5 text-xs font-bold text-emerald-700">
                            <span class="w-3 border-t-2 border-dashed border-emerald-500" aria-hidden="true"></span>
                            Avg ${avg.toFixed(1)} / gm
                        </span>
                    </div>
                </div>
                <div class="inline-flex flex-wrap rounded-xl border border-gray-200 bg-gray-50 p-1 gap-1" role="tablist">
                    ${tabKeys.map((stat) => {
                        const label = formatStatColumnHeader(stat).short;
                        const active = stat === activeStat;
                        return `<button type="button" data-player-trend-stat="${escapeHtml(stat)}" class="px-3 py-1 rounded-lg text-xs font-semibold transition ${active ? 'bg-white text-primary-700 shadow-sm' : 'text-gray-600 hover:text-gray-900'}">${escapeHtml(label)}</button>`;
                    }).join('')}
                </div>
            </div>
            <div class="w-full overflow-x-auto">
                <svg viewBox="0 0 ${w} ${h}" class="w-full min-w-[440px] h-auto" role="img" aria-label="Game by game ${escapeHtml(activeHeader.full)} trend chart">
                    <line x1="${padL}" y1="${padT + ch}" x2="${w - padR}" y2="${padT + ch}" stroke="#e5e7eb" />
                    <line x1="${padL}" y1="${padT}" x2="${w - padR}" y2="${padT}" stroke="#e5e7eb" stroke-dasharray="3 3" />
                    <text x="${padL - 8}" y="${padT + ch + 4}" text-anchor="end" fill="#6b7280" font-size="11">0</text>
                    <text x="${padL - 8}" y="${padT + 4}" text-anchor="end" fill="#6b7280" font-size="11">${maxVal}</text>
                    ${bars}
                    <line x1="${padL}" y1="${avgY.toFixed(1)}" x2="${w - padR}" y2="${avgY.toFixed(1)}" stroke="#10b981" stroke-width="2" stroke-dasharray="5 4" />
                </svg>
            </div>
            <p class="mt-2 text-xs text-gray-500">Dashed line shows per-game average (${avg.toFixed(1)}) across the last ${games.length} games.${selectedGameId ? ' Darker indigo bar marks the selected game.' : ''}</p>
        </div>
    `;
}
