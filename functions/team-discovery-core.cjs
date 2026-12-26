'use strict';

// Keep the public and signed-in dependency graphs separate on single-target cold starts.
const PUBLIC_TEAM_DISCOVERY_FIELD_PATHS = Object.freeze([
  'isPublic',
  'active',
  'archived',
  'status',
  'name',
  'teamName',
  'sport',
  'photoUrl',
  'logoUrl',
  'imageUrl',
  'city',
  'state',
  'zip',
  'description',
  'appAccess',
  'webAccess'
]);
const PUBLIC_TEAM_DISCOVERY_SEARCH_FIELD_PATHS = Object.freeze([
  ...PUBLIC_TEAM_DISCOVERY_FIELD_PATHS,
  'publicSearchName',
  'publicSearchCity',
  'publicSearchState',
  'publicSearchZip'
]);
const MAX_MANAGED_CHAT_METADATA_QUERIES = 30;
const MAX_MANAGED_CHAT_METADATA_DOCUMENTS = 1000;
const MAX_CALLABLE_DISCOVERY_CONCURRENCY = 6;
const MAX_DASHBOARD_PARENT_TEAMS = 180;
// Platform-admin dashboards page by document ID and intentionally read one
// lookahead document so hasMore is exact without scanning the collection.
const DEFAULT_PLATFORM_ADMIN_DASHBOARD_TEAM_PAGE_SIZE = 24;
const MAX_PLATFORM_ADMIN_DASHBOARD_TEAM_PAGE_SIZE = 50;
const MAX_PLATFORM_ADMIN_DASHBOARD_SCAN_BATCHES = 3;
const DASHBOARD_TEAM_LOAD_VERSION = 1;
const DASHBOARD_TEAM_FIELD_PATHS = Object.freeze([
  'name',
  'teamName',
  'sport',
  'photoUrl',
  'teamPhotoUrl',
  'logoUrl',
  'teamLogoUrl',
  'imageUrl',
  'active',
  'archived',
  'status',
  'ownerId'
]);
const DASHBOARD_STAFF_TEAM_FIELD_PATHS = Object.freeze([
  ...DASHBOARD_TEAM_FIELD_PATHS,
  'description',
  'isPublic',
  'excludePlayingTime',
  'ownerEmail',
  'ownerEmailLower',
  'adminEmails'
]);


function createPublicTeamDiscovery({ firestore, documentId, assertBrowseRateLimit }) {
  const { serializePublicTeamDiscovery } = require('./public-team-api-core.cjs');
  const {
    normalizePublicTeamSearch,
    normalizePageSize,
    searchDatastorePublicTeamPage,
    scanDatastorePublicTeamPage
  } = require('./public-team-discovery-core.cjs');

  async function listPublicTeamsHandler(data, context = {}) {
    assertBrowseRateLimit(context);
    const searchText = normalizePublicTeamSearch(data?.searchText);
    const pageSize = normalizePageSize(data?.pageSize);
    const loadBrowsePage = async ({ afterId, limit: queryLimit }) => {
      let query = firestore.collection('teams')
        .where('isPublic', '==', true)
        .orderBy(documentId());
      if (typeof query.select === 'function') {
        query = query.select(...PUBLIC_TEAM_DISCOVERY_FIELD_PATHS);
      }
      if (afterId) query = query.startAfter(afterId);
      const teamsSnap = await query.limit(queryLimit + 1).get();
      return {
        records: teamsSnap.docs.slice(0, queryLimit).map((teamSnap) => ({
          id: teamSnap.id,
          item: serializePublicTeamDiscovery(teamSnap.id, teamSnap.data() || {})
        })),
        hasMore: teamsSnap.size > queryLimit
      };
    };
    const loadSearchPage = async ({ strategy, cursor, limit: queryLimit }) => {
      let query = firestore.collection('teams')
        .where('isPublic', '==', true);
      if (strategy.state && strategy.stateField) {
        query = query.where(strategy.stateField, '==', strategy.state);
      }
      query = query
        .where(strategy.field, '>=', strategy.start)
        .where(strategy.field, '<=', strategy.end)
        .orderBy(strategy.field)
        .orderBy(documentId());
      if (typeof query.select === 'function') {
        query = query.select(...PUBLIC_TEAM_DISCOVERY_SEARCH_FIELD_PATHS);
      }
      if (cursor?.value && cursor?.id) query = query.startAfter(cursor.value, cursor.id);
      const teamsSnap = await query.limit(queryLimit).get();
      return {
        records: teamsSnap.docs.map((teamSnap) => {
          const team = teamSnap.data() || {};
          return {
            id: teamSnap.id,
            value: String(team[strategy.field] || ''),
            data: team,
            item: serializePublicTeamDiscovery(teamSnap.id, team)
          };
        })
      };
    };
    const page = await (searchText
      ? searchDatastorePublicTeamPage(loadSearchPage, {
          searchText,
          pageSize,
          cursor: typeof data?.cursor === 'string' ? data.cursor : null
        })
      : scanDatastorePublicTeamPage(loadBrowsePage, {
          searchText,
          pageSize,
          cursor: typeof data?.cursor === 'string' ? data.cursor : null
        }));
    return {
      items: page.items,
      nextCursor: page.nextCursor
    };
  }

  return listPublicTeamsHandler;
}

