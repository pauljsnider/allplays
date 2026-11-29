import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import publicTeamApiCore from '../../functions/public-team-api-core.cjs';
import {
    DomainError,
    getWriteActionCatalog,
    validateWriteActionArguments,
    loadManagedTeamsFromCallable,
    loadPublicTeamCalendarProjection,
    resolveUserContext,
    listMyTeams,
    getFamilySchedule,
    getGameSummary
} from '../../services/chatgpt-mcp/src/core.js';
import {
    createIdentityResolver,
    extractBearerToken,
    decodeJwtPayload
} from '../../services/chatgpt-mcp/src/identity.js';
import {
    encodeValue,
    decodeValue,
    decodeFields,
    buildStructuredQuery,
    createUserDb
} from '../../services/chatgpt-mcp/src/firestoreRest.js';

const { parsePublicGamesQuery } = publicTeamApiCore;

// Minimal fake of the db interface core.js uses (same surface as the
// firestoreRest adapter): doc(path).get(), collection(path).where().select()...get().
// Set docs[path] = DENIED to simulate a Firestore-rules denial.
const DENIED = Symbol('permission-denied');

function fakeDb({ docs = {}, queries = {} } = {}) {
    return {
        doc(path) {
            return {
                async get() {
                    const data = docs[path];
                    if (data === DENIED) throw new DomainError('permission_denied', 'You do not have access to this data.');
                    return {
                        exists: data !== undefined,
                        id: path.split('/').pop(),
                        data: () => data
                    };
                }
            };
        },
        collection(path) {
            const makeQuery = (options) => ({
                where(field, op, value) {
                    return makeQuery({ ...options, filters: [...options.filters, { field, op, value }] });
                },
                orderBy(field, direction = 'asc') {
                    return makeQuery({ ...options, orderBy: { field, direction } });
                },
                select(...fields) {
                    return makeQuery({ ...options, select: fields.flat() });
                },
                limit(count) {
                    return makeQuery({ ...options, limit: count });
                },
                async get() {
                    const resolver = queries[path];
                    if (resolver === DENIED) throw new DomainError('permission_denied', 'You do not have access to this data.');
                    const rows = resolver ? resolver(options.filters, options) : [];
                    const limitedRows = Number.isInteger(options.limit) ? rows.slice(0, options.limit) : rows;
                    return {
                        docs: limitedRows.map(({ id, data }) => ({
                            id,
                            data: () => options.select.length
                                ? Object.fromEntries(options.select
                                    .filter((field) => Object.hasOwn(data, field))
                                    .map((field) => [field, data[field]]))
                                : data
                        }))
                    };
                }
            });
            return makeQuery({ filters: [], orderBy: null, select: [], limit: null });
        }
    };
}

const parentIdentity = { uid: 'parent-1', email: 'Parent@Example.com' };

