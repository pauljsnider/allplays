import { createFinishSummaryDraft } from './track-finish-summary.js?v=1';
import { getTeamScorePair } from './season-record.js';
// Mobile-first basketball tracker, now backed by Firebase like track.html.
import { getGameDayTeamContext, getGame, getPlayers, getMyRsvp, collection } from './db.js?v=4433258';
import { db, auth, onAuthStateChanged, getCountFromServer } from './firebase.js?v=4433200';
import { getUrlParams, escapeHtml } from './utils.js?v=443433';
import { checkAuth } from './auth.js?v=4433262';
import { writeBatch, runTransaction, serverTimestamp, doc, setDoc, addDoc } from './firebase.js?v=4433200';
import { getAI, getGenerativeModel, GoogleAIBackend } from './firebase-ai.js?v=1';
import { getApp } from './vendor/firebase-app.js';
import { canApplySubstitution, applySubstitution, canApplySubstitutionQueue, canApplyQueuedSubstitution, resolveFinalScoreForCompletion } from './live-tracker-integrity.js?v=5';
import { resolveFinalScore, resolveSummaryRecipient } from './live-tracker-email.js?v=2';
import { commitStandardTrackerFinishData, resetStandardTrackerData } from './track-finish.js?v=16';
import { getLiveStatsEpoch } from './live-aggregate-stats.js?v=2';
import { createClassicGuard, pendingClassicWrites } from './classic-player-stat-guard.js?v=6';
import { getDocFromServer, getDocsFromServer } from './vendor/firebase-firestore.js';
import { hasScorekeepingTeamAccess } from './team-access.js?v=44339';
import { appendExcludePlayingTimeAiInstruction, filterPlayingTimeStatColumns, isPlayingTimeExcluded } from './playing-time-visibility.js?v=1';

let currentTeamId = null;
let currentGameId = null;
let currentTeam = null;
let currentGame = null;
let currentUser = null;
let currentConfig = null;

let roster = [];
let isFinishing = false;
let allowNavigation = false;

function isCancelledGame(game) {
  const status = String(game?.status || '').toLowerCase();
  return status === 'cancelled' || status === 'canceled';
}

function statDefaults(columns) {
  const stats = { time: 0, fouls: 0 }; // Always track fouls
  columns.forEach(col => {
    stats[col.toLowerCase()] = 0;
  });
  return stats;
}

let subSequence = 0;

const freshState = () => ({
  period: 'Q1',
  clock: 0,
  running: false,
  lastTick: null,
  home: 0,
  away: 0,
  starters: [],
  bench: [],
  onCourt: [],
  stats: {},
  log: [],
  subs: [],
  opp: [],
  pendingOut: null,
  pendingIn: null,
  subQueue: [],
  queueMode: false,
  history: [],
  scoreLogIsComplete: true
});
let state = freshState();

const els = {
  scoreLine: q('#score-line'),
  periodChip: q('#period-chip'),
  clock: q('#clock-mobile'),
  fairness: q('#fairness-mobile'),
  onCourtCount: q('#on-court-count-mobile'),
  startStop: q('#start-stop'),
  undoMini: q('#undo-mini'),
  preTab: q('#pre-game-tab'),
  liveTab: q('#live-tab'),
  oppTab: q('#opponents-tab'),
  finTab: q('#finish-tab'),
  panelLineup: q('#panel-lineup'),
  panelLive: q('#panel-live'),
  panelOpp: q('#panel-opponents'),
  panelFin: q('#panel-finish'),
  starterHelper: q('#starter-helper'),
  lineupStarters: q('#lineup-starters'),
  lineupBench: q('#lineup-bench'),
  livePlayers: q('#live-players'),
  benchToggle: q('#toggle-bench-mobile'),
  benchGrid: q('#bench-mobile'),
  autoFill: q('#auto-fill-mobile'),
  subOpen: q('#sub-open'),
  fullLineSwap: q('#full-line-swap'),
  subModal: q('#sub-modal-mobile'),
  subClose: q('#close-sub-mobile'),
  subOut: q('#sub-out-mobile'),
  subIn: q('#sub-in-mobile'),
  subHint: q('#sub-hint-mobile'),
  subConfirm: q('#confirm-sub-mobile'),
  saveQueueLater: q('#save-queue-later'),
  queueList: q('#queue-list-mobile'),
  queueClear: q('#clear-queue-mobile'),
  queueDisplay: q('#queue-display'),
  queueCount: q('#queue-count'),
  queueQuickApply: q('#queue-quick-apply'),
  queueCountMain: q('#queue-count-main'),
  applyQueueNow: q('#apply-queue-now'),
  modeQuick: q('#mode-quick'),
  modeQueue: q('#mode-queue'),
  subModeTitle: q('#sub-mode-title'),
  oppInput: q('#opp-input-mobile'),
  oppAdd: q('#opp-add-mobile'),
  oppCards: q('#opp-cards-mobile'),
  homeFinal: q('#home-final'),
  awayFinal: q('#away-final'),
  notesFinal: q('#notes-final'),
  finishPeriod: q('#finish-period'),
  finishClock: q('#finish-clock'),
  finishAI: q('#finish-ai'),
  finishEmail: q('#finish-email'),
  finishSave: q('#finish-save'),
  finishSendEmail: q('#finish-send-email'),
  aiSummaryOutput: q('#ai-summary-output'),
  aiSummaryText: q('#ai-summary-text'),
  closeAiSummary: q('#close-ai-summary'),
  emailOutput: q('#email-output'),
  emailText: q('#email-text'),
  closeEmail: q('#close-email'),
  copyEmail: q('#copy-email'),
  copyStatus: q('#copy-status'),
  finishTimeReport: q('#finish-time-report'),
  finishSubs: q('#finish-subs'),
  log: q('#log-mobile'),
  clearLog: q('#clear-log-mobile'),
  clearLineup: q('#clear-lineup-mobile')
};

const finishSummaryDraft = createFinishSummaryDraft(els.notesFinal, q('#update-report-summary'));

function q(sel) { return document.querySelector(sel); }

function setTab(tab) {
  els.panelLineup.classList.toggle('hidden', tab !== 'lineup');
  els.panelLive.classList.toggle('hidden', tab !== 'live');
  els.panelOpp.classList.toggle('hidden', tab !== 'opp');
  els.panelFin.classList.toggle('hidden', tab !== 'finish');

  if (tab === 'finish') {
    els.finishSendEmail.checked = false;
    renderFinish();
  }
}

function renderHeader() {
  els.scoreLine.textContent = `${state.home} — ${state.away}`;
  els.periodChip.textContent = `${state.period} · ${formatClock(state.clock)}`;
  els.clock.textContent = formatClock(state.clock);
}

function renderLineup() {
  els.onCourtCount.textContent = `${state.onCourt.length}/5`;
  els.lineupStarters.innerHTML = state.onCourt.map(id => playerChip(id, true)).join('');
  const bench = state.bench.map(id => playerChip(id, false)).join('');
  els.lineupBench.innerHTML = bench || '<div class="col-span-5 text-[10px] text-slate-500">No bench set</div>';
}

