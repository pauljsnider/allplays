'use strict';

const { createHash } = require('node:crypto');
const ROOT = 'resourcePacketTeams';
const MAX_PLAYERS = 100;
const MAX_ITEMS = 12;
const digest = (value) => createHash('sha256').update(value).digest('hex');
class PacketError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
function fail(code, message) { throw new PacketError(code, message); }
function id(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(value)) fail('invalid-argument', 'Invalid record identifier.');
  return value;
}
function text(value, max, label) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value)) fail('invalid-argument', `Enter a valid ${label}.`);
  return value.trim();
}
function externalUrl(value) {
  const raw = text(value, 2048, 'HTTPS link');
  let url;
  try { url = new URL(raw); } catch { fail('invalid-argument', 'Enter a complete HTTPS link.'); }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== 'https:' || url.username || url.password || url.port || /[\s\x00-\x1f\x7f]/.test(raw)
      || !host.includes('.') || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')
      || host.includes(':') || /^\d+(\.\d+){3}$/.test(host)) fail('invalid-argument', 'Use a public HTTPS link without credentials or a custom port.');
  return url.href;
}
function revision(value) {
  if (!Number.isSafeInteger(value) || value < 0) fail('invalid-argument', 'A valid revision is required.');
  return value;
}
function active(data) { return data && data.deleted !== true && data.isDeleted !== true && data.active !== false && data.status !== 'deleted' && data.status !== 'inactive'; }
function isStaff(profile, team, auth) {
  const email = String(auth.token?.email || '').toLowerCase();
  return profile.isAdmin === true || team.ownerId === auth.uid || (email && (team.adminEmails || []).some((value) => String(value).toLowerCase() === email));
}
function isGuardian(profile, teamId, playerId) {
  return (profile.parentPlayerKeys || []).includes(`${teamId}::${playerId}`);
}
function accountBarrierId(uid) { return digest(uid); }
function taskId(assignmentId, playerId) { return digest(`${assignmentId}:${playerId}`); }