describe('chatgpt-mcp write-action catalog', () => {
    it('contains every canonical action exactly once with discovery metadata', () => {
        const expectedNames = [
            'apply_roster_import', 'apply_schedule_import', 'cancel_ride_request', 'cancel_schedule_event',
            'claim_assignment', 'complete_game_wrapup', 'create_family_share_link', 'create_household_invite',
            'create_ride_offer', 'create_schedule_event', 'create_team', 'create_team_fee', 'invite_roster_parent',
            'invite_team_admin', 'manage_schedule_assignment', 'mark_player_incentive_paid',
            'mark_practice_packet_complete', 'prepare_resource_packet', 'release_assignment', 'request_ride_spot',
            'resend_roster_parent_invite', 'retire_player_incentive_rule', 'review_registration',
            'revoke_family_share_link', 'save_player_incentive_rule', 'save_practice_attendance',
            'save_practice_packet', 'save_practice_timeline', 'save_stat_configuration', 'save_team_tracking_item',
            'send_rsvp_reminder', 'send_team_email', 'send_team_message', 'set_player_incentive_cap',
            'set_player_tracking_status', 'set_ride_offer_status', 'set_team_drill_favorite',
            'submit_access_request', 'toggle_player_incentive_rule', 'update_family_share_calendars',
            'update_game_score', 'update_player_profile', 'update_rsvp', 'update_rsvps_for_children',
            'update_schedule_event', 'update_team_settings'
        ];
        const catalog = getWriteActionCatalog();

        expect(catalog.map(({ name }) => name)).toEqual(expectedNames);
        expect(new Set(catalog.map(({ name }) => name)).size).toBe(expectedNames.length);
        for (const entry of catalog) {
            expect(entry.name).toEqual(expect.any(String));
            expect(entry.teamScoped).toEqual(expect.any(Boolean));
            expect(entry.description).toEqual(expect.any(String));
            expect(entry.description.trim()).not.toBe('');
        }
    });

    it('defines and enforces a validated schema for every canonical action', () => {
        const catalog = getWriteActionCatalog();
        for (const definition of catalog) {
            const schema = definition.inputSchema;
            expect(schema).toMatchObject({ type: 'object', additionalProperties: true });
            expect(schema.required.length).toBeGreaterThan(0);
            const valid = {};
            for (const [key, property] of Object.entries(schema.properties)) {
                const types = Array.isArray(property.type) ? property.type : [property.type];
                valid[key] = types.includes('array') ? []
                    : types.includes('boolean') ? true
                        : types.includes('number') ? 1
                            : types.includes('object') ? {} : 'value';
            }
            for (const [discriminator, cases] of Object.entries(schema.requiredBy || {})) {
                valid[discriminator] = Object.keys(cases)[0];
            }
            for (const alternatives of schema.anyOf || []) valid[alternatives[0]] = 'value';
            expect(() => validateWriteActionArguments(definition, valid)).not.toThrow();
            const missing = { ...valid };
            delete missing[schema.required[0]];
            expect(() => validateWriteActionArguments(definition, missing)).toThrowError(
                expect.objectContaining({ code: 'invalid_argument', details: expect.any(Array) })
            );
            const malformed = { ...valid, [schema.required[0]]: 42 };
            expect(() => validateWriteActionArguments(definition, malformed)).toThrowError(
                expect.objectContaining({ code: 'invalid_argument' })
            );
        }
    });

    it('rejects malformed documented optional and action-specific inputs', () => {
        const catalog = new Map(getWriteActionCatalog().map((definition) => [definition.name, definition]));
        const documentedFieldsByAction = {
            create_family_share_link: { extraCalendarUrls: 'array' },
            create_household_invite: { displayName: 'string', relation: 'string' },
            create_ride_offer: { note: 'string' },
            create_team: { zip: 'string', isPublic: 'boolean' },
            create_team_fee: {
                dueDate: 'string', recipientIds: 'array', applyToWholeRoster: 'boolean', installmentPlan: 'object'
            },
            manage_schedule_assignment: { role: 'string', currentRole: 'string' },
            mark_practice_packet_complete: { childId: 'string', playerId: 'string', playerName: 'string' },
            prepare_resource_packet: {
                title: 'string', url: 'string', teachingPoint: 'string', resourceId: 'string', drillId: 'string',
                resourceIds: 'array', playerIds: 'array', resourceVersions: 'array', notes: 'string',
                practiceId: 'string', dueAt: 'string', timeZone: 'string', assignmentId: 'string', notify: 'boolean'
            },
            request_ride_spot: { childId: 'string', playerId: 'string' },
            review_registration: { playerId: 'string', decisionNote: 'string' },
            save_player_incentive_rule: { threshold: 'number', thresholdOp: 'string' },
            save_practice_timeline: { sessionId: 'string', title: 'string', date: 'string', location: 'string' },
            save_team_tracking_item: {
                itemId: 'string', description: 'string', dueDate: 'string', required: 'boolean'
            },
            send_team_email: { recipientIds: 'array' },
            update_player_profile: {
                emergencyContactName: 'string', emergencyContactPhone: 'string', medicalInfo: 'string'
            },
            update_rsvp: { childId: 'string', playerId: 'string', note: 'string' },
            update_rsvps_for_children: { note: 'string' },
            update_schedule_event: {
                input: 'object', opponent: 'string', title: 'string', startDate: 'string', startsAt: 'string',
                date: 'string', time: 'string', startTime: 'string', timeZone: 'string', timezone: 'string',
                endDate: 'string', endsAt: 'string', location: 'string', arrivalTime: 'string', arrival: 'string',
                isHome: 'boolean', notes: 'string', statTrackerConfigId: 'string', competitionType: 'string',
                countsTowardSeasonRecord: 'boolean', opponentTeamId: 'string', opponentTeamName: 'string',
                opponentTeamPhoto: 'string', scheduleNotifications: 'object', recurrence: 'object', scope: 'string',
                instanceDate: 'string', trackingEngine: 'string'
            }
        };
        const validValue = {
            string: 'value', number: 1, boolean: true, array: [], object: {}
        };
        const malformedValue = {
            string: {}, number: {}, boolean: {}, array: {}, object: []
        };

        for (const [action, documentedFields] of Object.entries(documentedFieldsByAction)) {
            const definition = catalog.get(action);
            const { inputSchema: schema } = definition;
            const base = Object.fromEntries(schema.required.map((key) => {
                const type = Array.isArray(schema.properties[key].type)
                    ? schema.properties[key].type[0]
                    : schema.properties[key].type;
                return [key, validValue[type]];
            }));
            for (const [discriminator, cases] of Object.entries(schema.requiredBy || {})) {
                const [value, required] = Object.entries(cases)[0];
                base[discriminator] = value;
                for (const key of required) {
                    const type = Array.isArray(schema.properties[key].type)
                        ? schema.properties[key].type[0]
                        : schema.properties[key].type;
                    base[key] = validValue[type];
                }
            }
            for (const alternatives of schema.anyOf || []) {
                const key = alternatives[0];
                const type = Array.isArray(schema.properties[key].type)
                    ? schema.properties[key].type[0]
                    : schema.properties[key].type;
                base[key] = validValue[type];
            }
            for (const [field, type] of Object.entries(documentedFields)) {
                expect(schema.properties[field], `${action}.${field}`).toEqual({ type });
                expect(() => validateWriteActionArguments(definition, {
                    ...base, [field]: validValue[type]
                }), `${action}.${field} valid`).not.toThrow();
                expect(() => validateWriteActionArguments(definition, {
                    ...base, [field]: malformedValue[type]
                }), `${action}.${field} malformed`).toThrowError(
                    expect.objectContaining({ code: 'invalid_argument' })
                );
            }
        }
    });

    it('requires the documented inputs for each resource packet action', () => {
        const definition = getWriteActionCatalog().find(({ name }) => name === 'prepare_resource_packet');
        const cases = {
            saveResource: { title: 'Footwork', url: 'https://example.com/footwork' },
            saveDraft: { title: 'At-home practice', resourceIds: ['resource-1'], playerIds: ['player-1'] },
            publish: { assignmentId: 'assignment-1', notify: false }
        };

        expect(definition.inputSchema.requiredBy).toEqual({
            action: {
                saveResource: ['title', 'url'],
                saveDraft: ['title', 'resourceIds', 'playerIds'],
                publish: ['assignmentId', 'notify']
            }
        });
        for (const [action, actionArguments] of Object.entries(cases)) {
            const valid = { teamId: 'team-1', action, ...actionArguments };
            expect(() => validateWriteActionArguments(definition, valid), action).not.toThrow();
            for (const field of definition.inputSchema.requiredBy.action[action]) {
                const missing = { ...valid };
                delete missing[field];
                expect(() => validateWriteActionArguments(definition, missing), `${action}.${field}`).toThrowError(
                    expect.objectContaining({
                        code: 'invalid_argument',
                        details: expect.arrayContaining([expect.objectContaining({ path: [field] })])
                    })
                );
            }
        }
        expect(() => validateWriteActionArguments(definition, {
            teamId: 'team-1', action: 'unknown'
        })).toThrowError(expect.objectContaining({
            code: 'invalid_argument',
            details: expect.arrayContaining([expect.objectContaining({ path: ['action'] })])
        }));
    });

    it('accepts every documented alternative input field', () => {
        const catalog = new Map(getWriteActionCatalog().map((definition) => [definition.name, definition]));
        const alternativesByAction = {
            apply_roster_import: [['teamId', 'teamName']],
            apply_schedule_import: [['teamId', 'teamName']],
            create_schedule_event: [['teamId', 'teamName']],
            invite_team_admin: [['teamId', 'teamName']],
            save_stat_configuration: [['teamId', 'teamName']],
            save_team_tracking_item: [['teamId', 'teamName']],
            send_team_email: [['teamId', 'teamName']],
            set_player_tracking_status: [['teamId', 'teamName'], ['playerId', 'playerName']],
            update_team_settings: [['teamId', 'teamName']],
            create_team: [['name', 'teamName']],
            invite_roster_parent: [['playerId', 'playerName']],
            resend_roster_parent_invite: [['playerId', 'playerName']],
            mark_player_incentive_paid: [['playerId', 'playerName'], ['amountCents', 'amount']],
            save_player_incentive_rule: [['playerId', 'playerName'], ['amountCents', 'amount']],
            set_player_incentive_cap: [['playerId', 'playerName'], ['maxPerGameCents', 'maxPerGameAmount']],
            send_team_message: [['teamId', 'teamName'], ['text', 'message']]
        };
        const valueFor = (property) => {
            const types = Array.isArray(property.type) ? property.type : [property.type];
            return types.includes('array') ? []
                : types.includes('boolean') ? true
                    : types.includes('number') ? 1
                        : types.includes('object') ? {} : 'value';
        };
        const validWith = (definition, selectedAlternatives) => {
            const { inputSchema: schema } = definition;
            const input = Object.fromEntries(schema.required.map((key) => [key, valueFor(schema.properties[key])]));
            for (const alternatives of schema.anyOf || []) {
                const selected = selectedAlternatives.find((key) => alternatives.includes(key)) || alternatives[0];
                input[selected] = valueFor(schema.properties[selected]);
            }
            return input;
        };

        for (const [action, groups] of Object.entries(alternativesByAction)) {
            const definition = catalog.get(action);
            for (const group of groups) {
                for (const key of group) {
                    const selected = groups.map((candidate) => candidate === group ? key : candidate[0]);
                    expect(() => validateWriteActionArguments(definition, validWith(definition, selected)), `${action}.${key}`).not.toThrow();
                }
            }
        }
    });

    it('rejects malformed alternative identifiers and missing mutation targets', () => {
        const catalog = new Map(getWriteActionCatalog().map((definition) => [definition.name, definition]));
        const identifiersByAction = {
            complete_game_wrapup: ['gameId', 'eventId'],
            mark_player_incentive_paid: ['playerId', 'playerName'],
            retire_player_incentive_rule: ['playerId', 'playerName'],
            save_player_incentive_rule: ['playerId', 'playerName'],
            set_player_incentive_cap: ['playerId', 'playerName'],
            set_player_tracking_status: ['playerId', 'playerName'],
            toggle_player_incentive_rule: ['playerId', 'playerName']
        };
        const baseArguments = (definition) => Object.fromEntries(definition.inputSchema.required.map((key) => {
            const property = definition.inputSchema.properties[key];
            const types = Array.isArray(property.type) ? property.type : [property.type];
            const value = types.includes('array') ? []
                : types.includes('boolean') ? true
                    : types.includes('number') ? 1
                        : types.includes('object') ? {} : 'value';
            return [key, value];
        }));

        for (const [action, identifiers] of Object.entries(identifiersByAction)) {
            const definition = catalog.get(action);
            for (const identifier of identifiers) {
                for (const malformed of [42, {}]) {
                    const input = baseArguments(definition);
                    for (const alternatives of definition.inputSchema.anyOf || []) {
                        const selected = alternatives.includes(identifier) ? identifier : alternatives[0];
                        input[selected] = selected === identifier ? malformed : 'value';
                    }
                    expect(() => validateWriteActionArguments(definition, input), `${action}.${identifier}`).toThrowError(
                        expect.objectContaining({ code: 'invalid_argument' })
                    );
                }
            }
        }

        const householdInvite = catalog.get('create_household_invite');
        expect(() => validateWriteActionArguments(householdInvite, { email: 'parent@example.com' })).toThrowError(
            expect.objectContaining({ code: 'invalid_argument' })
        );
        expect(() => validateWriteActionArguments(householdInvite, { email: 'parent@example.com', teamId: 'team-1' })).toThrowError(
            expect.objectContaining({ code: 'invalid_argument' })
        );
        expect(() => validateWriteActionArguments(householdInvite, { email: 'parent@example.com', playerId: 'player-1' })).toThrowError(
            expect.objectContaining({ code: 'invalid_argument' })
        );
        expect(() => validateWriteActionArguments(householdInvite, {
            email: 'parent@example.com', teamId: 'team-1', playerId: 'player-1'
        })).not.toThrow();
        expect(() => validateWriteActionArguments(householdInvite, {
            email: 'parent@example.com', playerKey: 'team-1:player-1'
        })).not.toThrow();

        const updateScore = catalog.get('update_game_score');
        const score = { teamId: 'team-1', homeScore: 1, awayScore: 0 };
        expect(() => validateWriteActionArguments(updateScore, score)).toThrowError(
            expect.objectContaining({ code: 'invalid_argument' })
        );
        expect(() => validateWriteActionArguments(updateScore, { ...score, eventId: 'event-1' })).not.toThrow();
        expect(() => validateWriteActionArguments(updateScore, { ...score, gameId: 'game-1' })).not.toThrow();
    });
});

function parentDb(extra = {}) {
    return fakeDb({
        docs: {
            'users/parent-1': {
                email: 'parent@example.com',
                parentOf: [{ teamId: 'team-a', playerId: 'player-1' }]
            },
            'teams/team-a': { name: 'Wildcats', ownerId: 'coach-9', sport: 'Baseball' },
            'teams/team-a/players/player-1': {
                name: 'Sam',
                number: 12,
                birthDate: '2015-01-01',
                medicalNotes: 'private'
            },
            ...extra.docs
        },
        queries: {
            teams: () => [],
            ...extra.queries
        }
    });
}