function getInitials(name = '') {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

function avatarHtml(player, sizeClass = 'h-5 w-5', textClass = 'text-[9px]') {
  if (!player) return '';
  const url = player.photoUrl;
  if (url) {
    return `<img src="${escapeHtml(url)}" alt="${escapeHtml(player.name || '')}" class="${sizeClass} rounded-full object-cover border border-white/30">`;
  }
  const initials = getInitials(player.name || '');
  return `<div class="${sizeClass} rounded-full bg-slate text-white flex items-center justify-center ${textClass} font-semibold border border-white/30">${escapeHtml(initials || '#')}</div>`;
}

function playerChip(id, active) {
  const p = roster.find(r => r.id === id);
  const cls = active ? 'bg-teal text-ink' : 'bg-white';
  return `<button class="pill px-2 py-1.5 border border-slate/10 ${cls}" data-player="${id}" data-active="${active}">
    <div class="flex flex-col items-center gap-0.5 leading-none">
      ${avatarHtml(p, 'h-6 w-6', 'text-[10px]')}
      <span class="text-[10px] font-bold">#${escapeHtml(p?.num || '')}</span>
    </div>
  </button>`;
}

function renderLive() {
  const hasStarters = state.onCourt.length > 0;
  if (els.starterHelper) {
    els.starterHelper.classList.toggle('hidden', hasStarters);
  }
  els.livePlayers.innerHTML = state.onCourt.map(id => liveCard(id)).join('') || '<div class="col-span-2 text-xs text-slate-500 text-center py-4">Add starters to begin</div>';
  renderBench(!hasStarters);
}

function liveCard(id) {
  const p = roster.find(r => r.id === id);
  const s = state.stats[id];
  const unknown = !visit.guard.ready && !visit.guard.uncertain;
  const cols = (currentConfig?.columns || []).map(c => c.toUpperCase());
  const row1Cols = cols.slice(0, 3);
  const row2Cols = cols.slice(3, 6);
  const row1Pills = row1Cols.map(col => statPill(col, unknown ? '—' : s[col.toLowerCase()] || 0)).join('');
  const row2Pills = row2Cols.map(col => statPill(col, unknown ? '—' : s[col.toLowerCase()] || 0)).join('');

  // Foul pill with warning colors
  const fouls = unknown ? '—' : s.fouls || 0;
  const foulBgClass = fouls >= 5 ? 'bg-red-600 text-white' : fouls >= 4 ? 'bg-amber-500 text-white' : 'bg-sand';
  const foulWarning = fouls >= 5 ? ' FOULED OUT!' : fouls >= 4 ? ' ⚠️' : '';
  const foulPill = `<div class="${foulBgClass} rounded-lg py-1">FLS <span class="font-display text-sm">${fouls}${foulWarning}</span></div>`;

  const btnHtml = cols.map(col => {
    const key = col.toLowerCase();
    if (isPointsColumn(col)) {
      return `${statBtn(id, key, 2, '+2')} ${statBtn(id, key, 3, '+3')} ${statBtn(id, key, 1, '+1')}`;
    }
    return statBtn(id, key, 1, col);
  }).join(' ');

  return `
    <div class="border border-slate/10 rounded-xl p-2 bg-white space-y-1">
      <div class="flex justify-between items-center">
        <div class="flex items-center gap-1 min-w-0">
          ${avatarHtml(p, 'h-5 w-5', 'text-[9px]')}
          <div class="text-xs font-semibold truncate">#${escapeHtml(p?.num || '')} ${escapeHtml(p?.name || '')}</div>
        </div>
        <div class="text-[10px] text-slate-500">${formatClock(s.time)}</div>
      </div>
      <div class="grid grid-cols-3 gap-1 text-[10px] text-center">
        ${row1Pills}
      </div>
      <div class="grid grid-cols-3 gap-1 text-[10px] text-center">
        ${row2Pills}
      </div>
      <div class="grid grid-cols-3 gap-1 text-[10px] text-center">
        ${foulPill}
      </div>
      <div class="grid grid-cols-3 gap-1 text-[11px] font-semibold">
        ${btnHtml} ${statBtn(id, 'fouls', 1, 'FLS')}
      </div>
    </div>`;
}

function statPill(label, val) {
  return `<div class="bg-sand rounded-lg py-1">${label} <span class="font-display text-sm">${val}</span></div>`;
}

function statBtn(id, key, delta, label) {
  return `<button ${visit.guard.allowed(key) ? '' : 'disabled'} class="stat-btn bg-slate text-white rounded-lg py-1" data-stat="${key}" data-delta="${delta}" data-player="${id}">${label}</button>`;
}

function renderBench(forceShow = false) {
  els.benchGrid.innerHTML = state.bench.map(id => {
    const p = roster.find(r => r.id === id);
    return `<button class="text-xs px-2 py-2 border border-slate/10 rounded-lg bg-white flex items-center gap-2" data-bench="${id}">
      ${avatarHtml(p, 'h-5 w-5', 'text-[9px]')}
      <span class="truncate">#${escapeHtml(p?.num || '')} ${escapeHtml(p?.name || '')}</span>
    </button>`;
  }).join('') || '<div class="col-span-2 text-xs text-slate-500 text-center py-2">No bench</div>';
  if (forceShow) {
    els.benchGrid.classList.remove('hidden');
    els.benchToggle.textContent = 'Hide bench';
  }
}

function renderOpponents() {
  els.oppCards.innerHTML = state.opp.map((o, idx) => {
    const s = o.stats;
    const cols = (currentConfig?.columns || []).map(c => c.toUpperCase());
    const quickCols = cols.slice(0, 2);
    const quickLine = quickCols.map(col => `${col} ${s[col.toLowerCase()] || 0}`).join(' · ');

    // Add fouls to quick stats display
    const fouls = s.fouls || 0;
    const foulBgClass = fouls >= 5 ? 'bg-red-600 text-white' : fouls >= 4 ? 'bg-amber-500 text-white' : '';
    const foulWarning = fouls >= 5 ? ' FOULED OUT!' : fouls >= 4 ? ' ⚠️' : '';
    const foulDisplay = foulBgClass ? `<span class="${foulBgClass} px-1 rounded">FLS ${fouls}${foulWarning}</span>` : `FLS ${fouls}`;
    const quickLineWithFouls = quickLine ? `${quickLine} · ${foulDisplay}` : foulDisplay;

    const oppBtns = cols.map(col => {
      const key = col.toLowerCase();
      if (isPointsColumn(col)) {
        return `${oppBtn(o.id, key, 2, '+2')} ${oppBtn(o.id, key, 3, '+3')} ${oppBtn(o.id, key, 1, '+1')}`;
      }
      return oppBtn(o.id, key, 1, col);
    }).join(' ');

    return `
      <div class="border border-slate/10 rounded-xl p-2 bg-white space-y-1">
        <input data-opp-edit="${escapeHtml(o.id)}" value="${escapeHtml(o.name)}" class="w-full text-xs px-2 py-1 rounded border border-slate/10 font-semibold">
        <div class="text-[11px] text-slate-500">${quickLineWithFouls || 'No stats yet'}</div>
        <div class="grid grid-cols-3 gap-1 text-[11px] font-semibold">
          ${oppBtns} ${oppBtn(o.id, 'fouls', 1, 'FLS')} <button data-opp-del="${o.id}" class="text-[11px] text-red-600">Remove</button>
        </div>
      </div>
    `;
  }).join('') || '<div class="text-xs text-slate-500 text-center py-4">Add opponent players</div>';

  const scope = visit;
  els.oppCards.querySelectorAll('[data-opp-edit]').forEach(inp => {
    inp.addEventListener('change', () => {
      if (!owns(scope) || trackerBusy) return;
      const target = state.opp.find(o => o.id === inp.dataset.oppEdit);
      if (target) target.name = inp.value.trim() || target.name;
    });
  });
  els.oppCards.querySelectorAll('[data-opp-del]').forEach(btn => {
    btn.addEventListener('click', () => {
      if (!owns(scope) || trackerBusy) return;
      state.opp = state.opp.filter(o => o.id !== btn.dataset.oppDel);
      renderOpponents();
    });
  });
  els.oppCards.querySelectorAll('[data-opp-stat]').forEach(btn => {
    btn.addEventListener('click', () => {
      if (!owns(scope) || trackerBusy) return;
      const { opp, stat, delta } = btn.dataset;
      addOppStat(opp, stat, Number(delta));
    });
  });
}

function oppBtn(id, key, delta, label) {
  return `<button class="stat-btn bg-red-600 text-white rounded-lg py-1" data-opp="${id}" data-opp-stat data-stat="${key}" data-delta="${delta}">${label}</button>`;
}

function renderFairness() {
  const times = state.onCourt.map(id => state.stats[id].time);
  if (!times.length || !state.clock) {
    els.fairness.textContent = 'Needs data';
    els.fairness.className = 'pill px-2 py-1 bg-white/10 text-white font-semibold text-xs';
    return;
  }
  const max = Math.max(...times);
  const min = Math.min(...times);
  const spread = max ? (max - min) / max : 0;
  const balanced = spread <= 0.35;
  els.fairness.textContent = balanced ? 'Balanced' : 'Spread wide';
  els.fairness.className = `pill px-2 py-1 font-semibold text-xs ${balanced ? 'bg-white text-ink' : 'bg-accent text-ink'}`;
}

function createSubEntry(outId, inId) {
  subSequence += 1;
  return {
    id: `sub-${Date.now()}-${subSequence}`,
    out: outId,
    in: inId,
    period: state.period,
    clock: formatClock(state.clock)
  };
}

function revertLogEntry(logEntry, target = state, bench) {
  if (!logEntry?.undoData) {
    return true;
  }

  const { type, playerId, statKey, value, isOpponent, outId, inId, subId, benchIndex } = logEntry.undoData;

  if (type === 'stat') {
    if (isOpponent) {
      const opp = target.opp.find(o => o.id === playerId);
      if (opp && opp.stats && opp.stats[statKey] !== undefined) {
        opp.stats[statKey] -= value;
      }
      if (isPointsColumn(statKey)) target.away = safeDecrement(target.away, value);
    } else if (target.stats[playerId] && target.stats[playerId][statKey] !== undefined) {
      target.stats[playerId][statKey] -= value;
      if (isPointsColumn(statKey)) {
        target.home = safeDecrement(target.home, value);
      }
    }

    return true;
  }

  if (type === 'sub') {
    const onCourtIndex = target.onCourt.indexOf(inId);
    const benchPlayerIndex = target.bench.indexOf(outId);
    if (onCourtIndex === -1 || benchPlayerIndex === -1 || target.onCourt.includes(outId)) {
      alert('This substitution can only be removed after newer lineup changes are undone.');
      return false;
    }

    const nextOnCourt = [...target.onCourt];
    nextOnCourt[onCourtIndex] = outId;
    const uniqueOnCourtCount = new Set(nextOnCourt).size;
    if (uniqueOnCourtCount !== nextOnCourt.length) {
      alert('This substitution can only be removed after newer lineup changes are undone.');
      return false;
    }

    const nextBench = target.bench.filter(id => id !== outId);
    // Return before the next remaining bench player, even after an independent swap.
    const following = bench?.slice(bench.indexOf(inId) + 1);
    const next = nextBench.findIndex(id => following?.includes(id));
    nextBench.splice(bench ? (next < 0 ? nextBench.length : next) : benchIndex, 0, inId);

    target.onCourt = nextOnCourt;
    target.bench = nextBench;
    target.subs = target.subs.filter(sub => sub.id !== subId);
    return true;
  }

  return true;
}

function removeLogEntry(index) {
  if (trackerBusy) return;
  if (isNaN(index) || index < 0 || index >= state.log.length) {
    return;
  }

  const logEntry = state.log[index];
  const apply = () => {
    const position = state.log.indexOf(logEntry);
    const play = state.history.find(item => item.entries.includes(logEntry));
    if (position === -1 || !revertLogEntry(logEntry, state, play?.bench)) return;
    state.log.splice(position, 1);
    if (play && logEntry.undoData) {
      play.entries = play.entries.filter(entry => entry !== logEntry);
      if (!play.entries.length) state.history.splice(state.history.indexOf(play), 1);
    }
    renderAll();
  };
  const data = logEntry.undoData;
  if (data?.type === 'stat' && !data.isOpponent) return visit.guard.intent([data.statKey], apply);
  return visit.guard.command(() => state.log.includes(logEntry) && { keys: [], apply });
}

function renderLog() {
  els.log.innerHTML = state.log.slice(0, 40).map((ev, idx) => `
    <div class="flex justify-between items-center border border-slate/10 rounded-lg p-2 bg-white">
      <div class="flex-1">
        <p class="text-xs font-semibold">${escapeHtml(ev.text)}</p>
        <p class="text-[10px] text-slate-500">${escapeHtml(ev.period)} · ${escapeHtml(ev.clock)}</p>
      </div>
      <div class="flex items-center gap-2">
        <span class="text-[10px] text-slate-400">${new Date(ev.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
        <button class="w-5 h-5 flex items-center justify-center rounded-full hover:bg-slate/10 text-slate-400 hover:text-slate-700 transition text-sm" data-remove-log="${idx}" title="Remove event">✕</button>
      </div>
    </div>
  `).join('') || '<div class="text-xs text-slate-500 text-center py-4">No events yet</div>';

  const scope = visit;
  els.log.querySelectorAll('button[data-remove-log]').forEach(btn => {
    btn.addEventListener('click', () => {
      if (!owns(scope) || trackerBusy) return;
      const index = Number(btn.dataset.removeLog);
      removeLogEntry(index);
    });
  });
}

function saveHistory(action, at = visit.guard.mark(), entry) {
  // History owns only the entries of this action, never a copy of another play.
  const play = { action, at, entries: entry ? [entry] : [], bench: entry ? null : [...state.bench] };
  const index = state.history.findIndex(item => item.at > at);
  state.history.splice(index < 0 ? state.history.length : index, 0, play);
  if (state.history.length > 50) state.history.shift();
  return play;
}

function undo() {
  if (trackerBusy) return;
  const input = logInput();
  return visit.guard.command(() => prepareUndo(input));
}

function prepareUndo(input) {
  const prev = state.history.findLast(item => item.at < input.at);
  if (!prev) {
    addLog('Nothing to undo', null, input);
    return;
  }
  const data = prev.entries[0]?.undoData;
  const keys = data?.type === 'stat' && !data.isOpponent ? [data.statKey] : [];
  return { keys, apply() {
    const index = state.history.indexOf(prev);
    if (index < 0) return;
    if (prev.swap) {
      if (prev.swap.some((id, i) => state.bench[i] !== id || state.onCourt[i] !== prev.bench[i])) {
        alert('This substitution can only be removed after newer lineup changes are undone.');
        return;
      }
      state.onCourt.splice(0, prev.swap.length, ...prev.swap);
      state.bench = [...prev.bench.slice(0, prev.swap.length), ...state.bench.slice(prev.swap.length)];
    } else if (prev.bench) {
      // Validate a group in reverse on local arrays; no partial lineup rollback.
      const lineup = { onCourt: state.onCourt, bench: state.bench, subs: state.subs };
      for (const entry of [...prev.entries].reverse()) {
        if (!revertLogEntry(entry, lineup, prev.bench)) return;
      }
      Object.assign(state, lineup);
    } else {
      revertLogEntry(prev.entries[0]);
    }
    state.history.splice(index, 1);
    state.log = state.log.filter(entry => !prev.entries.includes(entry));
    renderAll();
    addLog(`Undid: ${prev.action}`, null, input);
  } };
}

function renderAll() {
  renderHeader();
  renderLineup();
  renderLive();
  renderOpponents();
  renderLog();
  renderFairness();
}

function safeDecrement(currentValue, delta) {
  const base = Number(currentValue || 0);
  const change = Number(delta || 0);
  return Math.max(0, base - change);
}

function logInput() {
  return { at: visit.guard.mark(), ts: Date.now(), period: state.period, clock: formatClock(state.clock) };
}

function addLog(text, undoData = null, input = logInput()) {
  const { at, ...timing } = input;
  const entry = { text, ...timing, undoData };
  visit.guard.insert(state.log, entry, at);
  renderLog();
  return entry;
}

function renderFinish() {
  // Update final scores
  els.homeFinal.value = state.home;
  els.awayFinal.value = state.away;
  els.finishPeriod.textContent = state.period;
  els.finishClock.textContent = formatClock(state.clock);

  // Render playing time snapshot
  const allPlayers = roster.map(r => {
    const time = state.stats[r.id].time;
    const mins = Math.floor(time / 60000);
    const secs = Math.floor((time % 60000) / 1000);
    return {
      num: r.num,
      name: r.name,
      time,
      display: `${mins}:${secs.toString().padStart(2, '0')}`
    };
  }).sort((a, b) => b.time - a.time);

  els.finishTimeReport.innerHTML = allPlayers.map(p => `
    <div class="flex justify-between items-center py-1 border-b border-slate/10">
      <span class="font-medium">#${p.num} ${p.name}</span>
      <span class="font-mono text-slate-600">${p.display}</span>
    </div>
  `).join('');

  // Render substitution history
  if (state.subs.length === 0) {
    els.finishSubs.innerHTML = '<div class="text-slate-500">No substitutions recorded</div>';
  } else {
    els.finishSubs.innerHTML = state.subs.map(s => `
      <div class="flex justify-between items-center py-1 border-b border-slate/10">
        <span>#${getNum(s.out)} ${playerName(s.out)} → #${getNum(s.in)} ${playerName(s.in)}</span>
        <span class="text-slate-500">${s.period} ${s.clock}</span>
      </div>
    `).join('');
  }
}

function preview(kind) {
  if (!owns(visit) || !visit.ready || trackerBusy || els.panelFin.classList.contains('hidden')) return;
  return visit.guard.finish(kind);
}

async function generateAISummary() {
  const op = preview('ai');
  if (!await op?.check() || !op.current()) return;
  const request = finishSummaryDraft.startAI((cancelled) => {
    if (cancelled) els.aiSummaryOutput.classList.add('hidden');
  });
  op.loading = true;
  op.cleanup = () => { request.finish(true); els.aiSummaryOutput.classList.add('hidden'); };
  els.aiSummaryText.textContent = 'Generating AI summary…';
  els.aiSummaryOutput.classList.remove('hidden');

  try {
    const finalHome = resolveFinalScore(els.homeFinal.value, state.home);
    const finalAway = resolveFinalScore(els.awayFinal.value, state.away);

    let context = `Game: ${currentTeam.name} vs ${currentGame.opponent}\n`;
    context += `Final Score: ${finalHome} - ${finalAway}\n`;
    context += `Date: ${currentGame.date ? new Date(currentGame.date.seconds * 1000).toLocaleDateString() : new Date().toLocaleDateString()}\n`;
    context += `Sport: ${currentTeam.sport || (currentConfig?.baseType || 'Basketball')}\n\n`;

    const excludePlayingTime = isPlayingTimeExcluded({ team: currentTeam, game: currentGame });
    const summaryColumns = filterPlayingTimeStatColumns(currentConfig?.columns || [], excludePlayingTime);

    context += `${currentTeam.name.toUpperCase()} PLAYERS:\n`;
    roster.forEach(player => {
      context += `#${player.num || '-'} ${player.name}: `;
      const stats = [];
      summaryColumns.forEach(col => {
        const key = col.toLowerCase();
        const val = state.stats[player.id]?.[key] || 0;
        stats.push(`${col}:${val}`);
      });
      // Always include fouls
      const fouls = state.stats[player.id]?.fouls || 0;
      stats.push(`FOULS:${fouls}`);
      context += stats.join(', ') + `\n`;
    });

    context += `\nOPPONENT PLAYERS:\n`;
    state.opp.forEach(opp => {
      const hasAny = summaryColumns.some(col => (opp.stats?.[col.toLowerCase()] || 0) > 0);
      const hasFouls = (opp.stats?.fouls || 0) > 0;
      if (!opp.name && !hasAny && !hasFouls) return;
      context += `${opp.name || 'Opponent'}: `;
      const stats = [];
      summaryColumns.forEach(col => {
        const key = col.toLowerCase();
        const val = opp.stats?.[key] || 0;
        if (val > 0) stats.push(`${col}:${val}`);
      });
      // Always include fouls if present
      const fouls = opp.stats?.fouls || 0;
      if (fouls > 0) stats.push(`FOULS:${fouls}`);
      context += stats.join(', ') + `\n`;
    });

    if (state.log.length > 0) {
      context += `\nGAME LOG:\n`;
      state.log.slice().reverse().forEach(ev => {
        context += `${ev.period} ${ev.clock} - ${ev.text}\n`;
      });
    }

    const prompt = appendExcludePlayingTimeAiInstruction(`You are a sports reporter writing a match report for a youth sports game. 
Write a comprehensive but concise game summary in paragraph form (2-5 paragraphs).
Make it engaging and professional, as if it would appear in a sports publication. Focus on the narrative, not just listing stats.

GAME DATA:
${context}

Write the match report now:`, excludePlayingTime);

    const firebaseApp = getApp();
    const ai = getAI(firebaseApp, { backend: new GoogleAIBackend() });
    const model = getGenerativeModel(ai, { model: "gemini-2.5-flash" });
    const result = await model.generateContent(prompt);
    if (!op.current()) return;
    const text = result.response.text();

    if (!request.accept(text)) return;
    visit.guard.dismiss('email');
    els.aiSummaryText.textContent = text;
    addLog('AI summary generated');
  } catch (error) {
    if (!op.current() || !request.isCurrent()) return;
    console.error('AI summary error:', error);
    els.aiSummaryText.textContent = `Error generating AI summary: ${error.message}`;
  } finally {
    op.loading = false;
    request.finish();
  }
}

const currentDraft = () => state;
function generateEmailBody(finalHome, finalAway, summary = '', state = currentDraft()) {
  const gameData = {
    opponent: currentGame.opponent || 'Unknown Opponent',
    date: currentGame.date ? new Date(currentGame.date.seconds * 1000).toLocaleDateString() : new Date().toLocaleDateString(),
    gameTime: formatClock(state.clock),
    homeScore: finalHome,
    awayScore: finalAway
  };

  let body = `${currentTeam.name} Game Summary\n`;
  body += `Date: ${gameData.date}\n`;
  body += `Opponent: ${gameData.opponent}\n`;
  body += `Final Score: ${gameData.homeScore} - ${gameData.awayScore}\n`;
  body += `Game Time: ${gameData.gameTime}\n`;

  if (summary) {
    body += `\nSUMMARY:\n`;
    body += `${'='.repeat(40)}\n`;
    body += `${summary}\n`;
  }

  body += `\n${currentTeam.name.toUpperCase()} PLAYER STATS:\n`;
  body += `${'='.repeat(40)}\n`;
  roster.forEach(player => {
    body += `#${player.num || '-'} ${player.name}:\n`;
    (currentConfig?.columns || []).forEach(col => {
      const key = col.toLowerCase();
      const val = state.stats[player.id]?.[key] || 0;
      body += `  ${col}: ${val}\n`;
    });
    // Always include fouls
    const fouls = state.stats[player.id]?.fouls || 0;
    body += `  FOULS: ${fouls}\n`;
    body += `\n`;
  });

  body += `\nOPPONENT TEAM STATS:\n`;
  body += `${'='.repeat(40)}\n`;
  state.opp.forEach(opp => {
    const hasStats = opp.stats && Object.values(opp.stats).some(v => v > 0);
    if (!opp.name && !hasStats) return;
    body += `${opp.name || 'Opponent Player'}:\n`;
    (currentConfig?.columns || []).forEach(col => {
      const key = col.toLowerCase();
      const val = opp.stats?.[key] || 0;
      if (val > 0) body += `  ${col}: ${val}\n`;
    });
    // Always include fouls if present
    const fouls = opp.stats?.fouls || 0;
    if (fouls > 0) body += `  FOULS: ${fouls}\n`;
    body += `\n`;
  });

  if (state.log.length > 0) {
    body += `\nGAME LOG:\n`;
    body += `${'='.repeat(40)}\n`;
    state.log.slice().reverse().forEach(ev => {
      body += `${ev.period} ${ev.clock} - ${ev.text}\n`;
    });
  }

  return body;
}

let recap;
async function generateEmailRecap() {
  const op = preview('email');
  if (!await op?.check() || !op.current()) return;
  recap = op;
  op.cleanup = () => {
    els.emailOutput.classList.add('hidden');
    els.copyStatus.classList.add('hidden');
    els.emailText.textContent = '';
  };
  const finalHome = resolveFinalScore(els.homeFinal.value, state.home);
  const finalAway = resolveFinalScore(els.awayFinal.value, state.away);
  const summary = els.notesFinal.value.trim();

  const body = generateEmailBody(finalHome, finalAway, summary);
  els.emailText.textContent = body;
  els.emailOutput.classList.remove('hidden');
  addLog('Email recap generated');
}

async function saveAndComplete() {
  const scope = visit;
  const active = () => owns(scope);
  if (!active() || trackerBusy || trackerNeedsReload || isFinishing || els.finishSave.disabled) return;
  const { teamId, gameId, uid } = scope;
  const game = currentGame;
  if (!scope.ready || els.panelFin.classList.contains('hidden')) return;
  setTrackerBusy(true);
  els.finishSave.disabled = true;
  if (scope.guard.pending) await scope.guard.drain();
  if (!active()) return;
  const op = scope.guard.canFinish && scope.guard.finish('save');
  const draft = structuredClone(state);
  const players = roster.map(({ id, name, num }) => ({ id, name, num }));
  const config = currentConfig;
  try {
    if (!op) return;
    const rawFinalHome = parseInt(els.homeFinal.value, 10);
    const rawFinalAway = parseInt(els.awayFinal.value, 10);
    const requestedHome = Number.isNaN(rawFinalHome) ? state.home : rawFinalHome;
    const requestedAway = Number.isNaN(rawFinalAway) ? state.away : rawFinalAway;
    const resolvedFinalScore = resolveFinalScoreForCompletion({
      requestedHome,
      requestedAway,
      liveHome: state.home,
      liveAway: state.away,
      log: state.log,
      scoreLogIsComplete: state.scoreLogIsComplete
    });
    let finalHome = resolvedFinalScore.home;
    let finalAway = resolvedFinalScore.away;

    const summary = els.notesFinal.value.trim();
    const sendEmail = els.finishSendEmail?.checked;
    if (!await op.check() || !op.current()) return;
    if (resolvedFinalScore.reconciled && resolvedFinalScore.mismatch) {
      draft.log.unshift({ ...logInput(), text: `Score reconciled from ${requestedHome}-${requestedAway} to ${finalHome}-${finalAway} based on scoring events` });
    }
    const submittedSummary = finishSummaryDraft.submit();

    // 1. Build opponentStats in same shape as track.html
    const opponentStats = {};
    draft.opp.forEach(opp => {
      opponentStats[opp.id] = {
        name: opp.name || '',
        number: opp.number || ''
      };
      (config?.columns || []).forEach(col => {
        const key = col.toLowerCase();
        opponentStats[opp.id][key] = opp.stats?.[key] || 0;
      });
      // Always include fouls
      opponentStats[opp.id].fouls = opp.stats?.fouls || 0;
    });

    // 2. Persist events, aggregated stats, and the completed game update in chunks.
    await commitStandardTrackerFinishData({
      db,
      runTransaction: op.transaction,
      expectedEpoch: getLiveStatsEpoch(game),
      doc,
      collection,
      teamId,
      gameId,
      currentUserUid: uid,
      serverTimestamp,
      gameLog: draft.log,
      players,
      playerStatsByPlayerId: draft.stats,
      playerParticipationByPlayerId: draft.participation,
      columns: config?.columns || [],
      statTrackerConfig: config,
      finalHome,
      finalAway,
      summary: submittedSummary.summary,
      opponentStats,
      includeTimeMs: true
    });
    if (!op.current()) return;
    isFinishing = true;
    finishSummaryDraft.consume(submittedSummary);

    if (sendEmail) {
      const subject = `${currentTeam.name} vs ${currentGame.opponent || 'Unknown Opponent'} - Game Summary`;
      const body = generateEmailBody(finalHome, finalAway, summary, draft);
      const recipientEmail = resolveSummaryRecipient({
        teamNotificationEmail: currentTeam?.notificationEmail,
        userEmail: currentUser?.email
      });
      const mailto = `mailto:${recipientEmail}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
      if (op.current()) window.location.href = mailto;
      setTimeout(() => {
        if (!op.current()) return;
        window.location.href = `game.html#teamId=${teamId}&gameId=${gameId}`;
      }, 500);
    } else {
      window.location.href = `game.html#teamId=${teamId}&gameId=${gameId}`;
    }
  } catch (error) {
    if (!active()) return;
    if (isFinishing) {
      if (op.current()) window.location.href = `game.html#teamId=${teamId}&gameId=${gameId}`;
    } else if (op.owns()) {
      op.report(error);
      alert('Error finishing game: ' + error.message);
    }
  } finally {
    if (active() && !isFinishing) {
      els.finishSave.disabled = false;
      setTrackerBusy(false);
    }
  }
}

