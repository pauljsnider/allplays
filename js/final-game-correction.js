// Browser mirrors of the CommonJS begin eligibility and count exclusions; tested against both.
const SCORES = ['homeScore', 'awayScore'];
const NON_DIRECT_FIELDS = ['sharedGameId', 'sharedGamePath', '_sharedGamePath', 'diamondSharedGamePath'];
const DIAMOND_FIELDS = [
    'diamondScorebookInstanceId', 'diamondInstanceId', 'activationId', 'diamondLifecycle',
    'diamondStatConfigSnapshotHash', 'diamondPublicTeamStats', 'diamondRevision', 'diamondAiState',
    'diamondHighlightClipsRevision', 'diamondHighlightClipsEffectKey',
    'trackingEngineActivatedAt', 'trackingEngineActivatedBy', 'trackingEngineRevision'
];

function isObject(value) {
    return value != null && typeof value === 'object' &&
        [Object.prototype, null].includes(Object.getPrototypeOf(value));
}

function validId(id) {
    return typeof id === 'string' && id.length > 0 && id.trim() === id &&
        !id.includes('/') && id !== '.' && id !== '..' && !/^__.*__$/s.test(id) &&
        new TextEncoder().encode(id).length <= 1500;
}

function validGameId(id) {
    return validId(id) && !/^(shared_|sharedh_|shared::)/.test(id);
}

function isScore(value) {
    return Number.isSafeInteger(value) && value >= 0;
}

// Local eligibility is independent of paired authority and score aliases.
export function isLocallyEligible(game, { teamId, gameId }) {
    if (!game || !validId(teamId) || !validGameId(gameId) ||
            (Object.hasOwn(game, 'type') && game.type !== 'game') ||
            Object.entries({ id: gameId, gameId, teamId }).some(([field, id]) => game[field] != null && game[field] !== id)) {
        return false;
    }
    const markers = [game.status, game.liveStatus].map(value => String(value || '').trim().toLowerCase());
    const hasFinalMarker = markers.some(value => ['completed', 'final'].includes(value));
    const canceled = game.isCancelled === true || markers.some(value => ['canceled', 'cancelled'].includes(value));
    const deleted = game.deleted === true || game.isDeleted === true || markers.includes('deleted');
    const engine = typeof game.trackingEngine === 'string' ? game.trackingEngine.trim() : '';
    return hasFinalMarker && !canceled && !deleted && SCORES.every((field) => isScore(game[field])) &&
        game.isSharedGame !== true && game.isPublicProjection !== true &&
        !NON_DIRECT_FIELDS.some((field) => game[field] != null) &&
        game.badgeScoreControl !== true && engine !== 'diamond-v2' &&
        !DIAMOND_FIELDS.some((field) => game[field] != null) &&
        !Object.keys(game).some((field) => /^(diamondProjection|diamondSource)/.test(field));
}

const text = (value) => String(value || '').trim();
const lower = (value) => text(value).toLowerCase();
const slug = (value) => lower(value).replace(/[^a-z0-9_]+/g, '');
// Normalize only for the exclusion check; selected leaves retain their exact spelling.
const reservedId = (key) => slug(key).replaceAll('_', '');
const metadata = new Set([
    ...Object.getOwnPropertyNames(Object.prototype).map(reservedId),
    ...('proto prototype id name firstname lastname fullname number notes photourl ' +
        'playerid playername playernumber jersey jerseynumber teamid gameid didnotplay participated participationstatus participationsource ' +
        'time timems min mins minute minutes playingtime playingtimems minutesplayed secondsplayed ' +
        'updatedat createdat livestatsversion livestatsepoch liveresetat livereseteventid diamondcoverage ' +
        // Tracker event metadata is not a count even when configured and stored as a number.
        'stats score homescore awayscore period createdby timestamp gametime scoreorientation ' +
        'streamrelativetimestampms videotimestampcaptureactive videotimestampunavailablereason ' +
        'type description text value statkey isopponent undodata eventid clientcreatedat note notetype oncourt bench').split(' ')
]);
function safeKey(key) {
    const id = reservedId(key);
    return key === key.trim() && !!id && !/[./]/.test(key) && !/^__.*__$/s.test(key) &&
        !/^(opponent|metadata|(live|game|shot|saved)?clock)/.test(id) && !/revisions?$/.test(id) && !metadata.has(id);
}

function counts(map) {
    return isObject(map) && Object.entries(map).every(([key, value]) => safeKey(key) && isScore(value));
}

function shape(value, keys) {
    return isObject(value) && keys.split(' ').every(key => Object.hasOwn(value, key));
}