describe('chatgpt-mcp core: resolveUserContext', () => {
    it('loads legacy managed teams through the authenticated server-filtered callable', async () => {
        const fetchImpl = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({
                result: {
                    items: [{
                        id: 'legacy-team',
                        name: 'Legacy',
                        ownerEmail: 'Coach@Example.com',
                        ownerEmailLower: 'coach@example.com'
                    }],
                    isPartial: false
                }
            })
        });
        const managedTeamResult = await loadManagedTeamsFromCallable({
            projectId: 'all-plays-prod',
            idToken: 'user-id-token',
            fetchImpl
        });
        const db = fakeDb({
            docs: { 'users/coach-1': { email: 'coach@example.com' } },
            queries: { teams: () => { throw new Error('Client team discovery must not run.'); } }
        });

        const context = await resolveUserContext(
            db,
            { uid: 'coach-1', email: 'coach@example.com' },
            { managedTeams: managedTeamResult.teams }
        );

        expect(fetchImpl).toHaveBeenCalledWith(
            'https://us-central1-all-plays-prod.cloudfunctions.net/listManagedTeams',
            expect.objectContaining({
                method: 'POST',
                headers: expect.objectContaining({ Authorization: 'Bearer user-id-token' }),
                body: JSON.stringify({ data: {} })
            })
        );
        expect(managedTeamResult.isPartial).toBe(false);
        expect([...context.teams.get('legacy-team').roles]).toEqual(['owner']);
    });

    it('preserves the callable partial marker so MCP tools can fail closed', async () => {
        const result = await loadManagedTeamsFromCallable({
            projectId: 'all-plays-prod',
            idToken: 'user-id-token',
            fetchImpl: vi.fn().mockResolvedValue({
                ok: true,
                json: async () => ({ result: { items: [{ id: 'team-1' }], isPartial: true } })
            })
        });

        expect(result).toEqual({ teams: [{ id: 'team-1' }], isPartial: true });
    });

    it('identifies a missing callable so a pre-rollout server can use rules-scoped discovery', async () => {
        await expect(loadManagedTeamsFromCallable({
            projectId: 'all-plays-prod',
            idToken: 'user-id-token',
            fetchImpl: vi.fn().mockResolvedValue({ status: 404, ok: false, json: async () => ({}) })
        })).rejects.toMatchObject({ code: 'not_found' });

        await expect(loadManagedTeamsFromCallable({
            projectId: 'all-plays-prod',
            idToken: 'user-id-token',
            fetchImpl: vi.fn().mockResolvedValue({
                status: 404,
                ok: false,
                json: async () => { throw new SyntaxError('non-callable response'); }
            })
        })).rejects.toMatchObject({ code: 'not_found' });
    });

    it.each([
        ['callable domain NOT_FOUND', 404, { error: { status: 'NOT_FOUND', message: 'Domain object missing.' } }],
        ['404 with an error marker', 404, { error: 'upstream route rejected the request' }],
        ['unauthorized', 401, { error: { status: 'UNAUTHENTICATED' } }],
        ['forbidden', 403, { error: { status: 'PERMISSION_DENIED' } }],
        ['rate limited', 429, { error: { status: 'RESOURCE_EXHAUSTED' } }],
        ['server failure', 500, { error: { status: 'INTERNAL' } }],
        ['non-404 domain NOT_FOUND', 400, { error: { status: 'NOT_FOUND' } }]
    ])('fails closed for %s managed-team responses', async (_label, status, payload) => {
        await expect(loadManagedTeamsFromCallable({
            projectId: 'all-plays-prod',
            idToken: 'user-id-token',
            fetchImpl: vi.fn().mockResolvedValue({
                status,
                ok: false,
                json: async () => payload
            })
        })).rejects.toMatchObject({ code: 'unavailable' });
    });

    it('fails closed for network failures and malformed successful responses', async () => {
        await expect(loadManagedTeamsFromCallable({
            projectId: 'all-plays-prod',
            idToken: 'user-id-token',
            fetchImpl: vi.fn().mockRejectedValue(new Error('network down'))
        })).rejects.toMatchObject({ code: 'unavailable' });

        await expect(loadManagedTeamsFromCallable({
            projectId: 'all-plays-prod',
            idToken: 'user-id-token',
            fetchImpl: vi.fn().mockResolvedValue({
                status: 200,
                ok: true,
                json: async () => { throw new SyntaxError('malformed success'); }
            })
        })).rejects.toMatchObject({ code: 'unavailable' });
    });

    it('derives parent role and linked players from users/{uid}.parentOf', async () => {
        const context = await resolveUserContext(parentDb(), parentIdentity);
        expect(context.uid).toBe('parent-1');
        expect(context.isGlobalAdmin).toBe(false);
        const entry = context.teams.get('team-a');
        expect([...entry.roles]).toEqual(['parent']);
        expect([...entry.linkedPlayerIds]).toEqual(['player-1']);
    });

    it('derives owner and admin roles from teams queries with lowercased email', async () => {
        let adminEmailQueried = null;
        const db = fakeDb({
            docs: { 'users/coach-1': { email: 'Coach@Example.com' } },
            queries: {
                teams: (filters) => {
                    const byOwner = filters.find((f) => f.field === 'ownerId');
                    if (byOwner) return [{ id: 'team-own', data: { name: 'Owned', ownerId: 'coach-1' } }];
                    const byAdmin = filters.find((f) => f.field === 'adminEmails');
                    if (byAdmin) {
                        adminEmailQueried = byAdmin.value;
                        return [{ id: 'team-adm', data: { name: 'Helped' } }];
                    }
                    throw new DomainError('permission_denied', 'Legacy owner lookup denied.');
                }
            }
        });
        const context = await resolveUserContext(db, { uid: 'coach-1', email: 'Coach@Example.com' });
        expect(adminEmailQueried).toBe('coach@example.com');
        expect([...context.teams.get('team-own').roles]).toEqual(['owner']);
        expect([...context.teams.get('team-adm').roles]).toEqual(['admin']);
    });

    it('derives legacy ownership from ownerEmail and ownerEmailLower', async () => {
        const queried = [];
        const db = fakeDb({
            docs: { 'users/coach-1': { email: 'Coach@Example.com' } },
            queries: {
                teams: (filters) => {
                    const filter = filters[0];
                    queried.push([filter.field, filter.value]);
                    if (filter.field === 'ownerEmail' && filter.value === 'Coach@Example.com') {
                        return [{ id: 'team-legacy-case', data: { name: 'Legacy case', ownerEmail: 'Coach@Example.com' } }];
                    }
                    if (filter.field === 'ownerEmailLower') {
                        return [{ id: 'team-legacy-lower', data: { name: 'Legacy lower', ownerEmailLower: 'coach@example.com' } }];
                    }
                    return [];
                }
            }
        });

        const context = await resolveUserContext(db, { uid: 'coach-1', email: 'Coach@Example.com' });

        expect(queried).toContainEqual(['ownerEmail', 'Coach@Example.com']);
        expect(queried).toContainEqual(['ownerEmail', 'coach@example.com']);
        expect(queried).toContainEqual(['ownerEmailLower', 'coach@example.com']);
        expect([...context.teams.get('team-legacy-case').roles]).toEqual(['owner']);
        expect([...context.teams.get('team-legacy-lower').roles]).toEqual(['owner']);
    });

    it('rejects conflicting legacy owner aliases for an explicit authenticated email', async () => {
        const db = fakeDb({
            docs: { 'users/former-owner': { email: 'former@example.com' } },
            queries: {
                teams: (filters) => {
                    const filter = filters[0];
                    if (filter.field === 'ownerEmail' || filter.field === 'ownerEmailLower') {
                        return [{
                            id: 'conflicting-team',
                            data: {
                                ownerEmail: 'current@example.com',
                                ownerEmailLower: 'former@example.com'
                            }
                        }];
                    }
                    return [];
                }
            }
        });

        const context = await resolveUserContext(db, { uid: 'former-owner', email: 'former@example.com' });
        expect(context.teams.has('conflicting-team')).toBe(false);
    });

    it('does not use a stale profile email when the authenticated email is absent', async () => {
        const teamQuery = vi.fn(() => []);
        const db = fakeDb({
            docs: { 'users/former-owner': { email: 'former@example.com', profileEmail: 'former@example.com' } },
            queries: { teams: teamQuery }
        });

        const context = await resolveUserContext(db, { uid: 'former-owner', email: '' });

        expect(context.teams.size).toBe(0);
        expect(teamQuery).not.toHaveBeenCalledWith(expect.arrayContaining([
            expect.objectContaining({ field: 'ownerEmail' })
        ]));
    });

    it('does not derive ownership from stale owner email aliases when a canonical owner exists', async () => {
        const db = fakeDb({
            docs: { 'users/former-owner': { email: 'Former@Example.com' } },
            queries: {
                teams: (filters) => {
                    const filter = filters[0];
                    if (filter.field === 'ownerEmail' || filter.field === 'ownerEmailLower') {
                        return [{
                            id: 'reassigned-team',
                            data: {
                                name: 'Reassigned',
                                ownerId: 'current-owner',
                                ownerEmail: 'Former@Example.com',
                                ownerEmailLower: 'former@example.com'
                            }
                        }];
                    }
                    return [];
                }
            }
        });

        const context = await resolveUserContext(db, { uid: 'former-owner', email: 'Former@Example.com' });

        expect(context.teams.has('reassigned-team')).toBe(false);
    });

    it('keeps canonical and admin teams when legacy owner-email queries are denied by rules', async () => {
        const db = fakeDb({
            docs: { 'users/coach-1': { email: 'coach@example.com' } },
            queries: {
                teams: (filters) => {
                    const filter = filters[0];
                    if (filter.field === 'ownerId') {
                        return [{ id: 'owned-team', data: { ownerId: 'coach-1' } }];
                    }
                    if (filter.field === 'adminEmails') {
                        return [{ id: 'admin-team', data: { ownerId: 'other-owner', adminEmails: ['coach@example.com'] } }];
                    }
                    throw new DomainError('permission_denied', 'Legacy owner lookup denied.');
                }
            }
        });

        const context = await resolveUserContext(db, { uid: 'coach-1', email: 'coach@example.com' });

        expect([...context.teams.get('owned-team').roles]).toEqual(['owner']);
        expect([...context.teams.get('admin-team').roles]).toEqual(['admin']);
    });

    it('propagates transient legacy ownership query failures', async () => {
        const db = fakeDb({
            docs: { 'users/coach-1': { email: 'coach@example.com' } },
            queries: { teams: (filters) => {
                if (filters[0]?.field === 'ownerEmailLower') throw new Error('network unavailable');
                return [];
            } }
        });
        await expect(resolveUserContext(db, { uid: 'coach-1', email: 'coach@example.com' }))
            .rejects.toThrow('network unavailable');
    });

    it('keeps private parent teams when direct team reads are denied by rules', async () => {
        const db = parentDb({
            docs: {
                'users/parent-1': {
                    email: 'parent@example.com',
                    parentOf: [{ teamId: 'team-private', playerId: 'player-x' }],
                    parentTeamIds: ['team-private'],
                    parentPlayerKeys: ['team-private::player-x']
                },
                'teams/team-private': DENIED
            }
        });
        const context = await resolveUserContext(db, parentIdentity);
        const entry = context.teams.get('team-private');
        expect([...entry.roles]).toEqual(['parent']);
        expect([...entry.linkedPlayerIds]).toEqual(['player-x']);
        expect(entry.team).toEqual({});
    });

    it('derives parent scope from normalized access keys when parentOf is empty', async () => {
        const db = parentDb({
            docs: {
                'users/parent-1': {
                    email: 'parent@example.com',
                    parentOf: [],
                    parentTeamIds: ['team-a'],
                    parentPlayerKeys: ['team-a::player-1', 'invalid-key']
                }
            }
        });
        const context = await resolveUserContext(db, parentIdentity);
        expect([...context.teams.get('team-a').roles]).toEqual(['parent']);
        expect([...context.teams.get('team-a').linkedPlayerIds]).toEqual(['player-1']);
    });

    it('rejects a missing uid as unauthenticated', async () => {
        await expect(resolveUserContext(parentDb(), {})).rejects.toMatchObject({ code: 'unauthenticated' });
    });
});