function normalizeStablePrincipalUid(value) {
  if (typeof value !== 'string' || value !== value.trim()) return '';
  return value.length > 0 && value.length <= 128 && !value.includes('/') ? value : '';
}

function allocateBoundedQueryReadLimits(jobCount, totalDocumentLimit, perQueryLimit) {
  const limits = [];
  let remainingDocuments = Math.max(0, Number(totalDocumentLimit) || 0);
  for (let index = 0; index < jobCount; index += 1) {
    const remainingJobs = jobCount - index;
    const fairShare = Math.floor(remainingDocuments / remainingJobs);
    const queryLimit = Math.max(1, Math.min(perQueryLimit, fairShare));
    limits.push(queryLimit);
    remainingDocuments -= queryLimit;
  }
  return limits;
}

function createManagedTeamDiscovery({
  firestore,
  documentId,
  HttpsError,
  requireOpportunityAuth,
  getOpportunityCaller,
  getVerifiedEmailAuthorizationCaller,
  hasOpportunityTeamAdminAccess,
  isOpportunityPlatformAdmin,
  isFamilyShareTeamActive,
  runWithConcurrencyLimit
}) {
  const { canProjectChatConversation } = require('./chat-conversation-access-core.cjs');
  const { cleanText: cleanOpportunityText } = require('./public-opportunities-core.cjs');
  const { serializeManagedTeamDocument, serializeStaffTeamProfile } = require('./managed-team-projection-core.cjs');

  function startOpportunityManagedTeamQueries(caller, { selectFields = null } = {}) {
    const applySelect = (query) => (
      Array.isArray(selectFields) && selectFields.length > 0 && typeof query.select === 'function'
        ? query.select(...selectFields)
        : query
    );
    const queries = [applySelect(firestore.collection('teams').where('ownerId', '==', caller.uid)).get()];
    if (caller.emailVerified === true && caller.email) {
      queries.push(
        applySelect(firestore.collection('teams').where('adminEmails', 'array-contains', caller.email)).get(),
        applySelect(firestore.collection('teams').where('ownerEmailLower', '==', caller.email)).get()
      );
      const ownerEmailCandidates = Array.from(new Set([caller.rawEmail, caller.email].filter(Boolean)));
      ownerEmailCandidates.forEach((ownerEmail) => {
        queries.push(applySelect(firestore.collection('teams').where('ownerEmail', '==', ownerEmail)).get());
      });
    }
    return Promise.allSettled(queries);
  }

  async function listOpportunityManagedTeamDocuments(
    caller,
    { allowPartial = false, selectFields = null, prefetchedSnapshots = null } = {}
  ) {
    const settledSnapshots = prefetchedSnapshots
      ? await prefetchedSnapshots
      : await startOpportunityManagedTeamQueries(caller, { selectFields });
    const teams = new Map();
    settledSnapshots.forEach((result) => {
      if (result.status !== 'fulfilled') return;
      result.value.docs.forEach((docSnap) => {
        const team = docSnap.data() || {};
        if (hasOpportunityTeamAdminAccess(caller, team)) {
          teams.set(docSnap.id, docSnap);
        }
      });
    });
    teams.discoveryQueryCount = settledSnapshots.length;
    teams.successfulDiscoveryQueryCount = settledSnapshots.filter((result) => result.status === 'fulfilled').length;
    teams.discoveryErrors = settledSnapshots
      .filter((result) => result.status === 'rejected')
      .map((result) => result.reason);
    teams.isPartial = settledSnapshots.some((result) => result.status === 'rejected');
    if (teams.isPartial && !allowPartial) {
      throw settledSnapshots.find((result) => result.status === 'rejected').reason;
    }
    return teams;
  }

  async function listStaffTeamDocuments(caller, options = {}) {
    const legacyCoachInviteEvidenceLimit = 200;
    const legacyCoachInviteTeamChunkSize = 30;
    const legacyCoachTeamLimit = 180;
    const allCoachTeamIds = Array.from(new Set(
      (Array.isArray(caller.user?.coachOf) ? caller.user.coachOf : [])
        .map((teamId) => String(teamId || '').trim())
        .filter((teamId) => /^[A-Za-z0-9_-]{1,128}$/.test(teamId))
    ));
    const coachTeamIdsAreIncomplete = allCoachTeamIds.length > legacyCoachTeamLimit;
    const coachTeamIds = allCoachTeamIds.slice(0, legacyCoachTeamLimit);
    const [teams, settledCoachTeamSnaps] = await Promise.all([
      listOpportunityManagedTeamDocuments(caller, {
        allowPartial: true,
        selectFields: options.selectFields || null,
        prefetchedSnapshots: options.prefetchedSnapshots || null
      }),
      Promise.allSettled(
        coachTeamIds.map((teamId) => firestore.doc(`teams/${teamId}`).get())
      )
    ]);
    // coachOf is a server-managed legacy staff grant. Before accepting its
    // limited projection, reject one-sided admin-invite writes whose canonical
    // team grant is absent (revoked invites and interrupted redemption alike).
    const loadedCoachTeamSnaps = settledCoachTeamSnaps
      .filter((result) => result.status === 'fulfilled')
      .map((result) => result.value)
      .filter((teamSnap) => teamSnap.exists);
    loadedCoachTeamSnaps.forEach((teamSnap) => {
      if (!teams.has(teamSnap.id) && hasOpportunityTeamAdminAccess(caller, teamSnap.data() || {})) {
        // Recover canonical grants whose stored email uses legacy casing and was
        // therefore missed by Firestore's case-sensitive discovery query.
        teams.set(teamSnap.id, teamSnap);
      }
    });
    const legacyCoachCandidates = loadedCoachTeamSnaps
      .filter((teamSnap) => !teams.has(teamSnap.id));
    let settledCoachGrantEvidence = [];
    let coachGrantEvidenceIsIncomplete = coachTeamIdsAreIncomplete;
    const teamsWithCallerBoundInviteEvidence = new Set();
    const teamsWithUnresolvedInviteEvidence = new Set();
    if (legacyCoachCandidates.length > 0) {
      const candidateTeamIds = legacyCoachCandidates.map((teamSnap) => teamSnap.id);
      const candidateTeamInviteQueries = [];
      for (let index = 0; index < candidateTeamIds.length; index += legacyCoachInviteTeamChunkSize) {
        const teamIds = candidateTeamIds.slice(index, index + legacyCoachInviteTeamChunkSize);
        candidateTeamInviteQueries.push({
          teamIds,
          query: firestore.collection('accessCodes')
            .where('type', '==', 'admin_invite')
            .where('teamId', 'in', teamIds)
            .limit(legacyCoachInviteEvidenceLimit + 1)
        });
      }
      // Candidate-team lifecycle evidence is stable across Auth email changes
      // and bounds reads to the resources that could invalidate this response.
      // Caller-wide email/usedBy history is neither necessary nor relevant: a
      // long-tenured coach can have hundreds of unrelated historical invites.
      settledCoachGrantEvidence = await Promise.allSettled(
        candidateTeamInviteQueries.map(({ query }) => query.get())
      );
      settledCoachGrantEvidence.forEach((result, index) => {
        const chunkTeamIds = candidateTeamInviteQueries[index].teamIds;
        if (result.status === 'rejected' || result.value.size > legacyCoachInviteEvidenceLimit) {
          coachGrantEvidenceIsIncomplete = true;
          chunkTeamIds.forEach((teamId) => teamsWithUnresolvedInviteEvidence.add(teamId));
          return;
        }
        result.value.docs.forEach((inviteDoc) => {
          const invite = inviteDoc.data() || {};
          const teamId = String(invite.teamId || '').trim();
          const usedBy = normalizeStablePrincipalUid(invite.usedBy);
          if (!teamId) return;
          // A caller-bound usedBy proves a revoked/stale accepted grant even when
          // that same caller originally generated the invite.
          if (usedBy === caller.uid) {
            teamsWithCallerBoundInviteEvidence.add(teamId);
            return;
          }
          // A valid stable usedBy belonging to another principal cannot be the
          // source of this caller's coachOf grant. generatedBy is intentionally
          // not evidence about the recipient: historical clients allowed a team
          // admin to issue an invite to themselves.
          if (usedBy) return;
          // An unbound or malformed row is deliberately fail-closed: historical
          // pre-transaction clients could write coachOf before marking the invite,
          // and after an Auth email change that orphan is indistinguishable from
          // another pending invite.
          teamsWithCallerBoundInviteEvidence.add(teamId);
        });
      });
    }
    legacyCoachCandidates.forEach((teamSnap) => {
      if (!teamsWithCallerBoundInviteEvidence.has(teamSnap.id)
        && !teamsWithUnresolvedInviteEvidence.has(teamSnap.id)) {
        teams.set(teamSnap.id, teamSnap);
      }
    });
    teams.discoveryQueryCount += settledCoachTeamSnaps.length;
    teams.successfulDiscoveryQueryCount += settledCoachTeamSnaps
      .filter((result) => result.status === 'fulfilled').length;
    teams.discoveryErrors.push(...settledCoachTeamSnaps
      .filter((result) => result.status === 'rejected')
      .map((result) => result.reason));
    teams.discoveryQueryCount += settledCoachGrantEvidence.length;
    teams.successfulDiscoveryQueryCount += settledCoachGrantEvidence
      .filter((result) => result.status === 'fulfilled').length;
    teams.discoveryErrors.push(...settledCoachGrantEvidence
      .filter((result) => result.status === 'rejected')
      .map((result) => result.reason));
    teams.isPartial = teams.isPartial === true
      || settledCoachTeamSnaps.some((result) => result.status === 'rejected')
      || coachGrantEvidenceIsIncomplete;
    if (teams.discoveryQueryCount > 0 && teams.successfulDiscoveryQueryCount === 0) {
      throw teams.discoveryErrors[0] || new Error('Managed team discovery failed.');
    }
    return teams;
  }

  function getCallableParentTeamScope(user = {}) {
    // parentTeamIds is the normalized, revocable source of truth once present.
    // Fall back to parentOf only for legacy profiles that have not received the
    // canonical field yet; unioning both can restore a revoked legacy link.
    const hasCanonicalTeamIds = Object.prototype.hasOwnProperty.call(user, 'parentTeamIds');
    const canonicalTeamIdsAreValid = Array.isArray(user.parentTeamIds);
    const legacyParentLinksAreValid = Array.isArray(user.parentOf);
    const rawTeamIds = hasCanonicalTeamIds
      ? (canonicalTeamIdsAreValid ? user.parentTeamIds : [])
      : (legacyParentLinksAreValid ? user.parentOf.map((link) => link?.teamId) : []);
    const normalizedTeamIds = rawTeamIds.map(normalizeStablePrincipalUid);
    return {
      teamIds: Array.from(new Set(normalizedTeamIds.filter(Boolean))),
      isPartial: (hasCanonicalTeamIds && !canonicalTeamIdsAreValid)
        || (!hasCanonicalTeamIds && user.parentOf !== undefined && !legacyParentLinksAreValid)
        || normalizedTeamIds.some((teamId) => !teamId)
    };
  }

  function hasCallableChatTeamAccess(caller, teamId, team = {}) {
    if (hasOpportunityTeamAdminAccess(caller, team)) return true;
    return getCallableParentTeamScope(caller.user).teamIds.includes(teamId);
  }

  async function runSettledWithConcurrencyLimit(items, limit, worker) {
    return runWithConcurrencyLimit(items, limit, async (item, index) => {
      try {
        return { status: 'fulfilled', value: await worker(item, index) };
      } catch (reason) {
        return { status: 'rejected', reason };
      }
    });
  }

  function normalizePlatformAdminDashboardPageSize(value) {
    const requested = Number(value);
    if (!Number.isFinite(requested)) return DEFAULT_PLATFORM_ADMIN_DASHBOARD_TEAM_PAGE_SIZE;
    return Math.min(MAX_PLATFORM_ADMIN_DASHBOARD_TEAM_PAGE_SIZE, Math.max(1, Math.trunc(requested)));
  }

  function normalizePlatformAdminDashboardCursor(value) {
    if (value == null || value === '') return null;
    if (typeof value !== 'string' || value !== value.trim() || value.length > 1500 || value.includes('/')) {
      throw new HttpsError('invalid-argument', 'The dashboard team cursor is invalid.');
    }
    return value;
  }

  async function listPlatformAdminTeamDocuments(caller, options = {}) {
    if (!isOpportunityPlatformAdmin(caller)) {
      throw new HttpsError('permission-denied', 'Platform admin access is required to load platform-wide teams.');
    }
    const pageSize = normalizePlatformAdminDashboardPageSize(options.pageSize);
    let cursor = normalizePlatformAdminDashboardCursor(options.cursor);
    const baseQuery = firestore.collection('teams')
      .select(...DASHBOARD_TEAM_FIELD_PATHS)
      .orderBy(documentId());
    const paginated = options.dashboardTeamPageVersion === 1;
    const pageDocs = [];
    let hasMore = false;
    let queryCount = 0;
    if (!paginated) {
      // Cached clients require the complete projection and filter visibility locally.
      const snapshot = await baseQuery.get();
      pageDocs.push(...snapshot.docs);
      queryCount = 1;
    } else {
      // Fill visible pages without an unbounded scan of archived inventory.
      // At most 3 * (pageSize + 1) projected documents are read per request.
      while (pageDocs.length < pageSize && queryCount < MAX_PLATFORM_ADMIN_DASHBOARD_SCAN_BATCHES) {
        let query = baseQuery;
        if (cursor) query = query.startAfter(cursor);
        const snapshot = await query.limit(pageSize + 1).get();
        queryCount += 1;
        hasMore = false;
        for (let index = 0; index < Math.min(pageSize, snapshot.docs.length); index += 1) {
          const teamSnap = snapshot.docs[index];
          cursor = teamSnap.id;
          if (isFamilyShareTeamActive(teamSnap.data() || {})) pageDocs.push(teamSnap);
          hasMore = index + 1 < snapshot.docs.length;
          if (pageDocs.length === pageSize) break;
        }
        if (!hasMore) break;
      }
    }
    const teams = new Map(pageDocs.map((teamSnap) => [teamSnap.id, teamSnap]));
    teams.discoveryQueryCount = queryCount;
    teams.successfulDiscoveryQueryCount = queryCount;
    teams.discoveryErrors = [];
    teams.isPartial = false;
    teams.hasMore = hasMore;
    teams.nextCursor = hasMore ? cursor : null;
    return teams;
  }

  async function listCallableParentTeamDocuments(caller) {
    const parentScope = getCallableParentTeamScope(caller.user);
    const parentTeamIdsAreIncomplete = parentScope.teamIds.length > MAX_DASHBOARD_PARENT_TEAMS;
    const parentTeamIds = parentScope.teamIds.slice(0, MAX_DASHBOARD_PARENT_TEAMS);
    const results = await runSettledWithConcurrencyLimit(
      parentTeamIds,
      MAX_CALLABLE_DISCOVERY_CONCURRENCY,
      (teamId) => firestore.doc(`teams/${teamId}`).get()
    );
    return {
      teamSnaps: results
        .filter((result) => result.status === 'fulfilled')
        .map((result) => result.value)
        .filter((teamSnap) => teamSnap.exists && hasCallableChatTeamAccess(caller, teamSnap.id, teamSnap.data() || {})),
      isPartial: parentScope.isPartial
        || parentTeamIdsAreIncomplete
        || results.some((result) => result.status === 'rejected')
    };
  }

  function serializeDashboardManagedTeamProfile(teamId, team = {}) {
    const summary = serializeStaffTeamProfile(teamId, team);
    if (!summary) return null;
    return {
      ...summary,
      ownerId: normalizeStablePrincipalUid(team.ownerId) || null
    };
  }

  async function listManagedTeamsHandler(data, context = {}) {
    const includeAllTeams = data?.includeAllTeams === true;
    const includeParentTeams = data?.includeParentTeams === true;
    const uid = requireOpportunityAuth(context);
    const staffSelectFields = includeParentTeams ? DASHBOARD_STAFF_TEAM_FIELD_PATHS : null;
    let prefetchedManagedTeamSnapshots = null;
    if (!includeAllTeams) {
      const emailVerified = context.auth.token?.email_verified === true;
      const rawTokenEmail = emailVerified ? String(context.auth.token?.email || '').trim() : '';
      prefetchedManagedTeamSnapshots = startOpportunityManagedTeamQueries({
        uid,
        emailVerified,
        rawEmail: rawTokenEmail,
        email: rawTokenEmail.toLowerCase()
      }, { selectFields: staffSelectFields });
    }
    const caller = getVerifiedEmailAuthorizationCaller(await getOpportunityCaller(context), context);
    if (includeAllTeams && !isOpportunityPlatformAdmin(caller)) {
      throw new HttpsError('permission-denied', 'Platform admin access is required to load platform-wide teams.');
    }
    if (includeAllTeams && data?.dashboardTeamPageVersion != null && data.dashboardTeamPageVersion !== 1) {
      throw new HttpsError('invalid-argument', 'Unsupported dashboard team page version.');
    }
    const includeChatMetadata = data?.includeChatMetadata === true;
    const [staffTeams, parentTeamResult] = await Promise.all([
      includeAllTeams
        ? listPlatformAdminTeamDocuments(caller, { pageSize: data?.pageSize, cursor: data?.cursor, dashboardTeamPageVersion: data?.dashboardTeamPageVersion })
        : listStaffTeamDocuments(caller, {
            selectFields: staffSelectFields,
            prefetchedSnapshots: prefetchedManagedTeamSnapshots
          }),
      !includeAllTeams && (includeParentTeams || includeChatMetadata)
        ? listCallableParentTeamDocuments(caller)
        : Promise.resolve({ teamSnaps: [], isPartial: false })
    ]);
    const conversationLimit = 100;
    const chatTeamDiscoveryPartial = includeChatMetadata && parentTeamResult.isPartial;
    const teamSnapsById = new Map();
    if (includeChatMetadata) {
      staffTeams.forEach((teamSnap) => {
        if (hasCallableChatTeamAccess(caller, teamSnap.id, teamSnap.data() || {})) {
          teamSnapsById.set(teamSnap.id, teamSnap);
        }
      });
      parentTeamResult.teamSnaps.forEach((teamSnap) => {
        teamSnapsById.set(teamSnap.id, teamSnap);
      });
    } else {
      staffTeams.forEach((teamSnap) => teamSnapsById.set(teamSnap.id, teamSnap));
    }
    const parentItems = includeParentTeams
      ? parentTeamResult.teamSnaps
        .filter((teamSnap) => !staffTeams.has(teamSnap.id))
        .map((teamSnap) => serializeStaffTeamProfile(teamSnap.id, teamSnap.data() || {}))
        .filter(Boolean)
        .sort((left, right) => String(left.name || '').localeCompare(String(right.name || '')))
      : [];
    const teamSnaps = Array.from(teamSnapsById.values());
    const conversationTeamSnaps = includeChatMetadata
      ? teamSnaps.slice(0, MAX_MANAGED_CHAT_METADATA_QUERIES)
      : [];
    const conversationReadLimits = allocateBoundedQueryReadLimits(
      conversationTeamSnaps.length,
      MAX_MANAGED_CHAT_METADATA_DOCUMENTS,
      conversationLimit + 1
    );
    const conversationResults = includeChatMetadata
      ? await runSettledWithConcurrencyLimit(
          conversationTeamSnaps,
          MAX_CALLABLE_DISCOVERY_CONCURRENCY,
          (teamSnap, index) => firestore.collection(`teams/${teamSnap.id}/chatConversations`)
            .limit(conversationReadLimits[index])
            .get()
        )
      : [];
    let chatMetadataPartial = false;
    if (includeChatMetadata && conversationTeamSnaps.length < teamSnaps.length) chatMetadataPartial = true;
    const items = teamSnaps
      .map((teamSnap, index) => {
        const team = teamSnap.data() || {};
        const canManage = hasOpportunityTeamAdminAccess(caller, team);
        const item = includeAllTeams || includeParentTeams
          ? (canManage
              ? serializeDashboardManagedTeamProfile(teamSnap.id, team)
              : serializeStaffTeamProfile(teamSnap.id, team))
          : (canManage
              ? serializeManagedTeamDocument(teamSnap.id, team)
              : serializeStaffTeamProfile(teamSnap.id, team));
        if (!item) return null;
        const conversationResult = conversationResults[index];
        if (includeChatMetadata && conversationResult?.status !== 'fulfilled') chatMetadataPartial = true;
        const conversationDocs = conversationResult?.status === 'fulfilled' ? conversationResult.value.docs : [];
        const conversationReadLimit = conversationReadLimits[index] || 0;
        if (
          includeChatMetadata &&
          conversationResult?.status === 'fulfilled' &&
          conversationDocs.length >= conversationReadLimit &&
          conversationReadLimit <= conversationLimit
        ) chatMetadataPartial = true;
        if (conversationDocs.length > conversationLimit) chatMetadataPartial = true;
        const chatConversations = conversationDocs.slice(0, conversationLimit).map((conversationSnap) => {
          const conversation = conversationSnap.data() || {};
          const conversationId = String(conversationSnap.id || '').trim();
          if (!conversationId || conversationId.includes('/') || conversationId.length > 1500) return null;
          if (!canProjectChatConversation({
            callerUid: caller.uid,
            callerEmail: caller.email,
            canManageTeam: canManage,
            hasTeamChatAccess: hasCallableChatTeamAccess(caller, teamSnap.id, team),
            conversationId,
            conversation
          })) return null;
          return {
            id: conversationId,
            type: cleanOpportunityText(conversation.type, 32) || null,
            updatedAt: conversation.updatedAt || null,
            lastMessageAt: conversation.lastMessageAt || conversation.latestMessageAt || null
          };
        }).filter(Boolean);
        return {
          ...item,
          name: cleanOpportunityText(item.name || item.teamName, 160) || 'Team',
          ...(includeChatMetadata ? { chatAccessVerified: true } : {}),
          ...(chatConversations.length > 0 ? { chatConversations } : {})
        };
      })
      .filter(Boolean)
      .sort(includeAllTeams
        ? (left, right) => String(left.id || '').localeCompare(String(right.id || ''))
        : (left, right) => String(left.name || '').localeCompare(String(right.name || '')));
    return {
      items,
      ...(includeParentTeams ? { parentItems } : {}),
      dashboardTeamLoadVersion: DASHBOARD_TEAM_LOAD_VERSION,
      includesAllTeams: includeAllTeams && staffTeams.hasMore !== true && !data?.cursor,
      nextCursor: includeAllTeams ? staffTeams.nextCursor : null,
      hasMore: includeAllTeams ? staffTeams.hasMore === true : false,
      isPartial: staffTeams.isPartial === true
        || (includeParentTeams && parentTeamResult.isPartial)
        || chatTeamDiscoveryPartial
        || chatMetadataPartial
    };
  }

  return { listManagedTeamsHandler, listOpportunityManagedTeamDocuments, hasCallableChatTeamAccess };
}

module.exports = {
  createPublicTeamDiscovery,
  createManagedTeamDiscovery,
  allocateBoundedQueryReadLimits,
  MAX_CALLABLE_DISCOVERY_CONCURRENCY,
  normalizeStablePrincipalUid
};