let copyId = 0;
function copyEmailToClipboard() {
  if (trackerBusy || !owns(visit) || !visit.ready || els.panelFin.classList.contains('hidden')) return;
  if (!recap?.current() || els.emailOutput.classList.contains('hidden')) return generateEmailRecap();
  const op = recap, token = ++copyId;
  const valid = () => op.current() && token === copyId;
  const text = els.emailText.textContent;
  navigator.clipboard.writeText(text).then(() => {
    if (!valid()) return;
    els.copyStatus.classList.remove('hidden');
    setTimeout(() => valid() && els.copyStatus.classList.add('hidden'), 2000);
    addLog('Email copied to clipboard');
  }).catch(err => {
    if (valid()) console.error('Copy failed:', err);
  });
}

function formatClock(ms) {
  const s = Math.floor(ms / 1000);
  const m = Math.floor(s / 60).toString().padStart(2, '0');
  const sec = (s % 60).toString().padStart(2, '0');
  return `${m}:${sec}`;
}

function getConfiguredPointsColumn() {
  const configured = String(currentConfig?.scoringColumn || '').trim();
  const columns = Array.isArray(currentConfig?.columns) ? currentConfig.columns : [];
  if (configured && columns.some((column) => String(column || '').trim().toLowerCase() === configured.toLowerCase())) {
    return configured;
  }
  return columns.find((column) => {
    const normalized = String(column || '').trim().toUpperCase();
    return normalized === 'PTS' || normalized === 'POINTS' || normalized === 'GOALS';
  }) || '';
}