describe('chatgpt-mcp core: listMyTeams', () => {
    it('returns only whitelisted player fields (no birth date or medical notes)', async () => {
        const db = parentDb();
        const context = await resolveUserContext(db, parentIdentity);
        const { teams } = await listMyTeams(db, context);
        expect(teams).toHaveLength(1);
        expect(teams[0].roles).toEqual(['parent']);
        expect(teams[0].linkedPlayers).toEqual([{ playerId: 'player-1', name: 'Sam', number: 12 }]);
        expect(JSON.stringify(teams)).not.toContain('medical');
        expect(JSON.stringify(teams)).not.toContain('birthDate');
    });
});

describe('chatgpt-mcp core: getFamilySchedule', () => {
    function scheduleDb(
        calendarEventUid = 'teamsnap-tracked-game__2026-07-25T17:00:00.000Z',
        trackedGameOverrides = {},
        queryLog = []
    ) {
        return parentDb({
            docs: {
                'teams/team-a/games/game-1/rsvps/parent-1': {
                    response: 'going',
                    playerIds: ['player-1', 'player-other-team'],
                    note: 'private rsvp note'
                }
            },
            queries: {
                teams: () => [],
                'teams/team-a/games': (filters, options) => {
                    queryLog.push(options);
                    const all = [
                        { id: 'game-1', data: { type: 'game', date: new Date('2026-07-25T17:00:00Z'), opponent: 'Hawks', location: 'Field 2', calendarEventUid, privateNotes: 'secret', rsvpSummary: { going: 5, notResponded: 3, coachOnly: 'x' }, ...trackedGameOverrides } },
                        { id: 'practice-1', data: { type: 'practice', date: new Date('2026-07-27T22:30:00Z') } },
                        { id: 'game-end-date', data: { type: 'game', date: new Date('2026-07-31T17:00:00Z') } },
                        { id: 'game-out-of-range', data: { type: 'game', date: new Date('2026-09-01T17:00:00Z') } }
                    ];
                    if (!filters.length) return all;
                    const start = filters.find((f) => f.op === '>=').value;
                    const end = filters.find((f) => f.op === '<=').value;
                    return all.filter(({ data }) => data.date >= start && data.date <= end);
                }
            }
        });
    }

    it('returns range-filtered, whitelisted events with the caller\'s own RSVP', async () => {
        const db = scheduleDb();
        const context = await resolveUserContext(db, parentIdentity);
        const result = await getFamilySchedule(db, context, { startDate: '2026-07-24', endDate: '2026-07-31' });

        expect(result.events.map((e) => e.gameId)).toEqual(['game-1', 'practice-1', 'game-end-date']);
        const game = result.events[0];
        expect(game.opponent).toBe('Hawks');
        expect(game.rsvpSummary).toEqual({ going: 5, notResponded: 3 });
        expect(game.myRsvp.response).toBe('going');
        // RSVP player ids are filtered to the caller's linked players.
        expect(game.myRsvp.playerIds).toEqual(['player-1']);
        expect(game.deepLink).toContain('live-game-overlay.html?teamId=team-a&gameId=game-1');
        const serialized = JSON.stringify(result);
        expect(serialized).not.toContain('secret');
        expect(serialized).not.toContain('private rsvp note');
    });

    it('defaults missing RSVPs to not_responded', async () => {
        const db = scheduleDb();
        const context = await resolveUserContext(db, parentIdentity);
        const result = await getFamilySchedule(db, context, { startDate: '2026-07-24', endDate: '2026-07-31' });
        expect(result.events[1].myRsvp).toEqual({ response: 'not_responded', playerIds: [] });
    });

    it('includes a TeamSnap-only next game without leaking its source or advertising a game-summary id', async () => {
        const db = scheduleDb();
        const context = await resolveUserContext(db, parentIdentity);
        const loadCalendarProjection = vi.fn(async () => [{
            id: 'teamsnap-next-game',
            type: 'game',
            startsAt: '2026-07-26T19:00:00.000Z',
            endsAt: '2026-07-26T21:00:00.000Z',
            opponent: 'Jr. Tigers',
            location: 'Field 7',
            status: 'scheduled',
            calendarUrl: 'https://calendar.example.test/private-token',
            calendarUidHash: 'SENTINEL_CALENDAR_UID_HASH',
            eventKey: 'SENTINEL_INTERNAL_EVENT_KEY',
            legacyOpaqueId: 'SENTINEL_LEGACY_OPAQUE_ID',
            privateNotes: 'do not expose'
        }]);

        const result = await getFamilySchedule(
            db,
            context,
            { startDate: '2026-07-24', endDate: '2026-07-31' },
            new Date('2026-07-24T00:00:00.000Z'),
            { loadCalendarProjection }
        );

        expect(loadCalendarProjection).toHaveBeenCalledWith({
            teamId: 'team-a',
            startDate: expect.any(Date),
            endDate: expect.any(Date)
        });
        expect(result.events).toContainEqual(expect.objectContaining({
            gameId: null,
            calendarEventId: 'teamsnap-next-game',
            gameSummaryAvailable: false,
            type: 'game',
            opponent: 'Jr. Tigers',
            location: 'Field 7',
            sourceType: 'calendar',
            sourceLabel: 'Imported calendar',
            isImported: true
        }));
        const importedEvent = result.events.find((event) => event.calendarEventId === 'teamsnap-next-game');
        expect(importedEvent?.deepLink)
            .toContain('/app/#/schedule/team-a/teamsnap-next-game');
        expect(result.events.find((event) => event.gameId === 'game-1')).toMatchObject({
            gameSummaryAvailable: true
        });
        expect(JSON.stringify(result)).not.toContain('private-token');
        expect(JSON.stringify(result)).not.toContain('SENTINEL_CALENDAR_UID_HASH');
        expect(JSON.stringify(result)).not.toContain('calendarUidHash');
        expect(JSON.stringify(result)).not.toContain('SENTINEL_INTERNAL_EVENT_KEY');
        expect(JSON.stringify(result)).not.toContain('eventKey');
        expect(JSON.stringify(result)).not.toContain('SENTINEL_LEGACY_OPAQUE_ID');
        expect(JSON.stringify(result)).not.toContain('legacyOpaqueId');
        expect(JSON.stringify(result)).not.toContain('do not expose');
    });

    it('deduplicates a projected TeamSnap event tracked by an ALL PLAYS game', async () => {
        for (const trackedUid of [
            'opaque-projected-id',
            'opaque-projected-id__2026-07-25T17:00:00.000Z'
        ]) {
            const db = scheduleDb(trackedUid);
            const context = await resolveUserContext(db, parentIdentity);
            const result = await getFamilySchedule(
                db,
                context,
                { startDate: '2026-07-24', endDate: '2026-07-31' },
                new Date('2026-07-24T00:00:00.000Z'),
                { loadCalendarProjection: async () => [{
                    id: 'opaque-projected-id',
                    type: 'game',
                    startsAt: '2026-07-25T17:00:00.000Z',
                    opponent: 'Duplicate Hawks'
                }] }
            );

            expect(result.events.filter((event) => event.gameId === 'game-1')).toHaveLength(1);
            expect(result.events.some((event) => event.calendarEventId === 'opaque-projected-id')).toBe(false);
        }
    });

    it.each([
        ['practice', 'legacy-practice-uid', { type: 'practice' }],
        ['private game', 'legacy-private-uid__2026-07-25T17:00:00.000Z', { visibility: 'private' }],
        ['deleted game', '7bca28b6105ee23830c3517602e276d3__2026-07-25T17:00:00.000Z', { deleted: true }]
    ])('deduplicates a projected event materialized as an authorized %s record', async (_label, trackedUid, overrides) => {
        const db = scheduleDb(trackedUid, overrides);
        const context = await resolveUserContext(db, parentIdentity);
        const result = await getFamilySchedule(
            db,
            context,
            { startDate: '2026-07-24', endDate: '2026-07-31' },
            new Date('2026-07-24T00:00:00.000Z'),
            { loadCalendarProjection: async () => [{
                id: 'opaque-safe-projection-id',
                type: overrides.type === 'practice' ? 'practice' : 'game',
                startsAt: '2026-07-25T17:00:00.000Z',
                opponent: 'Duplicate Hawks',
                location: 'Field 2',
                calendarUidHash: 'SENTINEL_PRIVATE_CORRELATION_HASH'
            }] }
        );

        expect(result.events.filter((event) => event.gameId === 'game-1')).toHaveLength(1);
        expect(result.events.some((event) => event.calendarEventId === 'opaque-safe-projection-id')).toBe(false);
        expect(JSON.stringify(result)).not.toContain(trackedUid);
        expect(JSON.stringify(result)).not.toContain('SENTINEL_PRIVATE_CORRELATION_HASH');
        expect(JSON.stringify(result)).not.toContain('calendarUidHash');
        expect(JSON.stringify(result)).not.toContain('calendarEventUid');
    });

    it('uses the embedded original occurrence time when a materialized event moves', async () => {
        const trackedUid = 'legacy-moved-uid__2026-07-25T17:00:00.000Z';
        const db = scheduleDb(trackedUid, { date: new Date('2026-07-26T20:00:00.000Z') });
        const context = await resolveUserContext(db, parentIdentity);
        const result = await getFamilySchedule(
            db,
            context,
            { startDate: '2026-07-24', endDate: '2026-07-31' },
            new Date('2026-07-24T00:00:00.000Z'),
            { loadCalendarProjection: async () => [{
                id: 'opaque-safe-projection-id',
                type: 'game',
                startsAt: '2026-07-25T17:00:00.000Z',
                opponent: 'Original Hawks',
                location: 'FIELD 2'
            }] }
        );

        expect(result.events.filter((event) => event.gameId === 'game-1')).toHaveLength(1);
        expect(result.events.some((event) => event.calendarEventId === 'opaque-safe-projection-id')).toBe(false);
        expect(JSON.stringify(result)).not.toContain(trackedUid);
    });

    it.each([
        ['practice', { type: 'practice' }],
        ['private game', { visibility: 'private' }]
    ])('uses an independent tracking scan when a materialized %s moves outside the requested window', async (_label, overrides) => {
        const originalStartsAt = '2026-07-25T17:00:00.000Z';
        const trackedUid = `legacy-moved-uid__${originalStartsAt}`;
        const queryLog = [];
        const db = scheduleDb(trackedUid, {
            date: new Date('2026-08-05T20:00:00.000Z'),
            ...overrides
        }, queryLog);
        const context = await resolveUserContext(db, parentIdentity);
        const result = await getFamilySchedule(
            db,
            context,
            { startDate: '2026-07-24', endDate: '2026-07-31' },
            new Date('2026-07-24T00:00:00.000Z'),
            { loadCalendarProjection: async () => [{
                id: 'opaque-safe-projection-id',
                type: overrides.type === 'practice' ? 'practice' : 'game',
                startsAt: originalStartsAt,
                title: overrides.type === 'practice' ? 'Practice' : null,
                opponent: overrides.type === 'practice' ? null : 'Hawks',
                location: 'Field 2'
            }] }
        );

        expect(result.events.some((event) => event.gameId === 'game-1')).toBe(false);
        expect(result.events.some((event) => event.calendarEventId === 'opaque-safe-projection-id')).toBe(false);
        const trackingQuery = queryLog.find((options) => options.filters.length === 0);
        expect(trackingQuery).toMatchObject({
            orderBy: { field: '__name__', direction: 'asc' },
            select: ['calendarEventUid', 'date', 'type', 'location', 'opponent', 'title'],
            limit: 5001
        });
    });

    it('fails closed when the independent tracking scan exceeds its cap', async () => {
        const trackingRows = Array.from({ length: 5001 }, (_, index) => ({
            id: `tracked-${index}`,
            data: {
                calendarEventUid: `legacy-uid-${index}`,
                date: new Date('2026-08-05T20:00:00.000Z'),
                type: 'game',
                location: 'Field 2',
                opponent: 'Hawks'
            }
        }));
        const db = parentDb({
            queries: {
                'teams/team-a/games': (filters) => filters.length ? [] : trackingRows
            }
        });
        const context = await resolveUserContext(db, parentIdentity);

        await expect(getFamilySchedule(
            db,
            context,
            { startDate: '2026-07-24', endDate: '2026-07-31' },
            new Date('2026-07-24T00:00:00.000Z'),
            { loadCalendarProjection: async () => [{
                id: 'opaque-safe-projection-id',
                type: 'game',
                startsAt: '2026-07-25T17:00:00.000Z',
                opponent: 'Hawks',
                location: 'Field 2'
            }] }
        )).rejects.toMatchObject({
            code: 'unavailable',
            message: 'Calendar tracking scan exceeded its safe limit.'
        });
    });

    it.each([
        ['game', { opponent: 'Hawks', location: 'Field 2' }, { opponent: 'Tigers', location: 'Field 3' }],
        ['practice', { title: 'Batting practice', location: 'Field 2' }, { title: 'Defense practice', location: 'Field 3' }]
    ])('keeps a distinct same-time %s with different discriminators', async (type, overrides, projectedFields) => {
        const db = scheduleDb('different-legacy-source-id', { type, ...overrides });
        const context = await resolveUserContext(db, parentIdentity);
        const result = await getFamilySchedule(
            db,
            context,
            { startDate: '2026-07-24', endDate: '2026-07-31' },
            new Date('2026-07-24T00:00:00.000Z'),
            { loadCalendarProjection: async () => [{
                id: 'distinct-opaque-projection-id',
                type,
                startsAt: '2026-07-25T17:00:00.000Z',
                ...projectedFields
            }] }
        );

        expect(result.events.some((event) => event.gameId === 'game-1')).toBe(true);
        expect(result.events.some((event) => event.calendarEventId === 'distinct-opaque-projection-id')).toBe(true);
    });

    it('deduplicates a same-time event with a meaningful case-insensitive location match', async () => {
        const db = scheduleDb('different-legacy-source-id');
        const context = await resolveUserContext(db, parentIdentity);
        const result = await getFamilySchedule(
            db,
            context,
            { startDate: '2026-07-24', endDate: '2026-07-31' },
            new Date('2026-07-24T00:00:00.000Z'),
            { loadCalendarProjection: async () => [{
                id: 'opaque-safe-projection-id',
                type: 'game',
                startsAt: '2026-07-25T17:00:00.000Z',
                opponent: 'Different opponent',
                location: '  FIELD   2  '
            }] }
        );

        expect(result.events.some((event) => event.gameId === 'game-1')).toBe(true);
        expect(result.events.some((event) => event.calendarEventId === 'opaque-safe-projection-id')).toBe(false);
    });

    it('keeps exact ID deduplication unconditional when event shape differs', async () => {
        const db = scheduleDb('exact-projected-id');
        const context = await resolveUserContext(db, parentIdentity);
        const result = await getFamilySchedule(
            db,
            context,
            { startDate: '2026-07-24', endDate: '2026-07-31' },
            new Date('2026-07-24T00:00:00.000Z'),
            { loadCalendarProjection: async () => [{
                id: 'exact-projected-id',
                type: 'practice',
                startsAt: '2026-07-25T17:00:00.000Z',
                title: 'Unrelated practice',
                location: 'Different complex'
            }] }
        );

        expect(result.events.some((event) => event.gameId === 'game-1')).toBe(true);
        expect(result.events.some((event) => event.calendarEventId === 'exact-projected-id')).toBe(false);
    });

    it('does not collapse placeholder-only events that share a start time', async () => {
        const db = scheduleDb('different-legacy-source-id', {
            opponent: 'unknown',
            location: 'TBD'
        });
        const context = await resolveUserContext(db, parentIdentity);
        const result = await getFamilySchedule(
            db,
            context,
            { startDate: '2026-07-24', endDate: '2026-07-31' },
            new Date('2026-07-24T00:00:00.000Z'),
            { loadCalendarProjection: async () => [{
                id: 'placeholder-opaque-projection-id',
                type: 'game',
                startsAt: '2026-07-25T17:00:00.000Z',
                opponent: 'TBD',
                location: 'unknown'
            }] }
        );

        expect(result.events.some((event) => event.gameId === 'game-1')).toBe(true);
        expect(result.events.some((event) => event.calendarEventId === 'placeholder-opaque-projection-id')).toBe(true);
    });

    it('does not treat a generic practice title as a same-time discriminator', async () => {
        const db = scheduleDb('different-legacy-source-id', {
            type: 'practice',
            title: 'Practice',
            location: 'Field 2'
        });
        const context = await resolveUserContext(db, parentIdentity);
        const result = await getFamilySchedule(
            db,
            context,
            { startDate: '2026-07-24', endDate: '2026-07-31' },
            new Date('2026-07-24T00:00:00.000Z'),
            { loadCalendarProjection: async () => [{
                id: 'distinct-practice-projection-id',
                type: 'practice',
                startsAt: '2026-07-25T17:00:00.000Z',
                title: 'Practice',
                location: 'Field 3'
            }] }
        );

        expect(result.events.some((event) => event.gameId === 'game-1')).toBe(true);
        expect(result.events.some((event) => event.calendarEventId === 'distinct-practice-projection-id')).toBe(true);
    });

    it('keeps a projected event at a different occurrence time', async () => {
        const trackedUid = 'legacy-moved-uid__2026-07-25T17:00:00.000Z';
        const db = scheduleDb(trackedUid, { date: new Date('2026-07-26T20:00:00.000Z') });
        const context = await resolveUserContext(db, parentIdentity);
        const result = await getFamilySchedule(
            db,
            context,
            { startDate: '2026-07-24', endDate: '2026-07-31' },
            new Date('2026-07-24T00:00:00.000Z'),
            { loadCalendarProjection: async () => [{
                id: 'opaque-safe-projection-id',
                type: 'game',
                startsAt: '2026-07-25T18:00:00.000Z',
                opponent: 'Different Hawks'
            }] }
        );

        expect(result.events.some((event) => event.gameId === 'game-1')).toBe(true);
        expect(result.events.some((event) => event.calendarEventId === 'opaque-safe-projection-id')).toBe(true);
        expect(JSON.stringify(result)).not.toContain(trackedUid);
    });

    it('fails explicitly when imported calendar projection is unavailable', async () => {
        const db = scheduleDb();
        const context = await resolveUserContext(db, parentIdentity);

        await expect(getFamilySchedule(
            db,
            context,
            { startDate: '2026-07-24', endDate: '2026-07-31' },
            new Date('2026-07-24T00:00:00.000Z'),
            {
                loadCalendarProjection: async () => {
                    throw new DomainError('unavailable', 'Imported calendar events are temporarily unavailable.');
                }
            }
        )).rejects.toMatchObject({ code: 'unavailable' });
    });

    it('keeps Firestore games when a private team has no public calendar projection', async () => {
        const db = scheduleDb();
        const context = await resolveUserContext(db, parentIdentity);
        const result = await getFamilySchedule(
            db,
            context,
            { startDate: '2026-07-24', endDate: '2026-07-31' },
            new Date('2026-07-24T00:00:00.000Z'),
            {
                loadCalendarProjection: async () => {
                    throw new DomainError('not_found', 'Public team not found.');
                }
            }
        );

        expect(result.events.map((event) => event.gameId)).toEqual(['game-1', 'practice-1', 'game-end-date']);
    });

    it('rejects an invalid date range', async () => {
        const db = scheduleDb();
        const context = await resolveUserContext(db, parentIdentity);
        await expect(getFamilySchedule(db, context, { startDate: '2026-07-31', endDate: '2026-07-01' }))
            .rejects.toMatchObject({ code: 'invalid_argument' });
    });
});