export function validDraft(data) {
    if (!shape(data, 'revision expiresAt homeScore awayScore scoreOrientation scoreEditable teamScoreField opponentScoreField players teamStats')
        || typeof data.revision !== 'string' || !data.revision.trim()
        || !Number.isSafeInteger(data.expiresAt) || data.expiresAt <= Date.now()
        || !isScore(data.homeScore) || !isScore(data.awayScore)
        || !(data.scoreOrientation === null || typeof data.scoreOrientation === 'string')
        || !Array.isArray(data.players) || !counts(data.teamStats)) return false;
    const ids = new Set();
    for (let i = 0; i < data.players.length; i++) {
        const row = data.players[i];
        if (!Object.hasOwn(data.players, i) || !shape(row, 'playerId didNotPlay timeMs stats')
            || !validId(row.playerId) || ids.has(row.playerId) || row.didNotPlay !== false
            || !(row.timeMs === null || isScore(row.timeMs)) || !counts(row.stats) || !Object.keys(row.stats).length) return false;
        ids.add(row.playerId);
    }
    const { teamScoreField: team, opponentScoreField: opponent } = data;
    return data.scoreEditable === true ? team !== opponent && SCORES.includes(team) && SCORES.includes(opponent)
        : data.scoreEditable === false && team === null && opponent === null && (ids.size + Object.keys(data.teamStats).length > 0);
}

// Intersect the Classic rule-shaped grant with the callable's canonical owner and alias checks.
export function correctionGrant(team, user, classicGrant) {
    if (!classicGrant(team, user)) return null;
    const lower = value => String(value || '').trim().toLowerCase();
    const aliases = [...new Set([team.ownerEmail, team.ownerEmailLower].map(lower).filter(Boolean))];
    const owner = team.ownerId;
    if (owner === user.uid && owner.trim() === owner && owner.length <= 128 && !owner.includes('/')) return 'owner';
    const email = lower(user.email);
    if (!email || !user.emailVerified) return null;
    if (Array.isArray(team.adminEmails) && team.adminEmails.some(entry => lower(entry) === email)) return 'admin';
    return (!Object.hasOwn(team, 'ownerId') || owner === '') && aliases.length === 1 && aliases[0] === email ? 'alias' : null;
}

function element(tag, label, classes = '') {
    const node = document.createElement(tag);
    node.textContent = label;
    node.className = classes;
    return node;
}

function render(values, data, names) {
    const line = label => values.append(element('p', label));
    if (data.scoreEditable) {
        line('Team: ' + data[data.teamScoreField]);
        line('Opponent: ' + data[data.opponentScoreField]);
    } else line('Scores cannot be changed here.');
    function group(title, stats) {
        values.append(element('h3', title, 'font-bold mt-4'));
        for (const [key, value] of Object.entries(stats)) line(key + ': ' + value);
    }
    for (const { playerId, stats } of data.players) {
        const name = names.get(playerId);
        group(name ? name + ' · ' + playerId : playerId, stats);
    }
    if (Object.keys(data.teamStats).length) group('Team stats', data.teamStats);
}