/** All persistent feature state is server-only. Never put evidence in legacy completions. */
function createResourcePacketsService({ db, auth, enabled = () => false, now = () => new Date() }) {
  const ref = (teamId, collection, key) => db.doc(`${ROOT}/${teamId}/${collection}/${key}`);
  async function caller(context) {
    if (!enabled()) fail('failed-precondition', 'Resource packets are not available yet.');
    if (!context.auth?.uid) fail('unauthenticated', 'Sign in to continue.');
    const user = await auth.getUser(context.auth.uid).catch((error) => {
      if (error.code === 'auth/user-not-found') fail('unauthenticated', 'Sign in to continue.');
      throw error;
    });
    if (user.disabled || !user.emailVerified) fail('permission-denied', 'A verified active account is required.');
    if (user.tokensValidAfterTime && Number(context.auth.token?.auth_time || 0) * 1000 < Date.parse(user.tokensValidAfterTime)) fail('unauthenticated', 'Sign in again to continue.');
    return { ...context.auth, token: { ...context.auth.token, email: user.email || '' } };
  }
  async function access(reader, teamId, principal) {
    const [userDoc, teamDoc, deletion, barrier] = await Promise.all([
      reader.get(db.doc(`users/${principal.uid}`)), reader.get(db.doc(`teams/${teamId}`)),
      reader.get(db.doc(`accountDeletionRequests/${principal.uid}`)),
      reader.get(db.doc(`resourcePacketAccountBarriers/${accountBarrierId(principal.uid)}`))
    ]);
    const profile = userDoc.data(); const team = teamDoc.data();
    if (deletion.exists || barrier.exists || !active(profile) || !active(team)) fail('permission-denied', 'This team is unavailable.');
    return { profile, team, staff: isStaff(profile, team, principal) };
  }
  async function roster(reader, teamId, playerIds) {
    if (!playerIds.length || playerIds.length > MAX_PLAYERS) fail('invalid-argument', 'Choose between 1 and 100 players.');
    const docs = await Promise.all(playerIds.map((playerId) => reader.get(db.doc(`teams/${teamId}/players/${id(playerId)}`))));
    if (docs.some((doc) => !active(doc.data()))) fail('failed-precondition', 'An assigned player is no longer active. Refresh the roster.');
    return docs.map((doc) => ({ id: doc.id, name: String(doc.data().name || 'Player').slice(0,100) }));
  }
  async function family(reader, profile, principal, teamId, playerId) {
    const player = (await reader.get(db.doc(`teams/${teamId}/players/${playerId}`))).data();
    if (!active(player)) fail('permission-denied', 'This player is unavailable.');
    const playerOwner = player.userId ?? player.authUid ?? player.accountUserId;
    if (!isGuardian(profile, teamId, playerId) && !(profile.playerKeys || []).includes(`${teamId}::${playerId}`) && playerOwner !== principal.uid) fail('permission-denied', 'This player is not linked to your account.');
  }
  function legacyTask(task) {
    return task.version === undefined && task.schemaVersion === undefined;
  }
  function liveTask(task) {
    return task.withdrawn === false || (legacyTask(task) && task.withdrawn === undefined);
  }
  function archived(assignment) {
    return assignment?.archived === true || assignment?.status === 'archived';
  }
  function legacyResourceVersion(value) {
    const version = value === undefined ? 1 : revision(value);
    if (version === 0) fail('invalid-argument', 'A positive resource version is required.');
    return version;
  }
  function taskView(task) {
    const { resourceId, resourceVersion, url, ...fields } = task;
    if (!legacyTask(task)) return fields;
    let items = Array.isArray(task.items) ? task.items : [];
    try {
      if (resourceId !== undefined || url !== undefined) {
        items = [{ resourceId: id(resourceId), resourceVersion: legacyResourceVersion(resourceVersion),
          title: text(task.title || resourceId, 160, 'title'), teachingPoint: '', url: externalUrl(url) }];
      } else {
        items = items.map((item) => ({ ...item, resourceId: id(item?.resourceId),
          resourceVersion: legacyResourceVersion(item?.resourceVersion), url: externalUrl(item?.url) }));
      }
    } catch (error) {
      if (error instanceof PacketError) return null;
      throw error;
    }
    return { ...fields, title: task.title || items[0]?.title || 'Practice resource', notes: task.notes || '',
      dueAt: task.dueAt ?? null, timeZone: task.timeZone ?? null,
      items, signals: task.signals || {}, version: 1, withdrawn: task.withdrawn ?? false, verifiedPlayback: false };
  }
  function assignmentView(assignment) {
    const { lastMutation, legacyAudience, legacyVersionFloor, mutationFingerprint, lastPublishFingerprint, ...view } = assignment;
    return view;
  }
  function replay(assignment, action, baseRevision, actorUid, fingerprint) {
    const last = assignment?.lastMutation;
    return last?.action === action && last.baseRevision === baseRevision
      && assignment.revision === baseRevision + 1 && last.actorUid === actorUid && last.fingerprint === fingerprint;
  }
  async function assignmentTasks(reader, teamId, assignmentId) {
    const source = db.collection(`${ROOT}/${teamId}/tasks`).where('assignmentId', '==', assignmentId).orderBy('__name__');
    const matches = [];
    let cursor;
    while (true) {
      const page = await reader.get((cursor ? source.startAfter(cursor) : source).limit(100));
      for (const doc of page.docs) {
        const task = doc.data();
        if (task.teamId !== teamId || !/^[A-Za-z0-9_-]{1,100}$/.test(task.playerId || '')
            || doc.id !== taskId(assignmentId, task.playerId) || !liveTask(task)) continue;
        matches.push(doc);
        if (matches.length > MAX_PLAYERS) fail('failed-precondition', 'This assignment exceeds the supported roster size.');
      }
      if (page.size < 100) return matches;
      cursor = page.docs.at(-1).id;
    }
  }
  async function eligibleTask(reader, teamId, playerId, assignmentId, doc, strict = false) {
    const raw = doc.data();
    if (!raw || !liveTask(raw)) return null;
    const denied = () => {
      if (strict) fail('permission-denied', 'This packet does not match the authorized team, player or publication.');
      return null;
    };
    if (raw.teamId !== teamId || raw.playerId !== playerId || raw.assignmentId !== assignmentId
        || doc.id !== taskId(assignmentId, playerId)) return denied();
    const parent = ref(teamId, 'assignments', assignmentId);
    const assignment = (await reader.get(parent)).data();
    if (archived(assignment) || (assignment && (assignment.assignmentId !== assignmentId
        || (assignment.teamId !== undefined && assignment.teamId !== teamId)))) return denied();
    if (legacyTask(raw)) {
      const audience = assignment?.publishedVersion === undefined && assignment?.schemaVersion === undefined
        ? assignment?.playerIds : assignment?.publishedVersion === 0 ? assignment.legacyAudience : null;
      if (assignment && (!Array.isArray(audience) || !audience.includes(playerId))) return denied();
      return taskView(raw) || denied();
    }
    const version = raw.version;
    if (!Number.isSafeInteger(version) || version < 1 || assignment?.publishedVersion !== version) return denied();
    const publication = (await reader.get(db.doc(`${parent.path}/versions/${version}`))).data();
    if (publication?.assignmentId !== assignmentId || publication.version !== version
        || (publication.teamId !== undefined && publication.teamId !== teamId)
        || !Array.isArray(publication.playerIds) || !publication.playerIds.includes(playerId)) return denied();
    if (raw.items !== undefined && (!Array.isArray(raw.items) || raw.items.some((item) =>
      !Array.isArray(publication.items) || !publication.items.some((entry) => entry.resourceId === item?.resourceId
        && entry.resourceVersion === item?.resourceVersion && entry.url === item?.url)))) return denied();
    return taskView(raw);
  }
  async function authorizeReportTarget(tx, scope, principal, teamId, input) {
    const assignmentId = id(input.assignmentId); const playerId = id(input.playerId);
    await family(tx, scope.profile, principal, teamId, playerId);
    const taskRef = ref(teamId, 'tasks', taskId(assignmentId, playerId));
    const task = await eligibleTask(tx, teamId, playerId, assignmentId, await tx.get(taskRef), true);
    if (!task || task.version !== input.version) fail('failed-precondition', 'This packet changed. Refresh before reporting.');
    const item = task.items?.find((entry) => entry.resourceId === input.resourceId);
    if (!item) fail('invalid-argument', 'This resource is not assigned to this player.');
    return { taskRef, task, item, assignmentId, playerId };
  }
  async function command(input, context) {
    const principal = await caller(context);
    const teamId = id(input.teamId); const requestId = id(input.requestId);
    const operationId = digest(`${principal.uid}:${requestId}`);
    const operation = ref(teamId, 'operations', operationId);
    const requestHash = digest(JSON.stringify(input));
    return db.runTransaction(async (tx) => {
      const scope = await access(tx, teamId, principal);
      const existing = await tx.get(operation);
      if (existing.exists && existing.data().requestHash !== requestHash) fail('already-exists', 'This retry identifier belongs to a different change.');
      // Authorize before returning a cached result, including an opened link.
      const report = input.action === 'report' ? await authorizeReportTarget(tx, scope, principal, teamId, input) : null;
      if (!report && !scope.staff) fail('permission-denied', 'Team staff access is required.');
      if (existing.exists) {
        const cached = existing.data().result;
        if (report && input.kind === 'opened' && cached.url !== report.item.url) {
          fail('permission-denied', 'This resource does not match the current packet.');
        }
        return input.action === 'saveDraft' ? assignmentView(cached) : cached;
      }
      const at = now().toISOString();
      const remember = (document) => tx.set(db.doc(`resourcePacketActors/${principal.uid}/records/${digest(document.path)}`), { path: document.path });
      let result;
      if (report) {
        const { taskRef, task, item, assignmentId, playerId } = report;
        if (!['opened', 'watched', 'practiced'].includes(input.kind) || (input.kind !== 'opened' && typeof input.value !== 'boolean')) fail('invalid-argument', 'Choose a valid progress report.');
        const evidence = { schemaVersion: 1, teamId, assignmentId, version: task.version, playerId, resourceId: item.resourceId, resourceVersion: item.resourceVersion, actorUid: principal.uid, kind: input.kind, value: input.kind === 'opened' ? true : input.value, verifiedPlayback: false, at };
        const signals = { ...(task.signals || {}) };
        signals[item.resourceId] = { ...(signals[item.resourceId] || {}), [input.kind]: { value: evidence.value, verifiedPlayback: false, at, actorUid: principal.uid } };
        const evidenceRef = ref(teamId, 'evidence', operationId);
        tx.create(evidenceRef, evidence);
        tx.update(taskRef, { signals, updatedAt: at });
        remember(evidenceRef); remember(taskRef);
        result = { recorded: true, at, verifiedPlayback: false, ...(input.kind === 'opened' ? { url: item.url } : {}) };
      } else {
        if (input.action === 'retryNotification') {
          if (input.confirm !== true) fail('failed-precondition', 'Confirm notification recovery.');
          const deliveryRef = ref(teamId, 'outbox', id(input.deliveryId));
          const delivery = (await tx.get(deliveryRef)).data();
          if (!delivery) fail('not-found', 'This notification is unavailable.');
          if (delivery.state === 'pending' && !delivery.attemptedAt) {
            tx.update(deliveryRef, { retryRequestedAt: at });
            result = { notification: 'pending' };
          } else if (delivery.state === 'dispatching' && Date.parse(delivery.attemptedAt) < now().getTime() - 15 * 60 * 1000) {
            tx.update(deliveryRef, { state: 'uncertain', reconciledAt: at });
            result = { notification: 'uncertain', resent: false };
          } else fail('failed-precondition', 'This notification cannot be retried safely. No resend was made.');
        } else if (input.action === 'saveResource') {
          const resourceId = id(input.resourceId); const resourceRef = ref(teamId, 'resources', resourceId);
          const previous = await tx.get(resourceRef);
          const current = previous.exists ? previous.data().version : 0;
          if (revision(input.expectedRevision) !== current) fail('aborted', 'This resource changed. Refresh before saving.');
          const resource = { schemaVersion: 1, resourceId, version: current + 1, title: text(input.title, 160, 'title'), teachingPoint: input.teachingPoint ? text(input.teachingPoint, 2000, 'teaching point') : '', url: externalUrl(input.url), updatedAt: at, updatedBy: principal.uid };
          if (input.drillId) {
            const drill = await tx.get(db.doc(`drillLibrary/${id(input.drillId)}`));
            if (!drill.exists || !(drill.data().source === 'community' || drill.data().publishedToCommunity === true || drill.data().teamId === teamId)) fail('permission-denied', 'That library drill is unavailable.');
            resource.drillId = drill.id;
          }
          tx.set(resourceRef, resource);
          tx.create(resourceRef.collection('versions').doc(String(resource.version)), resource);
          remember(resourceRef); remember(resourceRef.collection('versions').doc(String(resource.version)));
          result = resource;
        } else if (input.action === 'saveDraft') {
          const assignmentId = id(input.assignmentId); const assignmentRef = ref(teamId, 'assignments', assignmentId);
          const previous = await tx.get(assignmentRef); const prior = previous.data() || {};
          const expectedRev = revision(input.expectedRevision);
          if (!Array.isArray(input.resourceIds) || !input.resourceIds.length || input.resourceIds.length > MAX_ITEMS || new Set(input.resourceIds).size !== input.resourceIds.length) fail('invalid-argument', 'Choose 1 to 12 distinct resources.');
          const resources = await Promise.all(input.resourceIds.map((key) => tx.get(ref(teamId, 'resources', id(key)))));
          if (resources.some((doc) => !doc.exists)) fail('failed-precondition', 'A resource is unavailable.');
          let snapshots = resources;
          if (input.resourceVersions !== undefined) {
            if (!Array.isArray(input.resourceVersions) || input.resourceVersions.length !== resources.length) fail('invalid-argument', 'Choose a version for every resource.');
            const versions = input.resourceVersions.map((value) => revision(value));
            if (versions.some((value) => value < 1)) fail('invalid-argument', 'Choose a valid resource version.');
            snapshots = await Promise.all(resources.map((doc, index) => versions[index] === doc.data().version
              ? doc
              : tx.get(doc.ref.collection('versions').doc(String(versions[index])))));
            if (snapshots.some((doc) => !doc.exists)) fail('failed-precondition', 'A resource version is unavailable.');
          }
          const items = snapshots.map((doc) => { const r = doc.data(); return { resourceId: r.resourceId, resourceVersion: r.version, title: r.title, teachingPoint: r.teachingPoint, url: r.url, ...(r.drillId ? { drillId: r.drillId } : {}) }; });
          if (!Array.isArray(input.playerIds)) fail('invalid-argument', 'Select the assigned players.');
          const players = await roster(tx, teamId, [...new Set(input.playerIds)]);
          let practiceId = null;
          if (input.practiceId) {
            practiceId = id(input.practiceId);
            const event = await tx.get(db.doc(`teams/${teamId}/games/${practiceId}`));
            if (!active(event.data()) || !['practice', 'Practice'].includes(event.data().type)) fail('invalid-argument', 'Choose an active practice on this team.');
          }
          let dueAt = null; let timeZone = null;
          if (input.dueAt) {
            if (typeof input.dueAt !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(input.dueAt) || !Number.isFinite(Date.parse(input.dueAt))) fail('invalid-argument', 'Choose a valid due date.');
            dueAt = new Date(input.dueAt).toISOString();
            if (dueAt !== input.dueAt) fail('invalid-argument', 'Choose a real calendar date.');
            timeZone = text(input.timeZone, 80, 'time zone');
            try { new Intl.DateTimeFormat('en', { timeZone }).format(); } catch { fail('invalid-argument', 'Choose a valid time zone.'); }
          }
          const normalizedTitle = text(input.title, 160, 'packet title');
          const normalizedNotes = input.notes ? text(input.notes, 2000, 'packet notes') : '';
          const playerIdList = players.map((p) => p.id);
          const mutationFingerprint = digest(JSON.stringify({ title: normalizedTitle, notes: normalizedNotes, items, playerIds: [...playerIdList].sort(), practiceId, dueAt, timeZone, reassign: input.reassign === true }));
          if (expectedRev !== (prior.revision ?? 0)) {
            if (replay(prior, 'saveDraft', expectedRev, principal.uid, mutationFingerprint)) {
              result = assignmentView(prior);
            } else {
              fail('aborted', 'This draft changed. Refresh before saving.');
            }
          } else {
            if (archived(prior) && input.reassign !== true) {
              fail('failed-precondition', 'This assignment is archived. Reassign explicitly to reactivate it.');
            }
            const legacyPlayers = prior.publishedVersion === undefined && !archived(prior)
              ? (await assignmentTasks(tx, teamId, assignmentId)).map((doc) => doc.data())
                .filter((task) => legacyTask(task) && (!previous.exists || (Array.isArray(prior.playerIds) && prior.playerIds.includes(task.playerId))))
                .map((task) => task.playerId)
              : prior.legacyAudience || [];
            const assignment = { schemaVersion: 1, assignmentId, revision: expectedRev + 1, publishedVersion: prior.publishedVersion ?? 0,
              legacyAudience: legacyPlayers, legacyVersionFloor: prior.legacyVersionFloor || (legacyPlayers.length ? 1 : 0), status: 'draft', archived: false, title: normalizedTitle, notes: normalizedNotes, items, playerIds: playerIdList, practiceId, dueAt, timeZone, lastMutation: { action: 'saveDraft', baseRevision: expectedRev, actorUid: principal.uid, fingerprint: mutationFingerprint }, updatedAt: at, updatedBy: principal.uid };
            tx.set(assignmentRef, assignment);
            remember(assignmentRef);
            result = assignmentView(assignment);
          }
        } else if (input.action === 'archive') {
          const assignmentId = id(input.assignmentId); const assignmentRef = ref(teamId, 'assignments', assignmentId);
          const doc = await tx.get(assignmentRef);
          const draft = doc.data();
          const expectedRev = revision(input.expectedRevision);
          const currentRevision = draft?.revision ?? 0;
          if (replay(draft, 'archive', expectedRev, principal.uid, null)) {
            result = { archived: true, assignmentId, revision: currentRevision, withdrawnCount: draft.lastMutation.withdrawnCount };
          } else if (currentRevision !== expectedRev) {
            fail('aborted', 'This assignment changed. Refresh before archiving.');
          } else if (archived(draft)) {
            const last = draft.lastMutation;
            result = { archived: true, assignmentId, revision: currentRevision,
              withdrawnCount: last?.action === 'archive' && last.actorUid === principal.uid ? last.withdrawnCount : 0 };
          } else {
            const activeTasks = await assignmentTasks(tx, teamId, assignmentId);
            if (!draft && !activeTasks.some((doc) => legacyTask(doc.data()))) fail('not-found', 'This assignment is unavailable.');
            for (const taskDoc of activeTasks) tx.update(taskDoc.ref, { withdrawn: true, updatedAt: at });
            const nextRevision = currentRevision + 1;
            const withdrawnCount = activeTasks.length;
            tx.set(assignmentRef, { ...assignmentView(draft || {}), assignmentId, archived: true, status: 'archived', archivedAt: at, archivedBy: principal.uid,
              revision: nextRevision, updatedAt: at, legacyAudience: [],
              legacyVersionFloor: draft?.legacyVersionFloor || (activeTasks.some((doc) => legacyTask(doc.data())) ? 1 : 0),
              lastMutation: { action: 'archive', baseRevision: expectedRev, actorUid: principal.uid, fingerprint: null, withdrawnCount } });
            remember(assignmentRef);
            result = { archived: true, assignmentId, revision: nextRevision, withdrawnCount };
          }
        } else if (input.action === 'publish') {
          if (input.confirm !== true || typeof input.notify !== 'boolean') fail('failed-precondition', 'Review and explicitly confirm publication and notification intent.');
          const assignmentId = id(input.assignmentId); const assignmentRef = ref(teamId, 'assignments', assignmentId);
          const doc = await tx.get(assignmentRef); const draft = doc.data();
          const expectedRev = revision(input.expectedRevision);
          const publishFingerprint = digest(JSON.stringify({ notify: input.notify }));
          if (!draft) fail('aborted', 'The draft changed. Review it again.');
          if (archived(draft) || !Number.isSafeInteger(draft.publishedVersion) || !Array.isArray(draft.items) || !draft.items.length) {
            fail('failed-precondition', 'Review an active draft before publishing.');
          }
          const players = await roster(tx, teamId, draft.playerIds);
          if (draft.revision !== expectedRev) {
            if (replay(draft, 'publish', expectedRev, principal.uid, publishFingerprint)) {
              result = { published: true, assignmentId, version: draft.publishedVersion, revision: draft.revision, notification: input.notify ? 'pending' : 'not-requested' };
            } else {
              fail('aborted', 'The draft changed. Review it again.');
            }
          } else {
            const oldTasks = await assignmentTasks(tx, teamId, assignmentId);
            const version = Math.max(draft.publishedVersion || 0, draft.legacyVersionFloor || 0) + 1;
            const publication = { ...assignmentView(draft), version, status: 'published', archived: false, publishedAt: at, publishedBy: principal.uid, notify: input.notify };
            // Publication attribution belongs to its publisher; do not copy another editor's UID.
            delete publication.updatedBy;
            const reads = new Map([[assignmentRef.path, Promise.resolve(doc)]]);
            const reader = { get(ref) {
              if (!reads.has(ref.path)) reads.set(ref.path, tx.get(ref));
              return reads.get(ref.path);
            } };
            const previousTasks = new Map(await Promise.all(oldTasks.filter((doc) => draft.playerIds.includes(doc.data().playerId)).map(async (doc) => {
              const { playerId } = doc.data();
              return [playerId, await eligibleTask(reader, teamId, playerId, assignmentId, doc)];
            })));
            tx.create(assignmentRef.collection('versions').doc(String(version)), publication);
            remember(assignmentRef.collection('versions').doc(String(version)));
            tx.update(assignmentRef, { publishedVersion: version, revision: draft.revision + 1, status: 'published', archived: false, legacyAudience: [], lastMutation: { action: 'publish', baseRevision: expectedRev, actorUid: principal.uid, fingerprint: publishFingerprint } });
            for (const old of oldTasks) if (!draft.playerIds.includes(old.data().playerId)) tx.update(old.ref, { withdrawn: true, updatedAt: at });
            for (const player of players) {
              const previousTask = previousTasks.get(player.id);
              // Carry evidence only for the same item and exact destination. Text-only corrections
              // do not create new work; replacing media never inherits an old completion.
              const signals = {};
              for (const item of draft.items) {
                const priorItem = previousTask?.items?.find((prior) => prior.resourceId === item.resourceId && prior.url === item.url);
                if (priorItem && previousTask.signals?.[item.resourceId]) signals[item.resourceId] = previousTask.signals[item.resourceId];
              }
              tx.set(ref(teamId, 'tasks', taskId(assignmentId, player.id)), { schemaVersion: 1, teamId, assignmentId, version, playerId: player.id, playerName: player.name, title: draft.title, notes: draft.notes, items: draft.items, practiceId: draft.practiceId, dueAt: draft.dueAt, timeZone: draft.timeZone, signals, withdrawn: false, verifiedPlayback: false, publishedAt: at, updatedAt: at });
            }
            const deliveryId = digest(`${teamId}:${assignmentId}:${version}`);
            if (input.notify) tx.create(ref(teamId, 'outbox', deliveryId), { teamId, assignmentId, version, playerIds: draft.playerIds, actorUid: principal.uid, state: 'pending', createdAt: at });
            if (input.notify) remember(ref(teamId, 'outbox', deliveryId));
            result = { published: true, assignmentId, version, revision: draft.revision + 1, notification: input.notify ? 'pending' : 'not-requested' };
          }
        } else fail('invalid-argument', 'Unknown packet action.');
      }
      tx.create(operation, { actorUid: principal.uid, requestHash, result, createdAt: at });
      remember(operation);
      return result;
    });
  }
  async function query(input, context) {
    const principal = await caller(context);
    if (input.view === 'linkedPlayers') return db.runTransaction(async (tx) => {
      const [user, deletion, barrier, ...owned] = await Promise.all([
        tx.get(db.doc(`users/${principal.uid}`)), tx.get(db.doc(`accountDeletionRequests/${principal.uid}`)),
        tx.get(db.doc(`resourcePacketAccountBarriers/${accountBarrierId(principal.uid)}`)),
        ...['userId', 'authUid', 'accountUserId'].map(field => tx.get(db.collectionGroup('players').where(field, '==', principal.uid).limit(101)))
      ]);
      const profile = user.data();
      if (!active(profile) || deletion.exists || barrier.exists) fail('permission-denied', 'This account is unavailable.');
      const keys = new Set([...(profile.parentPlayerKeys || []), ...(profile.playerKeys || [])]);
      for (const result of owned) {
        if (result.size > 100) fail('resource-exhausted', 'Too many linked players to load safely.');
        for (const document of result.docs) {
          const parts = document.ref.path.split('/');
          if (parts.length === 4 && parts[0] === 'teams' && parts[2] === 'players') keys.add(`${parts[1]}::${parts[3]}`);
        }
      }
      if (keys.size > 100) fail('resource-exhausted', 'Too many linked players to load safely.');
      const players = [];
      for (const key of keys) {
        if (typeof key !== 'string' || !/^[A-Za-z0-9_-]{1,100}::[A-Za-z0-9_-]{1,100}$/.test(key)) continue;
        const [teamId, playerId] = key.split('::');
        const [team, player] = await Promise.all([tx.get(db.doc(`teams/${teamId}`)), tx.get(db.doc(`teams/${teamId}/players/${playerId}`))]);
        const record = player.data();
        if (!active(team.data()) || !active(record)) continue;
        const owner = record.userId ?? record.authUid ?? record.accountUserId;
        if (!isGuardian(profile, teamId, playerId) && !(profile.playerKeys || []).includes(key) && owner !== principal.uid) continue;
        players.push({ teamId, playerId, teamName: String(team.data().name || 'Team'), playerName: String(record.name || 'Player') });
      }
      return { players };
    }, { readOnly: true });
    const teamId = id(input.teamId);
    return db.runTransaction(async (tx) => {
    const scope = await access(tx, teamId, principal);
    async function page(name, source, size = 100) {
      const cursors = input.cursors || {};
      if (Object.hasOwn(cursors, name) && cursors[name] === null) return { docs: [], cursor: null };
      let ordered = source.orderBy('__name__');
      if (cursors[name]) ordered = ordered.startAfter(id(cursors[name]));
      const result = await tx.get(ordered.limit(size + 1));
      const docs = result.docs.slice(0, size);
      return { docs, cursor: result.size > size ? docs[docs.length - 1].id : null };
    }
    if (input.view === 'staff') {
      if (!scope.staff) fail('permission-denied', 'Team staff access is required.');
      const [resources, assignments, tasks, players, outbox, practices] = await Promise.all([
        page('resources', db.collection(`${ROOT}/${teamId}/resources`)), page('assignments', db.collection(`${ROOT}/${teamId}/assignments`)), page('tasks', db.collection(`${ROOT}/${teamId}/tasks`)), page('players', db.collection(`teams/${teamId}/players`)), page('deliveries', db.collection(`${ROOT}/${teamId}/outbox`)), page('practices', db.collection(`teams/${teamId}/games`).where('type', 'in', ['practice', 'Practice']))
      ]);
      return {
        teamName: String(scope.team?.name || 'Team'),
        cursors: { resources: resources.cursor, assignments: assignments.cursor, tasks: tasks.cursor, players: players.cursor, deliveries: outbox.cursor, practices: practices.cursor },
        practices: practices.docs.filter((d) => active(d.data())).map((d) => ({ id: d.id, title: String(d.data().title || d.data().name || 'Practice') })),
        resources: resources.docs.map((d) => d.data()),
        // Standalone legacy archives retain a revision but have no editable assignment payload.
        assignments: assignments.docs.map((d) => d.data())
          .filter((assignment) => !archived(assignment) || Array.isArray(assignment.items))
          .map(assignmentView),
        tasks: tasks.docs.map((d) => d.data()).filter(liveTask).map(taskView).filter(Boolean),
        players: players.docs.filter((d) => active(d.data())).map((d) => ({ id: d.id, name: String(d.data().name || 'Player') })),
        deliveries: outbox.docs.map((d) => ({ deliveryId: d.id, assignmentId: d.data().assignmentId, version: d.data().version, state: d.data().state }))
      };
    }
    if (input.view !== 'family') fail('invalid-argument', 'Unknown packet view.');
    const playerId = id(input.playerId);
    await family(tx, scope.profile, principal, teamId, playerId);
    if (input.assignmentId) {
      const assignmentId = id(input.assignmentId);
      const task = await tx.get(ref(teamId, 'tasks', taskId(assignmentId, playerId)));
      const data = await eligibleTask(tx, teamId, playerId, assignmentId, task, true);
      return { tasks: data ? [data] : [], cursors: { tasks: null } };
    }
    const matchesRecipient = (task) => task?.teamId === teamId && task.playerId === playerId;
    const requestedCursor = input.cursors?.tasks;
    if (requestedCursor != null) {
      const cursor = await tx.get(ref(teamId, 'tasks', id(requestedCursor)));
      if (!matchesRecipient(cursor.data())) fail('permission-denied', 'This packet cursor does not match the authorized player.');
    }
    // Scope before limiting so the next cursor also belongs to the authorized pair.
    const tasks = await page('tasks', db.collection(`${ROOT}/${teamId}/tasks`)
      .where('playerId', '==', playerId).where('teamId', '==', teamId));
    const visible = await Promise.all(tasks.docs.map(async (doc) => {
      const { assignmentId } = doc.data();
      if (typeof assignmentId !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(assignmentId)) return null;
      return eligibleTask(tx, teamId, playerId, assignmentId, doc);
    }));
    return { tasks: visible.filter(Boolean), cursors: { tasks: tasks.cursor } };
    }, { readOnly: true });
  }
  return { command, query };
}

module.exports = { createResourcePacketsService, externalUrl, PacketError, ROOT, taskId, isGuardian, isStaff, active, accountBarrierId };