describe('chatgpt-mcp public calendar projection transport', () => {
    it('forwards the caller token and follows bounded callable pagination', async () => {
        const fetchImpl = vi.fn()
            .mockResolvedValueOnce({
                ok: true,
                json: async () => ({
                    result: {
                        events: [{ id: 'teamsnap-1' }],
                        range: { truncated: true },
                        nextCursor: 'calendar-page-2'
                    }
                })
            })
            .mockResolvedValueOnce({
                ok: true,
                json: async () => ({
                    result: {
                        events: [{ id: 'teamsnap-2' }],
                        range: { truncated: false },
                        nextCursor: null
                    }
                })
            });

        const events = await loadPublicTeamCalendarProjection({
            projectId: 'all-plays-prod',
            idToken: 'caller-id-token',
            teamId: 'team-a',
            startDate: new Date('2026-07-24T00:00:00.000Z'),
            endDate: new Date('2026-07-31T23:59:59.999Z'),
            fetchImpl
        });

        expect(events).toEqual([{ id: 'teamsnap-1' }, { id: 'teamsnap-2' }]);
        expect(fetchImpl).toHaveBeenCalledTimes(2);
        expect(fetchImpl.mock.calls[0][0]).toBe(
            'https://us-central1-all-plays-prod.cloudfunctions.net/getPublicTeamCalendarProjection'
        );
        expect(fetchImpl.mock.calls[0][1]).toEqual(expect.objectContaining({
            method: 'POST',
            headers: expect.objectContaining({ Authorization: 'Bearer caller-id-token' })
        }));
        const firstRequest = JSON.parse(fetchImpl.mock.calls[0][1].body);
        expect(firstRequest).toEqual({
            data: {
                teamId: 'team-a',
                from: '2026-07-24',
                to: '2026-07-31',
                limit: 50
            }
        });
        const parsedRange = parsePublicGamesQuery({
            from: firstRequest.data.from,
            to: firstRequest.data.to,
            limit: firstRequest.data.limit
        }, new Date('2026-07-24T12:00:00.000Z'));
        expect(parsedRange).not.toHaveProperty('error');
        expect(parsedRange).toMatchObject({
            from: '2026-07-24',
            to: '2026-07-31',
            fromDate: new Date('2026-07-24T00:00:00.000Z'),
            toDate: new Date('2026-07-31T23:59:59.999Z')
        });
        expect(JSON.parse(fetchImpl.mock.calls[1][1].body).data.cursor).toBe('calendar-page-2');
    });

    it('fails closed when any calendar source warning makes the projection partial', async () => {
        await expect(loadPublicTeamCalendarProjection({
            projectId: 'all-plays-prod',
            idToken: 'caller-id-token',
            teamId: 'team-a',
            startDate: new Date('2026-07-24T00:00:00.000Z'),
            endDate: new Date('2026-07-31T23:59:59.999Z'),
            fetchImpl: vi.fn(async () => ({
                ok: true,
                json: async () => ({
                    result: {
                        events: [],
                        warnings: ['Calendar source 1 could not be loaded.'],
                        range: { truncated: false }
                    }
                })
            }))
        })).rejects.toMatchObject({
            code: 'unavailable',
            message: 'Imported calendar events could not be loaded completely.'
        });
    });
});