export function mountReview({ host, current, lifetime, initialToken, user, auth, classicGrant, begin, names, teamId, gameId,
    db, doc, onSnapshot, getDocFromServer, onIdTokenChanged }) {
    const { signal } = lifetime;
    const retire = () => lifetime.abort();
    const active = () => !signal.aborted && current() && auth.currentUser === user && host.isConnected;
    function button(label) {
        const node = element('button', label, 'min-h-11 px-4 py-2 font-semibold rounded-lg border bg-white text-primary-700');
        node.type = 'button';
        return node;
    }
    const trigger = button('Reopen for correction');
    const dialog = element('dialog', '', 'rounded-xl p-5 text-left text-gray-900 shadow-xl');
    dialog.style.cssText = 'margin:auto;width:min(28rem,94vw);max-height:90dvh;overflow:auto;overflow-wrap:anywhere';
    const title = element('h2', '', 'font-bold text-xl');
    title.id = 'correction-heading';
    dialog.setAttribute('aria-labelledby', title.id);
    const status = element('p', '', 'mt-3 mb-3');
    status.setAttribute('role', 'status');
    const values = element('div', '', 'mb-4 whitespace-pre-wrap');
    const cancel = button('Cancel');
    cancel.autofocus = true;
    const confirm = button('Reopen');
    dialog.append(title, status, values, cancel, confirm);
    let attempt, expiry, alarm, identity, authority;
    function clear() {
        if (attempt) delete attempt.data;
        attempt = null;
        expiry = null;
        clearTimeout(alarm);
        values.replaceChildren();
    }
    function close() {
        clear();
        dialog.close();
        if (active()) (trigger.isConnected ? trigger : document.getElementById('report-freshness'))?.focus();
    }
    signal.addEventListener('abort', () => {
        close();
        trigger.onclick = cancel.onclick = confirm.onclick = dialog.oncancel = dialog.onkeydown = null;
        host.replaceChildren();
    });
    function expire() {
        if (!active()) return retire();
        if (!expiry) return;
        clearTimeout(alarm);
        if (expiry > Date.now()) {
            alarm = setTimeout(expire, Math.min(2147483647, expiry - Date.now()));
            return;
        }
        clear();
        status.textContent = 'Review expired. Reopen to check again.';
    }
    document.addEventListener('visibilitychange', expire, { signal });
    cancel.onclick = close;
    dialog.oncancel = event => { event.preventDefault(); close(); };
    dialog.onkeydown = event => {
        if (event.key !== 'Tab') return;
        event.preventDefault();
        (document.activeElement === cancel && !confirm.hidden && !confirm.disabled ? confirm : cancel).focus();
    };

    // Initial cache is not evidence. After the first server event even a
    // metadata-only transition back to cache invalidates this lifetime.
    const paths = ['teams/' + teamId, 'teams/' + teamId + '/games/' + gameId];
    if (!validId(teamId) || !validGameId(gameId)) return retire();
    const refs = paths.map(path => doc(db, path));
    function accept(snap, index) {
        if (!active() || !snap.exists() || snap.ref.path !== paths[index]
            || snap.metadata.fromCache !== false || snap.metadata.hasPendingWrites !== false) return retire();
        const raw = snap.data();
        if (!isObject(raw)) return retire();
        if (index === 1) {
            if (!isLocallyEligible(raw, { teamId, gameId })) retire();
        } else {
            const role = correctionGrant(raw, user, classicGrant);
            if (!role || (authority && authority !== role)) return retire();
            authority = role;
        }
    }
    function checkIdentity({ claims, signInProvider }) {
        const key = JSON.stringify([claims.sub, signInProvider, claims.email, claims.email_verified]);
        if (!active() || user.isAnonymous || claims.sub !== user.uid || typeof signInProvider !== 'string'
            || !signInProvider.trim() || signInProvider === 'anonymous' || (claims.email || '') !== (user.email || '')
            || (user.email && (!user.emailVerified || claims.email_verified !== true)) || (identity && identity !== key)) return retire();
        identity = key;
    }
    checkIdentity(initialToken);
    if (!active()) return;
    async function verify(id) {
        const evidence = await Promise.all([user.getIdTokenResult(), ...refs.map(ref => getDocFromServer(ref))])
            .catch(() => null);
        if (!evidence) {
            if (attempt === id) retire();
            return false;
        }
        const [token, ...reads] = evidence;
        if (attempt !== id || !active()) return false;
        checkIdentity(token);
        reads.forEach(accept);
        return active() && attempt === id;
    }
    function fail() {
        clear();
        if (!active()) return retire();
        if (!dialog.open) dialog.showModal();
        confirm.hidden = true;
        status.textContent = 'Could not open this review. Reload to check again.';
        cancel.focus();
    }
    trigger.onclick = async () => {
        if (attempt || dialog.open || !active()) return;
        const id = {};
        attempt = id;
        title.textContent = 'Review the final result?';
        status.textContent = 'The clock stays stopped and saved plays are kept.';
        confirm.hidden = confirm.disabled = true;
        cancel.textContent = 'Cancel';
        alarm = setTimeout(fail, 15000);
        try {
            if (!await verify(id) || !active() || attempt !== id) return;
            clearTimeout(alarm);
            confirm.hidden = confirm.disabled = false;
            dialog.showModal();
            cancel.focus();
        } catch { if (attempt === id) fail(); }
    };
    confirm.onclick = async () => {
        if (!attempt || confirm.disabled || !active()) return;
        const id = attempt;
        confirm.disabled = true;
        status.textContent = 'Checking result…';
        cancel.focus();
        alarm = setTimeout(fail, 15000);
        try {
            if (!await verify(id) || !active() || attempt !== id) return;
            // Only this attempt owns the reply during the final read. Cancellation
            // can drop it even if the server read never finishes.
            await begin({ teamId, gameId }).then(result => {
                if (attempt === id && active()) id.data = result.data;
            });
            if (attempt !== id || !active()) return;
            if (!await verify(id) || attempt !== id || !active()) return;
            const { data } = id;
            delete id.data;
            if (!validDraft(data)) return fail();
            clearTimeout(alarm);
            title.textContent = 'Final result review';
            status.textContent = 'Review only. Nothing will be saved.';
            confirm.hidden = true;
            cancel.textContent = 'Discard';
            render(values, data, names);
            cancel.focus();
            expiry = data.expiresAt;
            expire();
        } catch { if (attempt === id) fail(); }
    };

    const ready = new Set();
    alarm = setTimeout(retire, 15000);
    function mark(key) {
        if (!active()) return retire();
        ready.add(key);
        if (ready.size === 3 && !dialog.isConnected) {
            clearTimeout(alarm);
            host.append(trigger, dialog);
        }
    }
    function track(unsubscribe) {
        if (signal.aborted) unsubscribe();
        else signal.addEventListener('abort', unsubscribe, { once: true });
    }
    track(onIdTokenChanged(auth, next => {
        if (next !== user) return retire();
        user.getIdTokenResult().then(token => {
            checkIdentity(token);
            mark('auth');
        }).catch(retire);
    }, retire));
    refs.forEach((ref, index) => {
        track(onSnapshot(ref, { includeMetadataChanges: true }, snap => {
            try {
                if (!ready.has(index) && snap.metadata.fromCache && !snap.metadata.hasPendingWrites) return;
                accept(snap, index);
                mark(index);
            } catch { retire(); }
        }, retire));
    });
}