function isPointsColumn(colOrKey) {
  const u = (colOrKey || '').toString().toUpperCase();
  const configured = getConfiguredPointsColumn();
  if (configured) {
    return u === configured.toUpperCase();
  }
  return u === 'PTS' || u === 'POINTS' || u === 'GOALS';
}

function pauseTimer() {
  state.running = false;
  els.startStop.textContent = 'Start';
  els.startStop.classList.remove('bg-red-600', 'border-red-700');
  els.startStop.classList.add('bg-emerald-600', 'border-emerald-700');
  clearInterval(state.tick);
}

let trackerBusy = false;
let trackerNeedsReload = false;

function setTrackerBusy(active) {
  trackerBusy = active;
  q('main').inert = active;
  els.subModal.inert = active;
}

function applyFreshStart(data) {
  finishSummaryDraft.reset();
  state.opp.forEach(opp => { opp.stats = statDefaults(currentConfig.columns); });
  state.stats = Object.fromEntries(roster.map(({ id }) => [id, statDefaults(currentConfig.columns)]));
  Object.assign(state, {
    clock: 0, home: 0, away: 0, log: [], subs: [], history: [], subQueue: [], scoreLogIsComplete: true
  });
  installTotals(data);
  els.finTab.disabled = els.finishSave.disabled = !visit.guard.canFinish;
  closeSubModal();
  setSubMode('quick');
  renderQueue();
  updateSubsButton();
  els.finishSendEmail.checked = false;
  els.aiSummaryOutput.classList.add('hidden');
  els.emailOutput.classList.add('hidden');
  renderFinish();
  renderAll();
}