describe('chatgpt-mcp core: getGameSummary', () => {
    const instanceId = '00000000-0000-4000-8000-000000000001';
    const checkpointHash = `sha256:${'a'.repeat(64)}`;
    const statConfigSnapshotHash = `sha256:${'b'.repeat(64)}`;
    const projectionHash = `sha256:${'c'.repeat(64)}`;
    const diamondProjectionPath = `teams/team-a/games/game-1/diamondStatGenerations/${instanceId}/publicPlayerStats`;

    function diamondGame(overrides = {}) {
        return {
            type: 'game',
            date: new Date('2026-07-12T17:00:00Z'),
            opponent: 'Hawks',
            homeScore: 7,
            awayScore: 4,
            trackingEngine: 'diamond-v2',
            diamondProjectionStatus: 'current',
            diamondProjectionComplete: true,
            diamondScorebookInstanceId: instanceId,
            diamondProjectionRevision: 12,
            diamondProjectionCheckpointHash: checkpointHash,
            diamondStatConfigSnapshotHash: statConfigSnapshotHash,
            diamondProjectionHash: projectionHash,
            ...overrides
        };
    }

    function diamondPlayerDocument(overrides = {}) {
        return {
            id: 'player-1',
            data: {
                schemaVersion: 1,
                trackingEngine: 'diamond-v2',
                projectionSchemaVersion: 1,
                playerId: 'player-1',
                playerName: 'Sam',
                playerNumber: '12',
                participated: true,
                participationStatus: 'appeared',
                participationSource: 'diamond-v2',
                complete: true,
                publicStatIds: ['ab', 'h'],
                stats: { ab: 4 },
                observedStats: { h: 2 },
                derivedStats: {},
                observedDerivedStats: {},
                statCoverage: { ab: 'complete', h: 'partial' },
                statSources: { ab: ['play-1'], h: ['play-2'] },
                sourcePlayIds: ['play-1', 'play-2'],
                unavailableDerivedStats: [],
                missingStatFamilies: ['batting'],
                coverage: { batting: 'partial' },
                teamId: 'team-a',
                diamondGameId: 'game-1',
                instanceId,
                diamondScorebookInstanceId: instanceId,
                projectionGeneration: instanceId,
                sourceRevision: 12,
                checkpointHash,
                statConfigSnapshotHash,
                projectionHash,
                ...overrides
            }
        };
    }

    function summaryDb(extra = {}) {
        return parentDb({
            docs: {
                'teams/team-a/games/game-1': {
                    type: 'game',
                    date: new Date('2026-07-12T17:00:00Z'),
                    opponent: 'Hawks',
                    homeScore: 7,
                    awayScore: 4,
                    summary: 'Close win.',
                    trackerInternalState: { secret: true }
                },
                ...extra.docs
            },
            queries: {
                teams: () => [],
                'teams/team-a/games/game-1/aggregatedStats': () => [
                    {
                        id: 'player-1',
                        data: { playerName: 'Sam', playerNumber: 12, stats: { hits: 2, runs: 1 } }
                    }
                ],
                ...extra.queries
            }
        });
    }

    it('returns whitelisted game fields and aggregated stats for an authorized team', async () => {
        const db = summaryDb();
        const context = await resolveUserContext(db, parentIdentity);
        const result = await getGameSummary(db, context, { teamId: 'team-a', gameId: 'game-1' });
        expect(result.game.homeScore).toBe(7);
        expect(result.game.summary).toBe('Close win.');
        expect(result.game.trackerInternalState).toBeUndefined();
        expect(result.playerStats).toEqual([
            { playerId: 'player-1', playerName: 'Sam', playerNumber: 12, stats: { hits: 2, runs: 1 } }
        ]);
        expect(result.deepLink).toContain('live-game-overlay.html?teamId=team-a&gameId=game-1&replay=true');
    });

    it('denies access to a team the user is not a member of (foreign team id from the model)', async () => {
        const db = summaryDb();
        const context = await resolveUserContext(db, parentIdentity);
        await expect(getGameSummary(db, context, { teamId: 'team-other', gameId: 'game-1' }))
            .rejects.toMatchObject({ code: 'permission_denied' });
    });

    it('preserves classic empty-stat degradation when rules deny the legacy aggregate query', async () => {
        const db = summaryDb({ queries: { 'teams/team-a/games/game-1/aggregatedStats': DENIED } });
        const context = await resolveUserContext(db, parentIdentity);
        const result = await getGameSummary(db, context, { teamId: 'team-a', gameId: 'game-1' });
        expect(result.playerStats).toEqual([]);
    });

    it('dispatches Diamond summaries to the exact bounded public generation and labels incomplete counters unknown', async () => {
        const db = summaryDb({
            docs: { 'teams/team-a/games/game-1': diamondGame() },
            queries: {
                'teams/team-a/games/game-1/aggregatedStats': () => {
                    throw new Error('Diamond summaries must not query legacy aggregate stats.');
                },
                [diamondProjectionPath]: () => [diamondPlayerDocument()]
            }
        });
        const context = await resolveUserContext(db, parentIdentity);

        const result = await getGameSummary(db, context, { teamId: 'team-a', gameId: 'game-1' });

        expect(result.playerStats).toEqual([{
            playerId: 'player-1',
            playerName: 'Sam',
            playerNumber: '12',
            participated: true,
            stats: { ab: 4 },
            completeStatKeys: ['ab'],
            omittedOrIncompleteStatKeys: ['h']
        }]);
        expect(result.playerStatsEvidence).toMatchObject({
            complete: true,
            visibility: 'public',
            source: 'diamond-public-projection',
            absenceConfirmed: false,
            truncated: false,
            generationBound: true
        });
        expect(result.playerStatsEvidence).not.toHaveProperty('instanceId');
        expect(result.playerStatsEvidence).not.toHaveProperty('checkpointHash');
        expect(result.playerStatsEvidence).not.toHaveProperty('projectionHash');
        expect(result.playerStatsEvidence.instructions).toMatch(/unknown, never zero/i);
    });

    it('accepts the projector canonical string innings-pitched value without widening other stat strings', async () => {
        const productionPitcher = diamondPlayerDocument({
            publicStatIds: ['innings_pitched', 'ip_outs'],
            stats: { ip_outs: 5 },
            observedStats: {},
            derivedStats: { innings_pitched: '1.2' },
            observedDerivedStats: {},
            statCoverage: { innings_pitched: 'complete', ip_outs: 'complete' },
            statSources: { innings_pitched: ['play-1'], ip_outs: ['play-1'] },
            sourcePlayIds: ['play-1'],
            missingStatFamilies: [],
            coverage: { pitching: 'complete' }
        });
        const db = summaryDb({
            docs: { 'teams/team-a/games/game-1': diamondGame() },
            queries: { [diamondProjectionPath]: () => [productionPitcher] }
        });
        const context = await resolveUserContext(db, parentIdentity);

        const result = await getGameSummary(db, context, { teamId: 'team-a', gameId: 'game-1' });

        expect(result.playerStats[0]).toMatchObject({
            stats: { innings_pitched: '1.2', ip_outs: 5 },
            completeStatKeys: ['innings_pitched', 'ip_outs']
        });
    });

    it.each([
        ['an impossible innings remainder', { innings_pitched: '1.3' }],
        ['a numeric string for a non-innings derived stat', { era: '3.50' }]
    ])('rejects %s in a Diamond public stat document', async (_label, invalidDerivedStats) => {
        const key = Object.keys(invalidDerivedStats)[0];
        const invalidPlayer = diamondPlayerDocument({
            publicStatIds: [key],
            stats: {},
            observedStats: {},
            derivedStats: invalidDerivedStats,
            observedDerivedStats: {},
            statCoverage: { [key]: 'complete' },
            statSources: { [key]: ['play-1'] },
            sourcePlayIds: ['play-1'],
            missingStatFamilies: [],
            coverage: { pitching: 'complete' }
        });
        const db = summaryDb({
            docs: { 'teams/team-a/games/game-1': diamondGame() },
            queries: { [diamondProjectionPath]: () => [invalidPlayer] }
        });
        const context = await resolveUserContext(db, parentIdentity);

        await expect(getGameSummary(db, context, { teamId: 'team-a', gameId: 'game-1' }))
            .rejects.toMatchObject({ code: 'unavailable' });
    });

    it('retries and fails closed when the Diamond public generation query is denied', async () => {
        let attempts = 0;
        const db = summaryDb({
            docs: { 'teams/team-a/games/game-1': diamondGame() },
            queries: {
                [diamondProjectionPath]: () => {
                    attempts += 1;
                    throw new DomainError('permission_denied', 'Denied.');
                }
            }
        });
        const context = await resolveUserContext(db, parentIdentity);

        await expect(getGameSummary(db, context, { teamId: 'team-a', gameId: 'game-1' }))
            .rejects.toMatchObject({
                code: 'unavailable',
                message: 'Complete public Diamond player stats are temporarily unavailable.'
            });
        expect(attempts).toBe(2);
    });

    it('confirms Diamond stat absence only after a complete exact-generation empty read', async () => {
        const db = summaryDb({
            docs: { 'teams/team-a/games/game-1': diamondGame() },
            queries: { [diamondProjectionPath]: () => [] }
        });
        const context = await resolveUserContext(db, parentIdentity);

        const result = await getGameSummary(db, context, { teamId: 'team-a', gameId: 'game-1' });

        expect(result.playerStats).toEqual([]);
        expect(result.playerStatsEvidence).toMatchObject({
            complete: true,
            absenceConfirmed: true,
            truncated: false,
            visibility: 'public'
        });
    });

    it('rejects a stale Diamond player document instead of treating mismatched provenance as evidence', async () => {
        const db = summaryDb({
            docs: { 'teams/team-a/games/game-1': diamondGame() },
            queries: {
                [diamondProjectionPath]: () => [diamondPlayerDocument({ sourceRevision: 11 })]
            }
        });
        const context = await resolveUserContext(db, parentIdentity);

        await expect(getGameSummary(db, context, { teamId: 'team-a', gameId: 'game-1' }))
            .rejects.toMatchObject({ code: 'unavailable' });
    });

    it('rejects malformed Diamond source evidence even when the generation fields match', async () => {
        const db = summaryDb({
            docs: { 'teams/team-a/games/game-1': diamondGame() },
            queries: {
                [diamondProjectionPath]: () => [diamondPlayerDocument({ sourcePlayIds: ['unbound-play'] })]
            }
        });
        const context = await resolveUserContext(db, parentIdentity);

        await expect(getGameSummary(db, context, { teamId: 'team-a', gameId: 'game-1' }))
            .rejects.toMatchObject({ code: 'unavailable' });
    });

    it('rejects MAX+1 Diamond documents so a bounded query cannot hide an omitted player', async () => {
        let attempts = 0;
        const overflowingDocuments = Array.from({ length: 51 }, (_, index) => {
            const playerId = `player-${String(index + 1).padStart(2, '0')}`;
            const document = diamondPlayerDocument({ playerId });
            return { ...document, id: playerId };
        });
        const db = summaryDb({
            docs: { 'teams/team-a/games/game-1': diamondGame() },
            queries: {
                [diamondProjectionPath]: () => {
                    attempts += 1;
                    return overflowingDocuments;
                }
            }
        });
        const context = await resolveUserContext(db, parentIdentity);

        await expect(getGameSummary(db, context, { teamId: 'team-a', gameId: 'game-1' }))
            .rejects.toMatchObject({
                code: 'unavailable',
                message: 'Complete public Diamond player stats are temporarily unavailable.'
            });
        expect(attempts).toBe(2);
    });

    it('returns not_found for a missing game on an authorized team', async () => {
        const db = summaryDb();
        const context = await resolveUserContext(db, parentIdentity);
        await expect(getGameSummary(db, context, { teamId: 'team-a', gameId: 'nope' }))
            .rejects.toMatchObject({ code: 'not_found' });
    });

    it('returns a summary with an empty team name for global-admin-only access', async () => {
        const db = summaryDb({
            docs: {
                'users/admin-1': { email: 'admin@example.com', isAdmin: true },
                'teams/team-other/games/game-1': {
                    type: 'game',
                    date: new Date('2026-07-12T17:00:00Z')
                }
            },
            queries: {
                'teams/team-other/games/game-1/aggregatedStats': () => []
            }
        });
        const context = await resolveUserContext(db, { uid: 'admin-1', email: 'admin@example.com' });
        const result = await getGameSummary(db, context, { teamId: 'team-other', gameId: 'game-1' });
        expect(result.game.teamName).toBe('');
    });
});

