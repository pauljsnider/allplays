function getStatusElement(documentRef) {
    return documentRef.getElementById('coach-rsvp-status');
}

export function createGameDayRsvpController({
    state,
    active = () => true,
    documentRef = document,
    escapeHtml,
    submitRsvpForPlayer,
    loadRsvps,
    setTimeoutFn = setTimeout,
    clearTimeoutFn = clearTimeout,
    consoleRef = console
}) {
    let disposed = false;
    const owned = () => !disposed && active();
    let editNumber = 0;
    let readNumber = 0;
    let feedbackTimer;
    let needsReconciliation = false;
    let latestWriteFailed = false;

    function beginRefresh(options) {
        const edit = editNumber;
        const read = ++readNumber;
        const isCurrent = () => owned() && edit === editNumber && read === readNumber;
        const finished = (async () => {
            const loaded = isCurrent() && await loadRsvps(isCurrent, options);
            if (isCurrent() && loaded === true) needsReconciliation = false;
            return loaded;
        })();
        return { isCurrent, finished };
    }

    async function reconcileAfterWriteFailure() {
        if (!latestWriteFailed || !needsReconciliation) return;
        const refresh = beginRefresh({ preservePanelOnError: true });
        try {
            await refresh.finished;
        } catch (error) {
            if (refresh.isCurrent()) consoleRef.error('RSVP reconciliation error', error);
        }
    }

    function renderRsvpPanel() {
        if (!owned()) return;
        const breakdown = state.rsvpBreakdown;
        if (!breakdown) return;
        const el = documentRef.getElementById('rsvp-panel');
        if (!el) return;

        const going = Array.isArray(breakdown.going) ? breakdown.going : [];
        const maybe = Array.isArray(breakdown.maybe) ? breakdown.maybe : [];
        const notGoing = Array.isArray(breakdown.not_going) ? breakdown.not_going : [];
        const noResponse = Array.isArray(breakdown.not_responded) ? breakdown.not_responded : [];
        const unmatchedResponders = Array.isArray(breakdown.unmatchedResponders) ? breakdown.unmatchedResponders : [];

        const rowActions = (player, currentResponse) => {
            const mkBtn = (label, response, activeClass, idleClass) => `
                <button
                    onclick="setCoachPlayerRsvp(decodeURIComponent('${encodeURIComponent(player.playerId || '')}'),'${response}')"
                    class="px-1.5 py-0.5 rounded border text-[10px] font-semibold ${currentResponse === response ? activeClass : idleClass}">
                    ${label}
                </button>`;
            return `
                <span class="ml-1 inline-flex items-center gap-1">
                    ${mkBtn('Going', 'going', 'bg-green-600 text-white border-green-600', 'bg-white text-green-700 border-green-300 hover:bg-green-50')}
                    ${mkBtn('Maybe', 'maybe', 'bg-amber-500 text-white border-amber-500', 'bg-white text-amber-700 border-amber-300 hover:bg-amber-50')}
                    ${mkBtn('Out', 'not_going', 'bg-red-500 text-white border-red-500', 'bg-white text-red-700 border-red-300 hover:bg-red-50')}
                </span>
            `;
        };

        const chip = (player, responseKey) => `
            <span class="inline-flex items-center gap-1 px-2 py-1 bg-gray-100 rounded-full text-xs font-medium">
                ${player.playerNumber ? `#${player.playerNumber} ` : ''}${escapeHtml(player.playerName)}
                ${rowActions(player, responseKey)}
            </span>
        `;

        const section = (label, color, players) => {
            if (!players.length) return '';
            return `<div class="mb-2">
                <div class="text-xs font-semibold ${color} mb-1">${label} (${players.length})</div>
                <div class="flex flex-wrap gap-1">${players.map((player) => chip(player, player.response)).join('')}</div>
            </div>`;
        };

        const unmatchedSection = unmatchedResponders.length
            ? `<div class="mb-2 rounded border border-amber-200 bg-amber-50 px-2 py-1.5 text-xs text-amber-900">
                <div class="font-semibold">Unmatched parent responses (${unmatchedResponders.length})</div>
                <div class="mt-1 space-y-0.5">${unmatchedResponders.map((responder) => {
                    const responseLabel = responder.response === 'going'
                        ? 'Going'
                        : responder.response === 'maybe'
                            ? 'Maybe'
                            : responder.response === 'not_going'
                                ? 'Not Going'
                                : 'Unknown';
                    return `<div>${escapeHtml(responder.responderName || responder.responderUserId || 'Unknown responder')} — ${responseLabel}</div>`;
                }).join('')}</div>
                <div class="mt-1 text-[11px] text-amber-700">This response could not be linked to a roster player.</div>
            </div>`
            : '';

        el.innerHTML =
            section('Going', 'text-green-600', going) +
            section('Maybe', 'text-amber-600', maybe) +
            section('Not Going', 'text-red-500', notGoing) +
            section('No Response', 'text-gray-400', noResponse) +
            unmatchedSection;
    }

    async function setCoachPlayerRsvp(playerId, response) {
        if (!owned() || !playerId || !response) return;
        const edit = ++editNumber;
        latestWriteFailed = false;
        // Invalidate reads before the write starts, not just when it settles.
        ++readNumber;
        let isCurrent = () => owned() && edit === editNumber;
        let writeSucceeded = false;
        if (feedbackTimer !== undefined) clearTimeoutFn(feedbackTimer);
        feedbackTimer = undefined;

        const { teamId, gameId, user } = state;
        const statusEl = getStatusElement(documentRef);
        if (statusEl) statusEl.textContent = 'Saving availability...';
        try {
            await submitRsvpForPlayer(teamId, gameId, user?.uid, {
                displayName: user?.displayName || null,
                playerId,
                response
            });
            if (!owned()) return;
            needsReconciliation = true;
            if (edit !== editNumber) {
                // An earlier write can acknowledge either before or after the newer write fails.
                // A fresh read also supersedes any reconciliation already in flight.
                await reconcileAfterWriteFailure();
                return;
            }
            writeSucceeded = true;
            const refresh = beginRefresh();
            isCurrent = refresh.isCurrent;
            const reloadSucceeded = await refresh.finished;
            if (!isCurrent()) return;
            if (reloadSucceeded !== true) throw new Error('RSVP reload failed');
            if (statusEl) statusEl.textContent = 'Saved';
            feedbackTimer = setTimeoutFn(() => {
                if (!isCurrent()) return;
                feedbackTimer = undefined;
                if (statusEl) statusEl.textContent = '';
            }, 1800);
        } catch (err) {
            if (!isCurrent()) return;
            consoleRef.error('setCoachPlayerRsvp error', err);
            if (statusEl) statusEl.textContent = 'Save failed';
            if (!writeSucceeded) {
                latestWriteFailed = true;
                await reconcileAfterWriteFailure();
            }
        }
    }

    return {
        dispose() {
            if (disposed) return;
            disposed = true;
            ++editNumber;
            ++readNumber;
            if (feedbackTimer !== undefined) clearTimeoutFn(feedbackTimer);
        },
        refreshRsvps: () => beginRefresh().finished,
        renderRsvpPanel,
        setCoachPlayerRsvp
    };
}