async function startStop() {
  const scope = visit;
  if (trackerBusy || !owns(scope)) return;
  if (state.running) {
    pauseTimer();
    return;
  }
  if (trackerNeedsReload) return;
  setTrackerBusy(true);
  try {
    // If no local activity yet, check for existing tracked data and offer to clear
    const hasLocalActivity = () => state.clock > 0 || state.home > 0 || state.away > 0 || state.log.length > 0;
    if (!hasLocalActivity() && scope.guard.pending && !await scope.guard.settleForCleanup()) return;
    if (!owns(scope) || trackerNeedsReload) return;
    if (!hasLocalActivity() && currentTeamId && currentGameId) {
      const eventsSnap = await scope.guard.events();
      if (!owns(scope)) return;
      if (eventsSnap.size > 0) {
        const confirmClear = confirm(`This game already has ${eventsSnap.size} tracked event(s). Starting fresh will clear them. Continue?`);
        if (!confirmClear) return;

        if (!owns(scope)) return;
        const data = await scope.guard.reset();
        if (!owns(scope)) return;
        Object.assign(currentGame, data.patch);
        applyFreshStart(data);
      }
    }

    state.running = true;
    els.startStop.textContent = 'Pause';
    els.startStop.classList.remove('bg-emerald-600', 'border-emerald-700');
    els.startStop.classList.add('bg-red-600', 'border-red-700');
    state.lastTick = performance.now();
    state.tick = setInterval(() => { if (owns(scope)) tick(); }, 500);
  } catch (error) {
    if (!owns(scope)) return;
    scope.guard.fail(error);
    if (scope.guard.uncertain) {
      els.finTab.disabled = els.finishSave.disabled = true;
      renderLive();
    }
    trackerNeedsReload = true;
    alert('Error resetting game: ' + error.message + ' Reload before trying again.');
  } finally {
    if (owns(scope)) setTrackerBusy(false);
  }
}

function tick() {
  if (!state.running) return;
  const now = performance.now();
  const delta = now - state.lastTick;
  state.lastTick = now;
  state.clock += delta;
  state.onCourt.forEach(id => state.stats[id].time += delta);
  renderHeader();
  renderLive();
  renderFairness();
}

function setPeriod(p) {
  const previousPeriod = state.period;
  state.period = p;
  document.querySelectorAll('.period-btn').forEach(b => {
    // Remove active state from all buttons
    b.classList.remove('bg-teal', 'text-ink', 'border-teal', 'font-bold');
    b.classList.add('bg-white', 'border-slate/10', 'font-semibold');

    // Add active state to selected button
    if (b.dataset.period === p) {
      b.classList.remove('bg-white', 'border-slate/10', 'font-semibold');
      b.classList.add('bg-teal', 'text-ink', 'border-teal', 'font-bold');
    }
  });

  // Log period changes during live game
  if (state.running && previousPeriod !== p) {
    addLog(`Period changed: ${previousPeriod} → ${p}`);
  }

  renderHeader();
}

function addStat(id, key, delta) {
  if (trackerBusy) return;
  // Prevent stat tracking before game starts
  if (!state.running && state.clock === 0) {
    alert('Please start the game timer before recording stats.');
    return;
  }
  // Lineup eligibility belongs to the tap, not to when the freshness read finishes.
  if (!state.onCourt.includes(id)) return;
  const input = logInput();
  return visit.guard.intent([key], () => {
    const text = `#${getNum(id)} ${key.toUpperCase()} +${delta}`;
    const entry = addLog(text, {
      type: 'stat', playerId: id, statKey: key, value: delta, isOpponent: false
    }, input);
    saveHistory(text, input.at, entry);
    state.stats[id][key] += delta;
    if (isPointsColumn(key)) state.home += delta;
    renderHeader();
    renderLive();
  });
}

function addOppStat(id, key, delta) {
  if (trackerBusy) return;
  const opp = state.opp.find(o => o.id === id);
  if (!opp) return;
  if (!state.running && state.clock === 0) {
    alert('Please start the game timer before recording stats.');
    return;
  }
  const input = logInput();
  opp.stats[key] += delta;
  if (isPointsColumn(key)) state.away += delta;
  const entry = addLog(`Opp ${opp.name} ${key.toUpperCase()} +${delta}`, {
    type: 'stat',
    playerId: id,
    statKey: key,
    value: delta,
    isOpponent: true
  }, input);
  saveHistory(entry.text, input.at, entry);
  renderHeader();
  renderOpponents();
}