function makeJwt(payload) {
    const encode = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
    return `${encode({ alg: 'RS256' })}.${encode(payload)}.fakesig`;
}

describe('chatgpt-mcp identity', () => {
    it('extracts bearer tokens case-insensitively', () => {
        expect(extractBearerToken('Bearer abc')).toBe('abc');
        expect(extractBearerToken('bearer abc')).toBe('abc');
        expect(extractBearerToken('Basic abc')).toBeNull();
        expect(extractBearerToken(undefined)).toBeNull();
    });

    it('decodes JWT payloads and rejects non-JWTs', () => {
        expect(decodeJwtPayload(makeJwt({ user_id: 'u1' }))).toMatchObject({ user_id: 'u1' });
        expect(decodeJwtPayload('a-refresh-token')).toBeNull();
    });

    it('accepts an unexpired ID token bearer directly', async () => {
        const resolve = createIdentityResolver({ apiKey: 'k', fetchImpl: () => { throw new Error('no fetch expected'); }, now: () => 1000 });
        const token = makeJwt({ user_id: 'u1', email: 'a@b.c', exp: 2 });
        const identity = await resolve(`Bearer ${token}`);
        expect(identity).toMatchObject({ uid: 'u1', email: 'a@b.c', via: 'id-token', idToken: token });
    });

    it('rejects an expired ID token', async () => {
        const resolve = createIdentityResolver({ apiKey: 'k', fetchImpl: () => { throw new Error('no fetch expected'); }, now: () => 5000 });
        await expect(resolve(`Bearer ${makeJwt({ user_id: 'u1', exp: 2 })}`))
            .rejects.toMatchObject({ code: 'unauthenticated' });
    });

    it('exchanges refresh tokens via securetoken and caches until expiry', async () => {
        let calls = 0;
        let time = 0;
        const idToken = makeJwt({ user_id: 'u1', email: 'a@b.c' });
        const fetchImpl = async (url, options) => {
            calls += 1;
            expect(url).toBe('https://securetoken.googleapis.com/v1/token');
            expect(options.headers['X-goog-api-key']).toBe('test-key');
            // The public API key is referrer-restricted to the AllPlays site.
            expect(options.headers.Referer).toBe('https://allplays.ai/');
            expect(options.body).toContain('grant_type=refresh_token');
            return { ok: true, json: async () => ({ user_id: 'u1', id_token: idToken, expires_in: '3600' }) };
        };
        const resolve = createIdentityResolver({ apiKey: 'test-key', fetchImpl, now: () => time });

        const first = await resolve('Bearer my-refresh-token');
        expect(first).toMatchObject({ uid: 'u1', email: 'a@b.c', via: 'refresh-token', idToken });

        time = 30 * 60 * 1000;
        await resolve('Bearer my-refresh-token');
        expect(calls).toBe(1);

        time = 3600 * 1000;
        await resolve('Bearer my-refresh-token');
        expect(calls).toBe(2);
    });

    it('rejects missing and revoked tokens as unauthenticated', async () => {
        const resolve = createIdentityResolver({ apiKey: 'k', fetchImpl: async () => ({ ok: false, json: async () => ({}) }) });
        await expect(resolve(undefined)).rejects.toMatchObject({ code: 'unauthenticated' });
        await expect(resolve('Bearer revoked-token')).rejects.toBeInstanceOf(DomainError);
    });

    it('rejects malformed successful token exchange responses as unauthenticated', async () => {
        const resolve = createIdentityResolver({
            apiKey: 'k',
            fetchImpl: async () => ({ ok: true, json: async () => { throw new SyntaxError('not json'); } })
        });
        await expect(resolve('Bearer refresh-token')).rejects.toMatchObject({
            code: 'unauthenticated',
            message: 'Invalid token exchange response.'
        });
    });
});

