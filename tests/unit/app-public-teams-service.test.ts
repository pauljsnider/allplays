import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const dbMocks = vi.hoisted(() => ({
    discoverPublicTeams: vi.fn(),
    getPublicTeamGamesProjection: vi.fn(),
    getPublicTeamProfile: vi.fn(),
    getPublicTeamRosterCount: vi.fn()
}));

vi.mock('../../apps/app/src/lib/adapters/legacyPublicTeamsDb', () => dbMocks);

import { clearAppDataCache } from '../../apps/app/src/lib/appDataCache';
import {
    buildPublicTeamStandings,
    getCachedPublicTeamsPage,
    getPublicTeamDetail,
    getPublicTeamRecentResults,
    getPublicTeamStandings,
    getPublicTeamStandingsInputs,
    getPublicTeamsByLocation,
    getPublicTeamsPage,
    hydratePublicTeamRosterCounts,
    invalidatePublicTeamsListingCache,
    PUBLIC_TEAMS_LISTING_FRESH_TTL_MS,
    PUBLIC_TEAMS_LISTING_MAX_STALE_MS
} from '../../apps/app/src/lib/publicTeamsService';
import { computeNativeStandings } from '../../js/native-standings.js';

describe('publicTeamsService', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        clearAppDataCache();
        dbMocks.getPublicTeamRosterCount.mockResolvedValue({ count: 0, isCapped: false });
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('hydrates public cards from bounded roster counts instead of the empty linked-player array', async () => {
        dbMocks.discoverPublicTeams.mockResolvedValue({
            teams: [{ id: 'team-roster-1', name: 'AI Score Reader', zip: '64131' }],
            nextCursor: null
        });
        dbMocks.getPublicTeamRosterCount.mockResolvedValue({ count: 10, isCapped: false });

        await expect(getPublicTeamsPage()).resolves.toEqual({
            teams: [expect.objectContaining({
                teamId: 'team-roster-1',
                players: [],
                publicRosterCount: 10,
                publicRosterCountCapped: false
            })],
            nextCursor: null
        });
        expect(dbMocks.getPublicTeamRosterCount).toHaveBeenCalledWith('team-roster-1');
    });

    it('maps lightweight public team pages without waiting for roster counts', async () => {
        dbMocks.discoverPublicTeams.mockResolvedValue({
            teams: [{
                id: 'team-search-1',
                name: 'Austin Bats',
                sport: 'Baseball',
                photoUrl: 'https://example.com/team.png',
                city: 'Austin',
                state: 'TX',
                zip: '78701',
                appAccess: true,
                webAccess: false
            }],
            nextCursor: 'cursor-2'
        });
        dbMocks.getPublicTeamRosterCount.mockImplementation(() => new Promise(() => {}));

        await expect(getPublicTeamsPage({ searchText: 'Austin', includeRosterCounts: false })).resolves.toEqual({
            teams: [expect.objectContaining({
                teamId: 'team-search-1',
                teamName: 'Austin Bats',
                sport: 'Baseball',
                photoUrl: 'https://example.com/team.png',
                location: 'Austin, TX',
                city: 'Austin',
                state: 'TX',
                zip: '78701',
                appAccess: true,
                webAccess: false,
                isPublic: true,
                publicRosterCount: null,
                publicRosterCountCapped: false
            })],
            nextCursor: 'cursor-2'
        });
        expect(dbMocks.getPublicTeamRosterCount).not.toHaveBeenCalled();
    });

    it('hydrates lightweight teams six at a time and maps aggregation failures to unavailable', async () => {
        dbMocks.discoverPublicTeams.mockResolvedValue({
            teams: Array.from({ length: 7 }, (_, index) => ({
                id: `team-${index + 1}`,
                name: `Team ${index + 1}`
            })),
            nextCursor: null
        });
        const lightweightPage = await getPublicTeamsPage({ includeRosterCounts: false });
        let activeRequests = 0;
        let maxActiveRequests = 0;
        const pending: Array<{
            teamId: string;
            resolve: (value: { count: number; isCapped: boolean }) => void;
            reject: (reason: unknown) => void;
        }> = [];
        dbMocks.getPublicTeamRosterCount.mockImplementation((teamId: string) => new Promise((resolve, reject) => {
            activeRequests += 1;
            maxActiveRequests = Math.max(maxActiveRequests, activeRequests);
            pending.push({
                teamId,
                resolve: (value) => {
                    activeRequests -= 1;
                    resolve(value);
                },
                reject: (reason) => {
                    activeRequests -= 1;
                    reject(reason);
                }
            });
        }));

        const hydration = hydratePublicTeamRosterCounts(lightweightPage.teams);

        expect(dbMocks.getPublicTeamRosterCount).toHaveBeenCalledTimes(6);
        const firstBatch = pending.splice(0, 6);
        firstBatch.forEach((request, index) => {
            if (request.teamId === 'team-3') {
                request.reject({ code: 'permission-denied' });
            } else {
                request.resolve({ count: index + 1, isCapped: request.teamId === 'team-6' });
            }
        });

        await vi.waitFor(() => expect(dbMocks.getPublicTeamRosterCount).toHaveBeenCalledTimes(7));
        expect(pending).toHaveLength(1);
        pending[0].resolve({ count: 7, isCapped: false });

        const hydratedTeams = await hydration;
        expect(maxActiveRequests).toBe(6);
        expect(hydratedTeams).toEqual([
            expect.objectContaining({ teamId: 'team-1', publicRosterCount: 1, publicRosterCountCapped: false }),
            expect.objectContaining({ teamId: 'team-2', publicRosterCount: 2, publicRosterCountCapped: false }),
            expect.objectContaining({ teamId: 'team-3', publicRosterCount: null, publicRosterCountCapped: false }),
            expect.objectContaining({ teamId: 'team-4', publicRosterCount: 4, publicRosterCountCapped: false }),
            expect.objectContaining({ teamId: 'team-5', publicRosterCount: 5, publicRosterCountCapped: false }),
            expect.objectContaining({ teamId: 'team-6', publicRosterCount: 6, publicRosterCountCapped: true }),
            expect.objectContaining({ teamId: 'team-7', publicRosterCount: 7, publicRosterCountCapped: false })
        ]);
    });

    it('shares the six-request roster limit across overlapping page hydrations', async () => {
        dbMocks.discoverPublicTeams.mockResolvedValue({
            teams: Array.from({ length: 8 }, (_, index) => ({
                id: `overlap-team-${index + 1}`,
                name: `Overlap Team ${index + 1}`
            })),
            nextCursor: null
        });
        const lightweightTeams = (await getPublicTeamsPage({ includeRosterCounts: false })).teams;
        let activeRequests = 0;
        let maxActiveRequests = 0;
        const pending: Array<{
            resolve: (value: { count: number; isCapped: boolean }) => void;
        }> = [];
        dbMocks.getPublicTeamRosterCount.mockImplementation(() => new Promise((resolve) => {
            activeRequests += 1;
            maxActiveRequests = Math.max(maxActiveRequests, activeRequests);
            pending.push({
                resolve: (value) => {
                    activeRequests -= 1;
                    resolve(value);
                }
            });
        }));

        const firstHydration = hydratePublicTeamRosterCounts(lightweightTeams.slice(0, 4));
        const secondHydration = hydratePublicTeamRosterCounts(lightweightTeams.slice(4));

        await vi.waitFor(() => expect(dbMocks.getPublicTeamRosterCount).toHaveBeenCalledTimes(6));
        expect(maxActiveRequests).toBe(6);
        const firstRequests = pending.splice(0, 6);
        firstRequests.forEach((request) => request.resolve({ count: 1, isCapped: false }));

        await vi.waitFor(() => expect(dbMocks.getPublicTeamRosterCount).toHaveBeenCalledTimes(8));
        pending.splice(0).forEach((request) => request.resolve({ count: 1, isCapped: false }));
        await Promise.all([firstHydration, secondHydration]);

        expect(maxActiveRequests).toBe(6);
    });

    it('removes aborted queued hydration so newer roster counts take the next free slot', async () => {
        dbMocks.discoverPublicTeams.mockResolvedValue({
            teams: Array.from({ length: 11 }, (_, index) => ({
                id: `queued-team-${index + 1}`,
                name: `Queued Team ${index + 1}`
            })),
            nextCursor: null
        });
        const lightweightTeams = (await getPublicTeamsPage({ includeRosterCounts: false })).teams;
        let activeRequests = 0;
        let maxActiveRequests = 0;
        const requests: Array<{
            teamId: string;
            resolve: (value: { count: number; isCapped: boolean }) => void;
        }> = [];
        dbMocks.getPublicTeamRosterCount.mockImplementation((teamId: string) => new Promise((resolve) => {
            activeRequests += 1;
            maxActiveRequests = Math.max(maxActiveRequests, activeRequests);
            requests.push({
                teamId,
                resolve: (value) => {
                    activeRequests -= 1;
                    resolve(value);
                }
            });
        }));

        const blockingHydration = hydratePublicTeamRosterCounts(lightweightTeams.slice(0, 6));
        const obsoleteController = new AbortController();
        const obsoleteHydration = hydratePublicTeamRosterCounts(lightweightTeams.slice(6, 9), {
            signal: obsoleteController.signal
        });
        const currentHydration = hydratePublicTeamRosterCounts(lightweightTeams.slice(9));

        expect(dbMocks.getPublicTeamRosterCount).toHaveBeenCalledTimes(6);
        obsoleteController.abort();
        await expect(obsoleteHydration).resolves.toEqual(lightweightTeams.slice(6, 9));
        expect(dbMocks.getPublicTeamRosterCount).toHaveBeenCalledTimes(6);

        requests[0].resolve({ count: 1, isCapped: false });
        await vi.waitFor(() => expect(dbMocks.getPublicTeamRosterCount).toHaveBeenCalledTimes(7));
        expect(requests[6].teamId).toBe('queued-team-10');
        expect(maxActiveRequests).toBe(6);

        requests.slice(1, 7).forEach((request) => request.resolve({ count: 1, isCapped: false }));
        await vi.waitFor(() => expect(dbMocks.getPublicTeamRosterCount).toHaveBeenCalledTimes(8));
        expect(requests[7].teamId).toBe('queued-team-11');
        requests[7].resolve({ count: 1, isCapped: false });

        await Promise.all([blockingHydration, currentHydration]);
        expect(maxActiveRequests).toBe(6);
        expect(dbMocks.getPublicTeamRosterCount).not.toHaveBeenCalledWith('queued-team-7');
        expect(dbMocks.getPublicTeamRosterCount).not.toHaveBeenCalledWith('queued-team-8');
        expect(dbMocks.getPublicTeamRosterCount).not.toHaveBeenCalledWith('queued-team-9');
    });

    it('omits a roster count when public aggregation access is denied', async () => {
        dbMocks.discoverPublicTeams.mockResolvedValue({
            teams: [{ id: 'team-legacy-private-fields', name: 'Legacy Team', zip: '64131' }],
            nextCursor: null
        });
        dbMocks.getPublicTeamRosterCount.mockRejectedValue({ code: 'permission-denied' });

        await expect(getPublicTeamsPage()).resolves.toEqual({
            teams: [expect.objectContaining({
                teamId: 'team-legacy-private-fields',
                publicRosterCount: null,
                publicRosterCountCapped: false
            })],
            nextCursor: null
        });
    });

    it('defaults public teams without access flags to website access', async () => {
        dbMocks.discoverPublicTeams.mockResolvedValue({
            teams: [
                {
                    id: 'team-legacy-1',
                    name: 'Legacy Legends',
                    city: 'Chicago',
                    state: 'IL'
                }
            ],
            nextCursor: 'cursor-1'
        });

        await expect(getPublicTeamsPage()).resolves.toEqual({
            teams: [
                expect.objectContaining({
                    teamId: 'team-legacy-1',
                    teamName: 'Legacy Legends',
                    location: 'Chicago, IL',
                    appAccess: false,
                    webAccess: true,
                    isPublic: true
                })
            ],
            nextCursor: 'cursor-1'
        });
        expect(dbMocks.discoverPublicTeams).toHaveBeenCalledWith({ searchText: '', cursor: null, pageSize: 24 });
    });

    it('preserves explicit access flags from the public team document', async () => {
        dbMocks.discoverPublicTeams.mockResolvedValue({
            teams: [
                {
                    id: 'team-hidden-1',
                    name: 'Hidden Club',
                    zip: '60601',
                    appAccess: false,
                    webAccess: false
                }
            ],
            nextCursor: null
        });

        await expect(getPublicTeamsByLocation('60601')).resolves.toEqual([
            expect.objectContaining({
                teamId: 'team-hidden-1',
                location: '60601',
                appAccess: false,
                webAccess: false
            })
        ]);
        expect(dbMocks.discoverPublicTeams).toHaveBeenCalledWith({ searchText: '60601', cursor: null, pageSize: 24 });
    });

    it('accepts nullable location fields from legacy public team results', async () => {
        dbMocks.discoverPublicTeams.mockResolvedValue({
            teams: [
                {
                    id: 'team-null-location-1',
                    name: 'Null Location FC',
                    city: null,
                    state: null,
                    zip: '73301'
                }
            ],
            nextCursor: null
        });

        await expect(getPublicTeamsPage({ searchText: '73301' })).resolves.toEqual({
            teams: [
                expect.objectContaining({
                    teamId: 'team-null-location-1',
                    location: '73301',
                    city: null,
                    state: null,
                    zip: '73301'
                })
            ],
            nextCursor: null
        });
    });

    it('keeps city searches on the bounded helper contract for zip-backed public teams', async () => {
        dbMocks.discoverPublicTeams.mockResolvedValue({
            teams: [
                {
                    id: 'team-kc-1',
                    name: 'Kansas City Current',
                    city: 'Kansas City',
                    state: 'MO',
                    zip: '64102'
                }
            ],
            nextCursor: null
        });

        await expect(getPublicTeamsByLocation('Kansas City')).resolves.toEqual([
            expect.objectContaining({
                teamId: 'team-kc-1',
                location: 'Kansas City, MO'
            })
        ]);
        expect(dbMocks.discoverPublicTeams).toHaveBeenCalledWith({ searchText: 'Kansas City', cursor: null, pageSize: 24 });
    });

    it('still matches short text prefixes before treating two-letter searches as state codes', async () => {
        dbMocks.discoverPublicTeams.mockResolvedValue({
            teams: [
                {
                    id: 'team-bears-1',
                    name: 'Bears',
                    city: 'Kansas City',
                    state: 'MO'
                },
                {
                    id: 'team-state-1',
                    name: 'Wildcats',
                    city: 'Wichita',
                    state: 'BE'
                }
            ],
            nextCursor: null
        });

        await expect(getPublicTeamsPage({ searchText: 'be' })).resolves.toEqual({
            teams: [
                expect.objectContaining({
                    teamId: 'team-bears-1',
                    teamName: 'Bears'
                }),
                expect.objectContaining({
                    teamId: 'team-state-1',
                    teamName: 'Wildcats'
                })
            ],
            nextCursor: null
        });
    });

    it('trims generic search text before hitting the bounded discovery helper', async () => {
        dbMocks.discoverPublicTeams.mockResolvedValue({
            teams: [],
            nextCursor: null
        });

        await getPublicTeamsPage({ searchText: '  Atlanta United  ' });

        expect(dbMocks.discoverPublicTeams).toHaveBeenCalledWith({ searchText: 'Atlanta United', cursor: null, pageSize: 24 });
    });

    it('defensively filters over-broad public browse results against the active search text', async () => {
        dbMocks.discoverPublicTeams.mockResolvedValue({
            teams: [
                {
                    id: 'team-ai-1',
                    name: 'AI Score Reader',
                    city: 'Kansas City',
                    state: 'MO',
                    zip: '64131'
                },
                {
                    id: 'team-bbb-1',
                    name: 'bbb',
                    city: 'Kansas City',
                    state: 'MO',
                    zip: '64113'
                },
                {
                    id: 'team-blake-1',
                    name: 'Blake\'s Basketball',
                    city: 'Overland Park',
                    state: 'KS',
                    zip: '66210'
                }
            ],
            nextCursor: null
        });

        await expect(getPublicTeamsPage({ searchText: 'AI Score Reader' })).resolves.toEqual({
            teams: [
                expect.objectContaining({
                    teamId: 'team-ai-1',
                    teamName: 'AI Score Reader'
                })
            ],
            nextCursor: null
        });

        await expect(getPublicTeamsPage({ searchText: 'zzzznotateam64131' })).resolves.toEqual({
            teams: [],
            nextCursor: null
        });
    });

    it('maps only the allow-listed callable profile fields for public detail', async () => {
        dbMocks.getPublicTeamProfile.mockResolvedValue({
            id: 'team-public-1',
            name: 'Austin Bats',
            isPublic: true,
            active: true,
            sport: 'Baseball',
            description: 'Community baseball team.',
            photoUrl: 'https://example.com/team.png',
            bannerUrl: 'https://example.com/squad.jpg',
            bannerPath: 'private/cleanup-path',
            city: 'Austin',
            state: 'TX',
            zip: '78701',
            leagueUrl: 'https://league.example.test/standings',
            standingsConfig: {
                enabled: true,
                rankingMode: 'win_pct',
                points: { win: 5, tie: 2, loss: -1, overtime: 1 },
                maxGoalDiff: 7,
                tiebreakers: ['head_to_head', 'point_diff'],
                twoTeamTiebreakers: ['head_to_head'],
                multiTeamTiebreakers: ['group_head_to_head', 'point_diff'],
                privateFormula: 'do-not-expose'
            },
            ownerId: 'private-owner',
            adminEmails: ['private@example.com']
        });

        await expect(getPublicTeamDetail('team-public-1')).resolves.toEqual({
            id: 'team-public-1',
            name: 'Austin Bats',
            sport: 'Baseball',
            description: 'Community baseball team.',
            photoUrl: 'https://example.com/team.png',
            bannerUrl: 'https://example.com/squad.jpg',
            city: 'Austin',
            state: 'TX',
            zip: '78701',
            location: 'Austin, TX',
            leagueUrl: 'https://league.example.test/standings',
            standingsConfig: {
                enabled: true,
                rankingMode: 'win_pct',
                points: { win: 5, tie: 2, loss: -1 },
                maxGoalDiff: 7,
                tiebreakers: ['head_to_head', 'point_diff'],
                twoTeamTiebreakers: ['head_to_head'],
                multiTeamTiebreakers: ['group_head_to_head', 'point_diff']
            },
            standings: null
        });
        expect(dbMocks.getPublicTeamProfile).toHaveBeenCalledWith('team-public-1');
    });

    it('fails closed for managed private profiles and unsafe league configuration', async () => {
        dbMocks.getPublicTeamProfile
            .mockResolvedValueOnce({
                id: 'team-private-1',
                name: 'Private Bats',
                isPublic: false,
                active: true,
                leagueUrl: 'https://league.example.test/private'
            })
            .mockResolvedValueOnce({
                id: 'team-public-1',
                name: 'Austin Bats',
                isPublic: true,
                active: true,
                leagueUrl: 'https://user:secret@league.example.test/standings',
                bannerUrl: 'javascript:alert(1)',
                standingsConfig: {
                    enabled: true,
                    rankingMode: 'unexpected',
                    points: { win: '3', tie: 1, loss: 0 },
                    maxGoalDiff: -4,
                    tiebreakers: ['head_to_head', '', 42],
                    twoTeamTiebreakers: 'not-an-array'
                }
            });

        await expect(getPublicTeamDetail('team-private-1')).rejects.toThrow('Public team not found.');
        await expect(getPublicTeamDetail('team-public-1')).resolves.toEqual(expect.objectContaining({
            leagueUrl: null,
            bannerUrl: null,
            standingsConfig: {
                enabled: true,
                rankingMode: 'points',
                points: { win: null, tie: 1, loss: 0 },
                maxGoalDiff: null,
                tiebreakers: ['head_to_head'],
                twoTeamTiebreakers: [],
                multiTeamTiebreakers: []
            }
        }));
    });

    it('rejects a public profile whose identity does not match the request', async () => {
        dbMocks.getPublicTeamProfile.mockResolvedValue({
            id: 'team-other',
            name: 'Other Team',
            isPublic: true,
            active: true
        });

        await expect(getPublicTeamDetail('team-public-1')).rejects.toThrow('Public team not found.');
    });

    it('normalizes completed public home and away games into native standings inputs', async () => {
        dbMocks.getPublicTeamGamesProjection.mockResolvedValue({
            team: { id: 'team-public-1', name: 'Austin Bats' },
            games: [
                {
                    id: 'home-final',
                    startsAt: '2026-08-01T18:00:00.000Z',
                    opponent: 'Owls',
                    isHome: true,
                    status: 'completed',
                    teamScore: 4,
                    opponentScore: 1,
                    tournament: {
                        divisionName: '10U Gold',
                        poolName: 'Pool A',
                        bracketAdminNotes: 'private'
                    },
                    summary: 'must not cross the standings boundary'
                },
                {
                    id: 'away-tie',
                    startsAt: '2026-08-02T18:00:00.000Z',
                    opponent: 'Foxes',
                    isHome: false,
                    status: 'final',
                    liveStatus: 'completed',
                    teamScore: 0,
                    opponentScore: 0,
                    tournament: { division: '10U', poolName: 'Pool B' }
                }
            ]
        });

        await expect(getPublicTeamStandingsInputs('team-public-1')).resolves.toEqual([
            {
                id: 'home-final',
                date: new Date('2026-08-01T18:00:00.000Z'),
                homeTeam: 'Austin Bats',
                awayTeam: 'Owls',
                homeScore: 4,
                awayScore: 1,
                status: 'completed',
                tournament: { divisionName: '10U Gold', poolName: 'Pool A' }
            },
            {
                id: 'away-tie',
                date: new Date('2026-08-02T18:00:00.000Z'),
                homeTeam: 'Foxes',
                awayTeam: 'Austin Bats',
                homeScore: 0,
                awayScore: 0,
                status: 'completed',
                tournament: { division: '10U', poolName: 'Pool B' }
            }
        ]);
        expect(dbMocks.getPublicTeamGamesProjection).toHaveBeenCalledWith('team-public-1');
    });

    it('returns the five newest completed public results from the current team perspective', async () => {
        dbMocks.getPublicTeamGamesProjection.mockResolvedValue({
            team: { id: 'team-public-1', name: 'Austin Bats' },
            games: [
                { id: 'oldest', startsAt: '2026-08-01T18:00:00.000Z', opponent: 'Old Owls', status: 'completed', teamScore: 1, opponentScore: 0 },
                { id: 'loss', startsAt: '2026-08-05T18:00:00.000Z', opponent: 'Foxes', isHome: false, status: 'completed', teamScore: 1, opponentScore: 3 },
                { id: 'win', startsAt: '2026-08-04T18:00:00.000Z', opponent: 'Bears', status: 'final', teamScore: 4, opponentScore: 2 },
                { id: 'newest-draw', startsAt: '2026-08-06T18:00:00.000Z', opponent: 'Cats', status: 'completed', teamScore: 2, opponentScore: 2 },
                { id: 'draw', startsAt: '2026-08-03T18:00:00.000Z', opponent: 'Hawks', status: 'finished', teamScore: 0, opponentScore: 0 },
                { id: 'older-loss', startsAt: '2026-08-02T18:00:00.000Z', opponent: 'Wolves', status: 'complete', teamScore: 2, opponentScore: 5 }
            ]
        });

        await expect(getPublicTeamRecentResults('team-public-1')).resolves.toEqual([
            { id: 'newest-draw', date: new Date('2026-08-06T18:00:00.000Z'), opponent: 'Cats', teamScore: 2, opponentScore: 2, result: 'draw' },
            { id: 'loss', date: new Date('2026-08-05T18:00:00.000Z'), opponent: 'Foxes', teamScore: 1, opponentScore: 3, result: 'loss' },
            { id: 'win', date: new Date('2026-08-04T18:00:00.000Z'), opponent: 'Bears', teamScore: 4, opponentScore: 2, result: 'win' },
            { id: 'draw', date: new Date('2026-08-03T18:00:00.000Z'), opponent: 'Hawks', teamScore: 0, opponentScore: 0, result: 'draw' },
            { id: 'older-loss', date: new Date('2026-08-02T18:00:00.000Z'), opponent: 'Wolves', teamScore: 2, opponentScore: 5, result: 'loss' }
        ]);
    });

    it('keeps ordered statsheet and live-only completion while rejecting contradictions', async () => {
        const completedGame = (id: string, overrides: Record<string, unknown>) => ({
            id,
            teamId: 'team-public-1',
            startsAt: `2026-08-${id.slice(-2)}T18:00:00.000Z`,
            opponent: `Opponent ${id}`,
            isHome: true,
            teamScore: 3,
            opponentScore: 1,
            ...overrides
        });
        dbMocks.getPublicTeamGamesProjection.mockResolvedValue({
            team: { id: 'team-public-1', name: 'Austin Bats' },
            games: [
                completedGame('game-01', { status: 'completed', sourceStatus: 'completed', liveStatus: 'scheduled' }),
                completedGame('game-02', { status: 'completed', sourceStatus: null, liveStatus: 'completed' }),
                completedGame('game-03', { status: 'completed', sourceStatus: 'scheduled', liveStatus: 'completed' }),
                completedGame('game-04', { status: 'completed', sourceStatus: 'completed', liveStatus: 'live' }),
                completedGame('game-05', { status: 'completed', sourceStatus: 'completed', liveStatus: 'cancelled' })
            ]
        });

        const results = await getPublicTeamRecentResults('team-public-1');

        expect(results.map((result) => result.id)).toEqual(['game-02', 'game-01']);
    });

    it('excludes scheduled, live, private, and practice games from recent results', async () => {
        const completedGame = {
            startsAt: '2026-08-01T18:00:00.000Z',
            opponent: 'Owls',
            status: 'completed',
            teamScore: 2,
            opponentScore: 1
        };
        dbMocks.getPublicTeamGamesProjection.mockResolvedValue({
            team: { id: 'team-public-1', name: 'Austin Bats' },
            games: [
                { ...completedGame, id: 'valid' },
                { ...completedGame, id: 'scheduled', status: 'scheduled' },
                { ...completedGame, id: 'live', status: 'live' },
                { ...completedGame, id: 'live-marker', liveStatus: 'live' },
                { ...completedGame, id: 'private', visibility: 'private' },
                { ...completedGame, id: 'practice', type: 'practice' }
            ]
        });

        await expect(getPublicTeamRecentResults('team-public-1')).resolves.toEqual([
            { id: 'valid', date: new Date('2026-08-01T18:00:00.000Z'), opponent: 'Owls', teamScore: 2, opponentScore: 1, result: 'win' }
        ]);
    });

    it('returns an empty recent-results list when no public games are completed', async () => {
        dbMocks.getPublicTeamGamesProjection.mockResolvedValue({
            team: { id: 'team-public-1', name: 'Austin Bats' },
            games: []
        });

        await expect(getPublicTeamRecentResults('team-public-1')).resolves.toEqual([]);
    });

    it('excludes non-public, non-final, practice, private, mismatched, and malformed projections', async () => {
        const validGame = {
            startsAt: '2026-08-01T18:00:00.000Z',
            opponent: 'Owls',
            status: 'completed',
            teamScore: 2,
            opponentScore: 1
        };
        dbMocks.getPublicTeamGamesProjection.mockResolvedValue({
            team: { id: 'team-public-1', name: 'Austin Bats' },
            games: [
                { ...validGame, id: 'valid' },
                { ...validGame, id: 'scheduled', status: 'scheduled' },
                { ...validGame, id: 'live-status', status: 'live' },
                { ...validGame, id: 'live-marker', liveStatus: 'live' },
                { ...validGame, id: 'practice', type: 'practice' },
                { ...validGame, id: 'private-visibility', visibility: 'private' },
                { ...validGame, id: 'is-private', isPrivate: true },
                { ...validGame, id: 'private', private: true },
                { ...validGame, id: 'deleted', deleted: true },
                { ...validGame, id: 'wrong-team', teamId: 'team-other' },
                { ...validGame, id: 'bad-date', startsAt: 'not-a-date' },
                { ...validGame, id: 'no-opponent', opponent: '' },
                { ...validGame, id: 'missing-score', teamScore: null },
                { ...validGame, id: 'numeric-string', teamScore: '2' },
                { ...validGame, id: 'negative-score', teamScore: -1 },
                { ...validGame, id: 'infinite-score', teamScore: Number.POSITIVE_INFINITY }
            ]
        });

        const result = await getPublicTeamStandingsInputs('team-public-1');

        expect(result.map((game) => game.id)).toEqual(['valid']);
        expect(JSON.stringify(result)).not.toContain('private');
    });

    it('rejects mismatched and non-public team projection responses without fallback', async () => {
        dbMocks.getPublicTeamGamesProjection
            .mockResolvedValueOnce({ team: { id: 'team-other', name: 'Other Team' }, games: [] })
            .mockRejectedValueOnce(Object.assign(new Error('Public team not found.'), { code: 'functions/not-found' }));

        await expect(getPublicTeamStandingsInputs('team-public-1')).rejects.toThrow('Public team not found.');
        await expect(getPublicTeamStandingsInputs('team-private-1')).rejects.toMatchObject({ code: 'functions/not-found' });
        expect(dbMocks.getPublicTeamGamesProjection).toHaveBeenCalledTimes(2);
    });

    it('builds privacy-safe points standings with native parity and configured points', () => {
        const config = {
            enabled: true,
            rankingMode: 'points' as const,
            points: { win: 5, tie: 2, loss: -1 },
            maxGoalDiff: null,
            tiebreakers: ['point_diff'],
            twoTeamTiebreakers: ['point_diff'],
            multiTeamTiebreakers: ['point_diff']
        };
        const games = [
            { id: 'win', date: new Date('2026-08-01T18:00:00Z'), homeTeam: 'Austin Bats', awayTeam: 'Owls', homeScore: 4, awayScore: 1, status: 'completed' as const },
            { id: 'tie', date: new Date('2026-08-02T18:00:00Z'), homeTeam: 'Foxes', awayTeam: 'Austin Bats', homeScore: 2, awayScore: 2, status: 'completed' as const }
        ];

        const expected = computeNativeStandings(games, config).map((row) => ({
            rank: row.rank,
            team: row.team,
            record: row.record,
            points: row.points
        }));
        expect(buildPublicTeamStandings('Austin Bats', config, games)).toEqual({
            label: 'Points table',
            rows: expected,
            currentRow: expected.find((row) => row.team === 'Austin Bats')
        });
    });

    it('builds privacy-safe win-percentage standings with native ranking and tie-break parity', () => {
        const config = {
            enabled: true,
            rankingMode: 'win_pct' as const,
            points: { win: 3, tie: 1, loss: 0 },
            maxGoalDiff: null,
            tiebreakers: ['point_diff'],
            twoTeamTiebreakers: ['point_diff'],
            multiTeamTiebreakers: ['point_diff']
        };
        const games = [
            { id: 'a-win', date: new Date('2026-08-01T18:00:00Z'), homeTeam: 'Austin Bats', awayTeam: 'Owls', homeScore: 4, awayScore: 1, status: 'completed' as const },
            { id: 'a-loss', date: new Date('2026-08-02T18:00:00Z'), homeTeam: 'Foxes', awayTeam: 'Austin Bats', homeScore: 2, awayScore: 1, status: 'completed' as const },
            { id: 'owls-win', date: new Date('2026-08-03T18:00:00Z'), homeTeam: 'Owls', awayTeam: 'Foxes', homeScore: 3, awayScore: 2, status: 'completed' as const }
        ];

        const expected = computeNativeStandings(games, config).map((row) => ({
            rank: row.rank,
            team: row.team,
            record: row.record,
            winPct: row.winPct
        }));
        expect(buildPublicTeamStandings('Austin Bats', config, games)).toEqual({
            label: 'Win percentage',
            rows: expected,
            currentRow: expected.find((row) => row.team === 'Austin Bats')
        });
    });

    it('returns an empty or unavailable result without throwing for no eligible games or disabled standings', async () => {
        dbMocks.getPublicTeamProfile.mockResolvedValue({
            id: 'team-public-1', name: 'Austin Bats', isPublic: true, active: true,
            standingsConfig: { enabled: true, rankingMode: 'points', points: { win: 3, tie: 1, loss: 0 } }
        });
        dbMocks.getPublicTeamGamesProjection.mockResolvedValue({ team: { id: 'team-public-1', name: 'Austin Bats' }, games: [] });

        await expect(getPublicTeamStandings('team-public-1')).resolves.toEqual({
            label: 'Points table', rows: [], currentRow: null
        });
        expect(buildPublicTeamStandings('Austin Bats', { enabled: false, rankingMode: 'points', points: null, maxGoalDiff: null, tiebreakers: [], twoTeamTiebreakers: [], multiTeamTiebreakers: [] }, [])).toBeNull();
    });

    describe('public team listing cache', () => {
        function createDeferred<T>() {
            let resolve!: (value: T) => void;
            let reject!: (reason?: unknown) => void;
            const promise = new Promise<T>((res, rej) => {
                resolve = res;
                reject = rej;
            });
            return { promise, resolve, reject };
        }

        it('serves fresh cached pages with normalized search keys and coalesces identical in-flight requests', async () => {
            const firstRequest = createDeferred<{ teams: any[]; nextCursor: string | null }>();
            dbMocks.discoverPublicTeams.mockReturnValueOnce(firstRequest.promise);

            const concurrentA = getPublicTeamsPage({ searchText: '  Austin   TX ', includeRosterCounts: false, pageSize: 24 });
            const concurrentB = getPublicTeamsPage({ searchText: 'austin tx', includeRosterCounts: false, pageSize: 24 });

            expect(dbMocks.discoverPublicTeams).toHaveBeenCalledTimes(1);
            firstRequest.resolve({
                teams: [{ id: 'team-austin-1', name: 'Austin Bats', city: 'Austin', state: 'TX' }],
                nextCursor: 'cursor-2'
            });

            const [resultA, resultB] = await Promise.all([concurrentA, concurrentB]);
            expect(resultA.teams.map((t) => t.teamId)).toEqual(['team-austin-1']);
            expect(resultB.teams.map((t) => t.teamId)).toEqual(['team-austin-1']);
            expect(resultA).not.toBe(resultB);

            const cachedPeek = getCachedPublicTeamsPage({ searchText: 'AUSTIN TX', includeRosterCounts: false, pageSize: 24 });
            expect(cachedPeek?.teams.map((t) => t.teamId)).toEqual(['team-austin-1']);

            const warmResult = await getPublicTeamsPage({ searchText: 'AUSTIN   tx', includeRosterCounts: false, pageSize: 24 });
            expect(warmResult.teams.map((t) => t.teamId)).toEqual(['team-austin-1']);
            expect(dbMocks.discoverPublicTeams).toHaveBeenCalledTimes(1);
        });

        it('returns stale cached pages immediately, coalesces background revalidation, and fetches fresh once expired', async () => {
            vi.useFakeTimers();
            vi.setSystemTime(new Date('2026-08-01T12:00:00Z'));

            dbMocks.discoverPublicTeams.mockResolvedValueOnce({
                teams: [{ id: 'team-v1', name: 'Austin Bats v1', city: 'Austin', state: 'TX' }],
                nextCursor: 'cursor-v1'
            });

            const initial = await getPublicTeamsPage({ includeRosterCounts: false, staleWhileRevalidate: true });
            expect(initial.teams[0].teamName).toBe('Austin Bats v1');
            expect(dbMocks.discoverPublicTeams).toHaveBeenCalledTimes(1);

            // Advance past fresh TTL into stale-while-revalidate window.
            vi.advanceTimersByTime(PUBLIC_TEAMS_LISTING_FRESH_TTL_MS + 1000);

            const revalidation = createDeferred<{ teams: any[]; nextCursor: string | null }>();
            dbMocks.discoverPublicTeams.mockReturnValueOnce(revalidation.promise);
            const onRefreshA = vi.fn();
            const onRefreshB = vi.fn();

            const staleA = await getPublicTeamsPage({
                includeRosterCounts: false,
                staleWhileRevalidate: true,
                onBackgroundRefresh: onRefreshA
            });
            const staleB = await getPublicTeamsPage({
                includeRosterCounts: false,
                staleWhileRevalidate: true,
                onBackgroundRefresh: onRefreshB
            });

            expect(staleA.teams[0].teamName).toBe('Austin Bats v1');
            expect(staleB.teams[0].teamName).toBe('Austin Bats v1');
            expect(dbMocks.discoverPublicTeams).toHaveBeenCalledTimes(2);
            expect(onRefreshA).not.toHaveBeenCalled();
            expect(onRefreshB).not.toHaveBeenCalled();

            revalidation.resolve({
                teams: [{ id: 'team-v2', name: 'Austin Bats v2', city: 'Austin', state: 'TX' }],
                nextCursor: 'cursor-v2'
            });
            await vi.waitFor(() => {
                expect(onRefreshA).toHaveBeenCalledTimes(1);
                expect(onRefreshB).toHaveBeenCalledTimes(1);
            });
            expect(onRefreshA.mock.calls[0][0].teams[0].teamName).toBe('Austin Bats v2');
            expect(getCachedPublicTeamsPage({ includeRosterCounts: false })?.teams[0].teamName).toBe('Austin Bats v2');

            // Advance past fresh + max stale window (expired).
            vi.advanceTimersByTime(PUBLIC_TEAMS_LISTING_FRESH_TTL_MS + PUBLIC_TEAMS_LISTING_MAX_STALE_MS + 1000);
            expect(getCachedPublicTeamsPage({ includeRosterCounts: false })).toBeNull();

            dbMocks.discoverPublicTeams.mockResolvedValueOnce({
                teams: [{ id: 'team-v3', name: 'Austin Bats v3', city: 'Austin', state: 'TX' }],
                nextCursor: null
            });
            const freshAfterExpiry = await getPublicTeamsPage({ includeRosterCounts: false, staleWhileRevalidate: true });
            expect(freshAfterExpiry.teams[0].teamName).toBe('Austin Bats v3');
            expect(dbMocks.discoverPublicTeams).toHaveBeenCalledTimes(3);
        });

        it('isolates cache keys by search query, cursor, pageSize, includeRosterCounts, and viewer/visibility context', async () => {
            dbMocks.discoverPublicTeams.mockImplementation(async ({ searchText, cursor, pageSize }: any) => ({
                teams: [{ id: `team-${searchText || 'all'}-${cursor || 'p1'}-${pageSize}`, name: `${searchText || 'All'} Team` }],
                nextCursor: null
            }));

            await getPublicTeamsPage({ searchText: '', cursor: null, pageSize: 24, includeRosterCounts: false, viewerUserId: null });
            await getPublicTeamsPage({ searchText: 'all', cursor: null, pageSize: 24, includeRosterCounts: false, viewerUserId: null });
            await getPublicTeamsPage({ searchText: '', cursor: 'cursor-2', pageSize: 24, includeRosterCounts: false, viewerUserId: null });
            await getPublicTeamsPage({ searchText: '', cursor: null, pageSize: 12, includeRosterCounts: false, viewerUserId: null });
            await getPublicTeamsPage({ searchText: '', cursor: null, pageSize: 24, includeRosterCounts: true, viewerUserId: null });
            await getPublicTeamsPage({ searchText: '', cursor: null, pageSize: 24, includeRosterCounts: false, viewerUserId: 'user-1' });
            await getPublicTeamsPage({ searchText: '', cursor: null, pageSize: 24, includeRosterCounts: false, viewerUserId: 'user-2' });
            await getPublicTeamsPage({ searchText: '', cursor: null, pageSize: 24, includeRosterCounts: false, viewerUserId: 'user-1', visibilityContext: 'custom' });

            expect(dbMocks.discoverPublicTeams).toHaveBeenCalledTimes(8);

            // Repeat each exact variant -> all 8 should hit cache without new backend calls.
            await getPublicTeamsPage({ searchText: '', cursor: null, pageSize: 24, includeRosterCounts: false, viewerUserId: null });
            await getPublicTeamsPage({ searchText: 'all', cursor: null, pageSize: 24, includeRosterCounts: false, viewerUserId: null });
            await getPublicTeamsPage({ searchText: '', cursor: 'cursor-2', pageSize: 24, includeRosterCounts: false, viewerUserId: null });
            await getPublicTeamsPage({ searchText: '', cursor: null, pageSize: 12, includeRosterCounts: false, viewerUserId: null });
            await getPublicTeamsPage({ searchText: '', cursor: null, pageSize: 24, includeRosterCounts: true, viewerUserId: null });
            await getPublicTeamsPage({ searchText: '', cursor: null, pageSize: 24, includeRosterCounts: false, viewerUserId: 'user-1' });
            await getPublicTeamsPage({ searchText: '', cursor: null, pageSize: 24, includeRosterCounts: false, viewerUserId: 'user-2' });
            await getPublicTeamsPage({ searchText: '', cursor: null, pageSize: 24, includeRosterCounts: false, viewerUserId: 'user-1', visibilityContext: 'custom' });

            expect(dbMocks.discoverPublicTeams).toHaveBeenCalledTimes(8);
        });

        it('clears cache on clearAppDataCache and invalidatePublicTeamsListingCache and ignores stale pre-invalidation in-flight results', async () => {
            dbMocks.discoverPublicTeams.mockResolvedValueOnce({
                teams: [{ id: 'team-1', name: 'Public Team 1' }],
                nextCursor: null
            });
            await getPublicTeamsPage({ includeRosterCounts: false, viewerUserId: 'user-1' });
            expect(getCachedPublicTeamsPage({ includeRosterCounts: false, viewerUserId: 'user-1' })).not.toBeNull();

            // Sign-out / account change calls clearAppDataCache().
            clearAppDataCache();
            expect(getCachedPublicTeamsPage({ includeRosterCounts: false, viewerUserId: 'user-1' })).toBeNull();

            // In-flight request started before visibility invalidation must not repopulate cache.
            const inFlightBeforeMutation = createDeferred<{ teams: any[]; nextCursor: string | null }>();
            dbMocks.discoverPublicTeams.mockReturnValueOnce(inFlightBeforeMutation.promise);
            const pendingFetch = getPublicTeamsPage({ includeRosterCounts: false });
            invalidatePublicTeamsListingCache();

            inFlightBeforeMutation.resolve({
                teams: [{ id: 'team-stale', name: 'Now Private Team' }],
                nextCursor: null
            });
            await pendingFetch;
            expect(getCachedPublicTeamsPage({ includeRosterCounts: false })).toBeNull();

            // Next fetch runs fresh after invalidation.
            dbMocks.discoverPublicTeams.mockResolvedValueOnce({
                teams: [{ id: 'team-fresh', name: 'Fresh Public Team' }],
                nextCursor: null
            });
            const fresh = await getPublicTeamsPage({ includeRosterCounts: false });
            expect(fresh.teams[0].teamId).toBe('team-fresh');
            expect(dbMocks.discoverPublicTeams).toHaveBeenCalledTimes(3);
        });

        it('never caches error responses for initial loads or failed background refreshes', async () => {
            vi.useFakeTimers();
            vi.setSystemTime(new Date('2026-08-01T12:00:00Z'));

            dbMocks.discoverPublicTeams.mockRejectedValueOnce(new Error('Transient failure'));
            await expect(getPublicTeamsPage({ includeRosterCounts: false })).rejects.toThrow('Transient failure');
            expect(getCachedPublicTeamsPage({ includeRosterCounts: false })).toBeNull();

            dbMocks.discoverPublicTeams.mockResolvedValueOnce({
                teams: [{ id: 'team-recovered', name: 'Recovered Team' }],
                nextCursor: null
            });
            const recovered = await getPublicTeamsPage({ includeRosterCounts: false });
            expect(recovered.teams[0].teamId).toBe('team-recovered');

            // Trigger stale background refresh that fails: cached entry stays usable, error is not cached.
            vi.advanceTimersByTime(PUBLIC_TEAMS_LISTING_FRESH_TTL_MS + 1000);
            dbMocks.discoverPublicTeams.mockRejectedValueOnce(new Error('Background failure'));
            const onRefresh = vi.fn();
            const onError = vi.fn();
            const stale = await getPublicTeamsPage({
                includeRosterCounts: false,
                staleWhileRevalidate: true,
                onBackgroundRefresh: onRefresh,
                onBackgroundRefreshError: onError
            });
            expect(stale.teams[0].teamId).toBe('team-recovered');
            await vi.waitFor(() => expect(onError).toHaveBeenCalledTimes(1));
            expect(onRefresh).not.toHaveBeenCalled();
            expect(getCachedPublicTeamsPage({ includeRosterCounts: false })?.teams[0].teamId).toBe('team-recovered');
        });

        it('never uses a cached public listing as authorization for getPublicTeamDetail', async () => {
            dbMocks.discoverPublicTeams.mockResolvedValueOnce({
                teams: [{ id: 'team-flipped-private', name: 'Flipped Team', isPublic: true }],
                nextCursor: null
            });
            const page = await getPublicTeamsPage({ includeRosterCounts: false });
            expect(page.teams[0].teamId).toBe('team-flipped-private');
            expect(getCachedPublicTeamsPage({ includeRosterCounts: false })?.teams[0].teamId).toBe('team-flipped-private');

            // Even while listed in cache, opening team detail must call authoritative getPublicTeamProfile and fail closed.
            dbMocks.getPublicTeamProfile.mockResolvedValueOnce({
                id: 'team-flipped-private',
                name: 'Flipped Team',
                isPublic: false,
                active: true
            });
            await expect(getPublicTeamDetail('team-flipped-private')).rejects.toThrow('Public team not found.');
            expect(dbMocks.getPublicTeamProfile).toHaveBeenCalledWith('team-flipped-private');
        });
    });

    it('reuses a preloaded public profile and shares one in-flight games projection across standings and recent results', async () => {
        dbMocks.getPublicTeamProfile.mockResolvedValue({
            id: 'team-public-1',
            name: 'Austin Bats',
            isPublic: true,
            active: true,
            standingsConfig: { enabled: true, rankingMode: 'points', points: { win: 3, tie: 1, loss: 0 } }
        });
        let resolveProjection!: (value: unknown) => void;
        dbMocks.getPublicTeamGamesProjection.mockImplementation(() => new Promise((resolve) => {
            resolveProjection = resolve;
        }));

        const profile = await getPublicTeamDetail('team-public-1');
        const standingsPromise = getPublicTeamStandings('team-public-1', { team: profile });
        const recentResultsPromise = getPublicTeamRecentResults('team-public-1');

        expect(dbMocks.getPublicTeamProfile).toHaveBeenCalledTimes(1);
        expect(dbMocks.getPublicTeamGamesProjection).toHaveBeenCalledTimes(1);

        resolveProjection({
            team: { id: 'team-public-1', name: 'Austin Bats' },
            games: [
                {
                    id: 'game-1',
                    startsAt: '2026-08-06T18:00:00.000Z',
                    opponent: 'Northside Owls',
                    isHome: true,
                    status: 'completed',
                    teamScore: 4,
                    opponentScore: 1
                }
            ]
        });

        const [standings, recentResults] = await Promise.all([standingsPromise, recentResultsPromise]);
        expect(standings?.currentRow).toEqual(expect.objectContaining({ team: 'Austin Bats', points: 3 }));
        expect(recentResults).toEqual([
            {
                id: 'game-1',
                date: new Date('2026-08-06T18:00:00.000Z'),
                opponent: 'Northside Owls',
                teamScore: 4,
                opponentScore: 1,
                result: 'win'
            }
        ]);
        expect(dbMocks.getPublicTeamProfile).toHaveBeenCalledTimes(1);
        expect(dbMocks.getPublicTeamGamesProjection).toHaveBeenCalledTimes(1);
    });

    it('skips profile refetch and games projection when preloaded profile has standings disabled or null', async () => {
        const disabledProfile = {
            id: 'team-public-1',
            name: 'Austin Bats',
            sport: 'Baseball',
            description: null,
            photoUrl: null,
            city: 'Austin',
            state: 'TX',
            zip: '78701',
            location: 'Austin, TX',
            leagueUrl: null,
            standingsConfig: {
                enabled: false,
                rankingMode: 'points' as const,
                points: null,
                maxGoalDiff: null,
                tiebreakers: [],
                twoTeamTiebreakers: [],
                multiTeamTiebreakers: []
            },
            standings: null
        };

        await expect(getPublicTeamStandings('team-public-1', { team: disabledProfile })).resolves.toBeNull();
        await expect(getPublicTeamStandings('team-public-1', { team: { ...disabledProfile, standingsConfig: null } })).resolves.toBeNull();
        expect(dbMocks.getPublicTeamProfile).not.toHaveBeenCalled();
        expect(dbMocks.getPublicTeamGamesProjection).not.toHaveBeenCalled();
    });

    it('falls back to getPublicTeamDetail when preloaded profile does not match the requested team', async () => {
        dbMocks.getPublicTeamProfile.mockResolvedValue({
            id: 'team-public-2',
            name: 'Boston Sox',
            isPublic: true,
            active: true,
            standingsConfig: { enabled: false, rankingMode: 'points' }
        });

        await expect(getPublicTeamStandings('team-public-2', {
            team: {
                id: 'team-public-1',
                name: 'Austin Bats',
                sport: null,
                description: null,
                photoUrl: null,
                city: null,
                state: null,
                zip: null,
                location: null,
                leagueUrl: null,
                standingsConfig: {
                    enabled: true,
                    rankingMode: 'points',
                    points: null,
                    maxGoalDiff: null,
                    tiebreakers: [],
                    twoTeamTiebreakers: [],
                    multiTeamTiebreakers: []
                },
                standings: null
            }
        })).resolves.toBeNull();
        expect(dbMocks.getPublicTeamProfile).toHaveBeenCalledTimes(1);
        expect(dbMocks.getPublicTeamProfile).toHaveBeenCalledWith('team-public-2');
        expect(dbMocks.getPublicTeamGamesProjection).not.toHaveBeenCalled();
    });

    it('clears in-flight games projection tracking after settlement so retries and new visits fetch fresh data', async () => {
        dbMocks.getPublicTeamGamesProjection
            .mockRejectedValueOnce(new Error('temporary projection outage'))
            .mockResolvedValueOnce({
                team: { id: 'team-public-1', name: 'Austin Bats' },
                games: [
                    {
                        id: 'game-retry',
                        startsAt: '2026-08-06T18:00:00.000Z',
                        opponent: 'Metro Foxes',
                        isHome: true,
                        status: 'completed',
                        teamScore: 3,
                        opponentScore: 2
                    }
                ]
            });

        const failedParallel = Promise.allSettled([
            getPublicTeamStandingsInputs('team-public-1'),
            getPublicTeamRecentResults('team-public-1')
        ]);
        const [standingsFailure, recentFailure] = await failedParallel;
        expect(standingsFailure.status).toBe('rejected');
        expect(recentFailure.status).toBe('rejected');
        expect(dbMocks.getPublicTeamGamesProjection).toHaveBeenCalledTimes(1);

        const retried = await getPublicTeamRecentResults('team-public-1');
        expect(retried.map((game) => game.id)).toEqual(['game-retry']);
        expect(dbMocks.getPublicTeamGamesProjection).toHaveBeenCalledTimes(2);
    });
});