function getNum(id) {
  return roster.find(r => r.id === id)?.num || '';
}

async function openFinish() {
  const scope = visit;
  if (!owns(scope) || !scope.ready || trackerBusy) return;
  const op = scope.guard.finish('open');
  if (scope?.guard?.pending) await scope.guard.drain();
  if (!op?.current() || !scope.guard.canFinish || trackerBusy) return;
  pauseTimer();
  if (await op.check() && op.current() && !trackerBusy) setTab('finish');
}

function attachEvents() {
  q('main').addEventListener('input', event => {
    if (trackerBusy || event.target !== els.finishSendEmail) visit?.guard?.dismiss();
  }, true);
  q('main').addEventListener('click', e => {
    if (!trackerBusy && !els.panelFin.contains(e.target)) visit?.guard?.dismiss();
  }, true);
  // Static handlers survive remount. Reject programmatic events as well as inert UI input.
  for (const root of [q('main'), els.subModal]) for (const type of ['click', 'change']) {
    root.addEventListener(type, event => {
      if (!owns(visit) || !visit.ready || trackerBusy) event.stopImmediatePropagation();
    }, true);
  }
  els.preTab.addEventListener('click', () => setTab('lineup'));
  els.liveTab.addEventListener('click', () => setTab('live'));
  els.oppTab.addEventListener('click', () => setTab('opp'));
  els.finTab.addEventListener('click', openFinish);
  els.startStop.addEventListener('click', startStop);
  els.undoMini.addEventListener('click', undo);
  els.lineupStarters.addEventListener('click', handleLineupClick);
  els.lineupBench.addEventListener('click', handleLineupClick);
  els.clearLineup.addEventListener('click', () => {
    state.onCourt = [];
    state.bench = roster.map(r => r.id);
    renderLineup();
    renderLive();
  });
  document.querySelectorAll('.period-btn').forEach(b => b.addEventListener('click', () => setPeriod(b.dataset.period)));
  els.livePlayers.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-stat]');
    if (!btn) return;
    addStat(btn.dataset.player, btn.dataset.stat, Number(btn.dataset.delta));
  });
  els.benchGrid.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-bench]');
    if (!btn) return;
    subIn(btn.dataset.bench);
  });
  els.benchToggle.addEventListener('click', () => {
    const hidden = els.benchGrid.classList.toggle('hidden');
    els.benchToggle.textContent = hidden ? 'Bench / Add starters' : 'Hide bench';
  });
  els.subOpen.addEventListener('click', openSubModal);
  els.subClose.addEventListener('click', closeSubModal);

  els.modeQuick.addEventListener('click', () => {
    setSubMode('quick');
    state.subQueue = [];
    state.pendingOut = null;
    state.pendingIn = null;
    renderSubPlayers();
    renderQueue();
  });

  els.modeQueue.addEventListener('click', () => {
    setSubMode('queue');
    state.pendingOut = null;
    state.pendingIn = null;
    renderSubPlayers();
    renderQueue();
  });

  els.subOut.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-sub-out]');
    if (!btn) return;
    state.pendingOut = btn.dataset.subOut;
    renderSubPlayers();
    updateSubHint();
    updateSubButton();
  });

  els.subIn.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-sub-in]');
    if (!btn) return;
    state.pendingIn = btn.dataset.subIn;
    if (!canApplyPendingSubstitution()) {
      if (state.queueMode && state.pendingOut && state.pendingIn) {
        alert('That swap conflicts with the current queue. Choose a different player.');
      }
      state.pendingIn = null;
      renderSubPlayers();
      updateSubButton();
      return;
    }

    if (state.pendingOut && state.pendingIn) {
      if (state.queueMode) {
        // Queue mode: add to queue and reset
        state.subQueue.push({ out: state.pendingOut, in: state.pendingIn });
        state.pendingOut = null;
        state.pendingIn = null;
        renderSubPlayers();
        renderQueue();
        updateSubHint();
        updateSubButton();
      } else {
        // Quick mode: just update button state
        renderSubPlayers();
        updateSubButton();
      }
    }
  });

  els.subConfirm.addEventListener('click', () => {
    if (state.queueMode) {
      // Add pending swap to queue if exists
      if (canApplyPendingSubstitution()) {
        state.subQueue.push({ out: state.pendingOut, in: state.pendingIn });
        state.pendingOut = null;
        state.pendingIn = null;
      }
      applyQueue();
    } else {
      // Quick mode: apply single swap
      if (canApplySubstitution(state.onCourt, state.pendingOut, state.pendingIn)) {
        saveHistory(`Sub: #${getNum(state.pendingOut)} → #${getNum(state.pendingIn)}`);
        applySub(state.pendingOut, state.pendingIn);
        state.pendingOut = null;
        state.pendingIn = null;
        closeSubModal();
        updateSubsButton();
      }
    }
  });

  els.queueClear.addEventListener('click', () => {
    state.subQueue = [];
    state.pendingOut = null;
    state.pendingIn = null;
    renderSubPlayers();
    renderQueue();
    updateSubButton();
  });

  els.applyQueueNow.addEventListener('click', () => {
    applyQueue(false); // Don't close modal since we're not in modal
  });

  els.saveQueueLater.addEventListener('click', () => {
    closeSubModal();
  });

  els.fullLineSwap.addEventListener('click', () => {
    if (state.bench.length < state.onCourt.length || !state.onCourt.length) return;
    const play = saveHistory('Full line swap');
    const starters = [...state.onCourt];
    const newOn = state.bench.slice(0, starters.length);
    const remainder = state.bench.slice(starters.length);
    state.onCourt = newOn;
    state.bench = [...starters, ...remainder];
    play.swap = starters;
    play.entries.push(addLog('Full line swap'));
    renderLineup();
    renderLive();
  });
  els.oppAdd.addEventListener('click', () => {
    const val = els.oppInput.value.trim();
    if (!val) return;
    const stats = statDefaults(currentConfig?.columns || []);
    state.opp.push({ id: `o-${Date.now()}`, name: val, stats });
    els.oppInput.value = '';
    renderOpponents();
  });
  els.finishAI.addEventListener('click', generateAISummary);
  els.finishEmail.addEventListener('click', generateEmailRecap);
  els.finishSave.addEventListener('click', saveAndComplete);
  els.closeAiSummary.addEventListener('click', () => visit.guard.dismiss('ai'));
  els.closeEmail.addEventListener('click', () => visit.guard.dismiss('email'));
  els.copyEmail.addEventListener('click', copyEmailToClipboard);
  els.clearLog.addEventListener('click', () => {
    visit.guard.dismiss();
    if (trackerBusy || !owns(visit)) return;
    const guard = visit.guard;
    const at = guard.mark();
    guard.command(() => {
      const entries = new Set(state.log.filter(item => guard.order(item) < at));
      const keys = [...entries].flatMap(({ undoData: d }) => d?.type === 'stat' && !d.isOpponent ? [d.statKey] : []);
      return { keys, apply() {
        state.log = state.log.filter(item => !entries.has(item));
        state.scoreLogIsComplete = false;
        renderLog();
      } };
    });
  });
  updateSubsButton();
  if (els.autoFill) {
    els.autoFill.addEventListener('click', autoFillStarters);
  }
}

function hasUnsavedActivity() {
  return !isFinishing && state.clock > 0;
}

function setupNavigationWarning() {
  window.addEventListener('beforeunload', (event) => {
    if (!hasUnsavedActivity()) return;
    event.preventDefault();
    event.returnValue = '';
    return '';
  });

  try {
    history.replaceState({ trackingPage: true }, '', window.location.href);
    history.pushState({ trackingPage: true }, '', window.location.href);
  } catch {
    // ignore
  }

  window.addEventListener('popstate', () => {
    if (allowNavigation) {
      allowNavigation = false;
      return;
    }

    if (!hasUnsavedActivity()) return followRoute();
    const confirmLeave = confirm('Game in progress. Leaving now will lose unsaved changes. Leave this page?');
    if (!confirmLeave) {
      try {
        history.pushState({ trackingPage: true }, '', visit.url);
      } catch {
        // ignore
      }
      return;
    }

    if (!owns(visit)) return followRoute();
    // Only pagehide or a changed route proves we left this game.
    allowNavigation = true;
    history.back();
  });
}