describe('chatgpt-mcp server configuration', () => {
    it('requires Firebase configuration without committed fallback values', () => {
        const source = readFileSync(new URL('../../services/chatgpt-mcp/src/server.js', import.meta.url), 'utf8');
        expect(source).toContain('const PROJECT_ID = process.env.FIREBASE_PROJECT_ID;');
        expect(source).toContain('const WEB_API_KEY = process.env.FIREBASE_WEB_API_KEY;');
        expect(source).toContain('if (!PROJECT_ID || !WEB_API_KEY)');
        expect(source).toContain('if (managedTeamResult.isPartial)');
        expect(source).toContain("throw new DomainError('unavailable', 'Managed team discovery returned incomplete results.')");
        expect(source).toContain('loadPublicTeamCalendarProjection');
        expect(source).toContain('idToken: identity.idToken');
        expect(source).toContain("error.code !== 'not_found'");
        expect(source).toContain('managedTeamResult = { teams: null, isPartial: false }');
        expect(source).toContain('Non-imported gameId from list_schedule. Imported calendar events have no gameId');
        expect(source).not.toMatch(/AIza[0-9A-Za-z_-]+/);
    });
});

describe('chatgpt-mcp firestore REST adapter', () => {
    it('round-trips values through encode/decode', () => {
        const date = new Date('2026-07-25T17:00:00.000Z');
        expect(decodeValue(encodeValue('x'))).toBe('x');
        expect(decodeValue(encodeValue(7))).toBe(7);
        expect(decodeValue(encodeValue(2.5))).toBe(2.5);
        expect(decodeValue(encodeValue(true))).toBe(true);
        expect(decodeValue(encodeValue(null))).toBeNull();
        expect(decodeValue(encodeValue(date))).toEqual(date);
        expect(decodeValue(encodeValue({ a: [1, 'b'] }))).toEqual({ a: [1, 'b'] });
    });

    it('builds structured queries with selected fields, filters, order, and limit', () => {
        const query = buildStructuredQuery('games', {
            select: ['calendarEventUid', 'date', 'type'],
            filters: [
                { field: 'date', op: '>=', value: new Date('2026-07-24T00:00:00Z') },
                { field: 'date', op: '<=', value: new Date('2026-07-31T00:00:00Z') }
            ],
            orderBy: { field: 'date', direction: 'asc' },
            limit: 50
        });
        expect(query.from).toEqual([{ collectionId: 'games' }]);
        expect(query.select).toEqual({
            fields: [
                { fieldPath: 'calendarEventUid' },
                { fieldPath: 'date' },
                { fieldPath: 'type' }
            ]
        });
        expect(query.where.compositeFilter.op).toBe('AND');
        expect(query.where.compositeFilter.filters[0].fieldFilter.op).toBe('GREATER_THAN_OR_EQUAL');
        expect(query.orderBy).toEqual([{ field: { fieldPath: 'date' }, direction: 'ASCENDING' }]);
        expect(query.limit).toBe(50);
    });

    it('fetches documents with the user\'s ID token and decodes fields', async () => {
        let captured;
        const db = createUserDb({
            projectId: 'p1',
            idToken: 'user-id-token',
            fetchImpl: async (url, options = {}) => {
                captured = { url, options };
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({
                        name: 'projects/p1/databases/(default)/documents/teams/team-a',
                        fields: { name: { stringValue: 'Wildcats' }, founded: { integerValue: '2020' } }
                    })
                };
            }
        });
        const snap = await db.doc('teams/team-a').get();
        expect(captured.url).toBe('https://firestore.googleapis.com/v1/projects/p1/databases/(default)/documents/teams/team-a');
        expect(captured.options.headers.Authorization).toBe('Bearer user-id-token');
        expect(snap.exists).toBe(true);
        expect(snap.data()).toEqual({ name: 'Wildcats', founded: 2020 });
    });

    it('maps 404 to exists:false and 403 to permission_denied', async () => {
        const dbFor = (status) => createUserDb({
            projectId: 'p1',
            idToken: 't',
            fetchImpl: async () => ({ ok: false, status, json: async () => ({}) })
        });
        const missing = await dbFor(404).doc('teams/none').get();
        expect(missing.exists).toBe(false);
        await expect(dbFor(403).doc('teams/secret').get()).rejects.toMatchObject({ code: 'permission_denied' });
    });

    it('runs subcollection queries against the parent document path', async () => {
        let captured;
        const db = createUserDb({
            projectId: 'p1',
            idToken: 't',
            fetchImpl: async (url, options = {}) => {
                captured = { url, body: JSON.parse(options.body) };
                return {
                    ok: true,
                    status: 200,
                    json: async () => ([
                        { document: { name: '.../games/game-1', fields: { opponent: { stringValue: 'Hawks' } } } },
                        { readTime: 'ignored-partial-result' }
                    ])
                };
            }
        });
        const snap = await db.collection('teams/team-a/games')
            .where('date', '>=', new Date('2026-07-24T00:00:00Z'))
            .orderBy('date')
            .select('opponent')
            .limit(10)
            .get();
        expect(captured.url).toContain('/documents/teams/team-a:runQuery');
        expect(captured.body.structuredQuery.from).toEqual([{ collectionId: 'games' }]);
        expect(captured.body.structuredQuery.select).toEqual({
            fields: [{ fieldPath: 'opponent' }]
        });
        expect(snap.docs).toHaveLength(1);
        expect(snap.docs[0].id).toBe('game-1');
        expect(snap.docs[0].data()).toEqual({ opponent: 'Hawks' });
    });
});