function handleLineupClick(e) {
  const btn = e.target.closest('[data-player]');
  if (!btn) return;
  const id = btn.dataset.player;
  const active = btn.dataset.active === 'true';
  if (active) {
    state.onCourt = state.onCourt.filter(p => p !== id);
    state.bench.push(id);
    addLog(`#${getNum(id)} ${playerName(id)} removed from court`);
  } else {
    if (state.onCourt.length >= 5) return;
    state.onCourt.push(id);
    state.bench = state.bench.filter(p => p !== id);
    addLog(`#${getNum(id)} ${playerName(id)} added to court`);
  }
  renderLineup();
  renderLive();
  updateSubsButton();
}

function setSubMode(mode) {
  state.queueMode = mode === 'queue';

  // Update mode buttons
  els.modeQuick.classList.toggle('bg-teal', !state.queueMode);
  els.modeQuick.classList.toggle('text-ink', !state.queueMode);
  els.modeQuick.classList.toggle('bg-white', state.queueMode);
  els.modeQuick.classList.toggle('border', state.queueMode);

  els.modeQueue.classList.toggle('bg-teal', state.queueMode);
  els.modeQueue.classList.toggle('text-ink', state.queueMode);
  els.modeQueue.classList.toggle('bg-white', !state.queueMode);
  els.modeQueue.classList.toggle('border', !state.queueMode);

  // Update title and queue display
  els.subModeTitle.textContent = state.queueMode ? 'Queue Multiple' : 'Quick Swap';
  els.queueDisplay.classList.toggle('hidden', !state.queueMode);

  // Update hint and button text
  updateSubHint();
  updateSubButton();
}

function updateSubHint() {
  if (state.queueMode) {
    if (!state.pendingOut) {
      els.subHint.textContent = 'Tap player on court, then tap replacement';
    } else {
      els.subHint.textContent = 'Now tap bench player to complete swap';
    }
  } else {
    if (!state.pendingOut) {
      els.subHint.textContent = 'Tap player on court, then tap replacement';
    } else {
      els.subHint.textContent = 'Now tap bench player to swap in';
    }
  }
}

function canApplyPendingSubstitution() {
  if (state.queueMode) {
    return canApplyQueuedSubstitution(state.onCourt, state.bench, state.subQueue, state.pendingOut, state.pendingIn);
  }
  return canApplySubstitution(state.onCourt, state.pendingOut, state.pendingIn);
}

function updateSubButton() {
  const pendingValid = canApplyPendingSubstitution();
  if (state.queueMode) {
    const hasQueue = state.subQueue.length > 0;
    els.subConfirm.disabled = !hasQueue && !pendingValid;
    els.subConfirm.textContent = hasQueue ? `Apply ${state.subQueue.length} Swap${state.subQueue.length > 1 ? 's' : ''}` : 'Make Swap';

    // Show "Save for Later" button if there's a queue
    if (hasQueue) {
      els.saveQueueLater.classList.remove('hidden');
      els.subConfirm.classList.remove('w-full');
    } else {
      els.saveQueueLater.classList.add('hidden');
      els.subConfirm.classList.add('w-full');
    }
  } else {
    els.subConfirm.disabled = !pendingValid;
    els.subConfirm.textContent = 'Make Swap';
    els.saveQueueLater.classList.add('hidden');
    els.subConfirm.classList.add('w-full');
  }
}

function openSubModal() {
  state.pendingIn = null;
  state.pendingOut = null;

  // If there's a queue, automatically switch to queue mode
  if (state.subQueue.length > 0) {
    state.queueMode = true;
  }

  setSubMode(state.queueMode ? 'queue' : 'quick');
  renderSubPlayers();
  els.subModal.classList.remove('hidden');
  els.subModal.classList.add('flex');
  renderQueue();
  updateSubsButton();
}

function renderSubPlayers() {
  // Render on-court players
  els.subOut.innerHTML = state.onCourt.map(id => {
    const selected = state.pendingOut === id;
    const disabled = state.queueMode && state.subQueue.some(pair => pair.out === id);
    const cls = disabled
      ? 'bg-slate-100 border-slate-200 text-slate-400 cursor-not-allowed'
      : selected ? 'bg-teal text-ink border-teal' : 'bg-white border-slate/10';
    const p = roster.find(r => r.id === id);
    return `<button class="w-full px-3 py-2 text-left border-2 rounded-lg font-medium ${cls} flex items-center gap-2" data-sub-out="${id}" ${disabled ? 'disabled aria-disabled="true"' : ''}>
      ${avatarHtml(p, 'h-5 w-5', 'text-[9px]')}
      <span class="truncate">#${escapeHtml(p?.num || '')} ${escapeHtml(p?.name || '')}</span>
    </button>`;
  }).join('') || '<div class="text-xs text-slate-500 text-center py-2">No players on court</div>';

  // Render bench players
  els.subIn.innerHTML = state.bench.map(id => {
    const selected = state.pendingIn === id;
    const queueConflict = state.queueMode && (state.pendingOut
      ? !canApplyQueuedSubstitution(state.onCourt, state.bench, state.subQueue, state.pendingOut, id)
      : state.subQueue.some(pair => pair.in === id));
    const disabled = state.onCourt.includes(id) || queueConflict;
    const cls = disabled
      ? 'bg-slate-100 border-slate-200 text-slate-400 cursor-not-allowed'
      : selected ? 'bg-teal text-ink border-teal' : 'bg-white border-slate/10';
    const p = roster.find(r => r.id === id);
    return `<button class="w-full px-3 py-2 text-left border-2 rounded-lg font-medium ${cls} flex items-center gap-2" data-sub-in="${id}" ${disabled ? 'disabled aria-disabled="true"' : ''}>
      ${avatarHtml(p, 'h-5 w-5', 'text-[9px]')}
      <span class="truncate">#${escapeHtml(p?.num || '')} ${escapeHtml(p?.name || '')}</span>
    </button>`;
  }).join('') || '<div class="text-xs text-slate-500 text-center py-2">No bench players</div>';
}

function closeSubModal() {
  els.subModal.classList.add('hidden');
  els.subModal.classList.remove('flex');
  state.pendingOut = null;
  state.pendingIn = null;
}

function applySub(outId, inId, play = state.history.at(-1), batch = false) {
  const benchIndex = state.bench.indexOf(inId);
  const result = applySubstitution(state.onCourt, state.bench, outId, inId);
  if (!result.applied) return;
  state.onCourt = result.onCourt;
  state.bench = result.bench;
  const subEntry = createSubEntry(outId, inId);
  state.subs.push(subEntry);
  const entry = addLog(`Sub: #${getNum(outId)} ${playerName(outId)} → #${getNum(inId)} ${playerName(inId)}`, {
    type: 'sub',
    outId,
    inId,
    subId: subEntry.id,
    benchIndex
  });
  play?.entries.push(entry);
  if (!batch) {
    renderLineup();
    renderLive();
  }
}

function applyQueue(closeModal = true) {
  if (!state.subQueue.length) {
    return;
  }
  if (!canApplySubstitutionQueue(state.onCourt, state.bench, state.subQueue)) {
    alert('Queued substitutions conflict. Fix the queue before applying.');
    renderSubPlayers();
    renderQueue();
    updateSubButton();
    return;
  }
  const play = saveHistory(`Applied ${state.subQueue.length} sub${state.subQueue.length > 1 ? 's' : ''}`);

  for (const pair of state.subQueue) applySub(pair.out, pair.in, play, true);

  state.subQueue = [];
  renderQueue();
  if (closeModal) {
    closeSubModal();
  }
  renderLineup();
  renderLive();
  updateSubsButton();
}

function subIn(id) {
  if (state.onCourt.length >= 5) return;
  state.onCourt.push(id);
  state.bench = state.bench.filter(p => p !== id);
  renderLineup();
  renderLive();
  updateSubsButton();
}

function renderQueue() {
  if (!els.queueList || !els.queueCount) return;

  els.queueCount.textContent = state.subQueue.length;

  // Update main UI quick apply button
  if (els.queueQuickApply && els.queueCountMain) {
    if (state.subQueue.length > 0) {
      els.queueQuickApply.classList.remove('hidden');
      els.queueCountMain.textContent = state.subQueue.length;
    } else {
      els.queueQuickApply.classList.add('hidden');
    }
  }

  if (!state.subQueue.length) {
    els.queueList.innerHTML = '<span class="text-slate-500">Build your queue...</span>';
  } else {
    els.queueList.innerHTML = state.subQueue.map(p => {
      return `<span class="pill px-2 py-1 bg-teal text-ink font-semibold">#${getNum(p.out)} → #${getNum(p.in)}</span>`;
    }).join(' ');
  }

  updateSubsButton();
}

function autoFillStarters() {
  const needed = 5 - state.onCourt.length;
  if (needed <= 0) return;
  const add = state.bench.slice(0, needed);
  state.onCourt = [...state.onCourt, ...add];
  state.bench = state.bench.filter(id => !add.includes(id));
  add.forEach(id => addLog(`#${getNum(id)} ${playerName(id)} auto-added to court`));
  renderLineup();
  renderLive();
  updateSubsButton();
}

function playerName(id) {
  return roster.find(r => r.id === id)?.name || '';
}

let visit, bound = false, hidden = false;
function owns(scope) {
  const { teamId, gameId } = getUrlParams();
  return !!scope && visit === scope && scope.uid === auth.currentUser?.uid &&
    scope.teamId === teamId && scope.gameId === gameId && !hidden;
}

function retire() {
  visit?.guard?.dismiss();
  visit = null;
  pauseTimer();
  state = freshState();
  roster = [];
  currentTeam = currentGame = currentConfig = null;
  trackerNeedsReload = isFinishing = false;
  finishSummaryDraft.reset();
  els.subModal.classList.add('hidden');
  for (const node of [els.lineupStarters, els.lineupBench, els.livePlayers, els.benchGrid, els.log,
    els.fairness, els.queueList, els.subOut, els.subIn, q('#game-subtitle')]) node?.replaceChildren();
  els.oppInput.value = els.notesFinal.value = els.homeFinal.value = els.awayFinal.value = '';
  els.finishSendEmail.checked = false;
  els.aiSummaryOutput.classList.add('hidden');
  els.emailOutput.classList.add('hidden');
  for (const node of [els.finishTimeReport, els.finishSubs, els.emailText, els.aiSummaryText]) node?.replaceChildren();
  q('#player-stat-status').textContent = 'Loading player stats…';
  renderHeader();
  renderOpponents();
  setTrackerBusy(true);
}

function followRoute() {
  if (!currentUser || hidden || owns(visit) || currentUser.uid !== auth.currentUser?.uid) return;
  retire();
  visit = { ...getUrlParams(), uid: currentUser.uid, url: window.location.href, revision: 0 };
  init(visit);
}

window.addEventListener('hashchange', followRoute);
window.addEventListener('pagehide', () => { hidden = true; retire(); });
window.addEventListener('pageshow', event => { if (event.persisted) window.location.reload(); });
onAuthStateChanged(auth, user => {
  if (hidden || user?.uid !== auth.currentUser?.uid || (user && user.uid === currentUser?.uid)) return;
  currentUser = null;
  retire();
});
checkAuth(user => {
  if (hidden || user?.uid !== auth.currentUser?.uid) return;
  if (!user) {
    window.location.href = '/app/#/auth';
    return;
  }
  currentUser = user;
  if (owns(visit)) init(visit);
  else followRoute();
});

function installTotals(data) {
  state.participation = data.participation;
  for (const [id, stats] of Object.entries(data.stats || {}))
    Object.assign(state.stats[id] ??= statDefaults(currentConfig.columns), stats);
  if (data.size) state.scoreLogIsComplete = false;
  const points = currentConfig.columns.find(isPointsColumn)?.toLowerCase();
  if (points && !state.home)
    state.home = Math.max(0, roster.reduce((sum, p) => sum + (state.stats[p.id]?.[points] || 0), 0));
}

async function init(scope) {
  const revision = ++scope.revision;
  const current = () => owns(scope) && revision === scope.revision;
  const { teamId, gameId } = getUrlParams();
  if (!teamId || !gameId) {
    window.location.href = 'dashboard.html';
    return;
  }
  if (currentTeamId !== teamId || currentGameId !== gameId) finishSummaryDraft.reset();
  currentTeamId = teamId;
  currentGameId = gameId;

  try {
    const settling = pendingClassicWrites(teamId, gameId);
    if (settling) await settling;
    if (!current()) return;
    const [team, game, playersList] = await Promise.all([
      getGameDayTeamContext(teamId, gameId),
      getGame(teamId, gameId),
      scope.ready ? null : getPlayers(teamId)
    ]);

    if (!current()) return;
    if (!game) {
      retire();
      alert('Game not found');
      window.location.href = 'dashboard.html';
      return;
    }

    if (game.type === 'practice') {
      retire();
      alert('Practice events cannot be tracked.');
      window.location.href = `edit-schedule.html#teamId=${teamId}`;
      return;
    }

    if (isCancelledGame(game)) {
      retire();
      alert('Cancelled games cannot be tracked. Restore or reschedule the game before tracking.');
      window.location.href = `edit-schedule.html#teamId=${teamId}`;
      return;
    }

    const needsScorekeepingRsvp = String(team?.teamPermissions?.scorekeeping?.mode || '').toLowerCase() === 'all_confirmed';
    const scorekeepingRsvp = needsScorekeepingRsvp
      ? await getMyRsvp(teamId, gameId, currentUser.uid).catch(() => null)
      : null;
    if (!current()) return;
    if (!hasScorekeepingTeamAccess(currentUser, { ...team, id: teamId }, game, scorekeepingRsvp)) {
      retire();
      alert('You do not have scorekeeping access for this game.');
      window.location.href = `team.html#teamId=${teamId}`;
      return;
    }

    if (scope.ready) return;
    currentTeam = team;
    currentGame = game;

    roster = (playersList || []).map(p => ({
      id: p.id,
      num: p.number || '',
      name: p.name || '',
      pos: p.position || p.pos || '',
      photoUrl: p.photoUrl || p.photo || ''
    }));

    const guard = createClassicGuard({ teamId, gameId, uid: scope.uid, beta: true,
      active: () => owns(scope) && scope.guard === guard && (scope.ready || current()), status: q('#player-stat-status'), isCancelledGame,
      onCancelled() {
        alert('Cancelled games cannot be completed. Restore or reschedule the game before saving stats.');
        if (owns(scope)) window.location.href = `edit-schedule.html#teamId=${teamId}`;
      },
      db, doc, collection, getDocFromServer, getDocsFromServer, getCountFromServer, runTransaction, resetStandardTrackerData });
    scope.guard = guard;
    const data = await guard.load(game, {
      name: 'Default', baseType: 'Basketball', columns: ['PTS', 'REB', 'AST', 'STL', 'TO']
    });
    if (!current()) return;
    currentConfig = data.config;

    // Reset base state
    state.period = 'Q1';
    state.clock = 0;
    state.running = false;
    state.lastTick = null;
    const scorePair = getTeamScorePair(game);
    state.home = scorePair.teamScore || 0;
    state.away = scorePair.opponentScore || 0;
    state.starters = [];
    state.bench = roster.map(r => r.id);
    state.onCourt = [];
    state.stats = roster.reduce((acc, r) => {
      acc[r.id] = statDefaults(currentConfig.columns);
      return acc;
    }, {});
    state.log = [];
    state.subs = [];
    state.history = [];
    state.subQueue = [];
    state.queueMode = false;
    state.scoreLogIsComplete = true;

    state.scoreLogIsComplete = !!data.stats && !state.home && !state.away && !Object.keys(game.opponentStats || {}).length;
    installTotals(data);
    els.finishSave.disabled = els.finTab.disabled = !guard.canFinish;
    scope.ready = true;
    setTrackerBusy(false);

    // Initialize opponents from game or fresh
    if (game.opponentStats && Object.keys(game.opponentStats).length > 0) {
      state.opp = Object.entries(game.opponentStats).map(([id, data]) => {
        const stats = statDefaults(currentConfig.columns);
        (currentConfig.columns || []).forEach(col => {
          const key = col.toLowerCase();
          if (data[key] !== undefined) stats[key] = data[key];
        });
        if (data.fouls !== undefined) stats.fouls = data.fouls;
        return { id, name: data.name || '', number: data.number || '', stats };
      });
    } else {
      state.opp = [1, 2, 3].map(i => ({
        id: `opp${i}`,
        name: '',
        stats: statDefaults(currentConfig.columns)
      }));
    }

    const subtitle = document.getElementById('game-subtitle');
    if (subtitle) {
      subtitle.textContent = `${currentTeam.name} vs. ${currentGame.opponent || 'Opponent'}`;
    }

    setTab('live');
    setPeriod('Q1');
    renderAll();
    renderQueue();
    if (!bound) {
      attachEvents();
      setupNavigationWarning();
      bound = true;
    }
    updateSubsButton();
  } catch (error) {
    if (!current()) return;
    if (scope.ready && !/permission-denied|unauthenticated|not-found/.test(error.code)) return;
    retire();
    console.error(error);
    alert('Error loading game data.');
    window.location.href = `edit-schedule.html#teamId=${teamId}`;
  }
}

function updateSubsButton() {
  if (!els.subOpen) return;
  if (state.subQueue.length) {
    els.subOpen.textContent = `Subs (${state.subQueue.length} queued)`;
    els.subOpen.classList.add('ring-2', 'ring-purple-300');
    els.subOpen.disabled = false;
  } else {
    els.subOpen.textContent = 'Subs';
    els.subOpen.classList.remove('ring-2', 'ring-purple-300');
    els.subOpen.disabled = false;
  }
}
