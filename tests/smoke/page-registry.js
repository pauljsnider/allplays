const DEFAULT_TEAM_ID = 'ikouRgrXG66iHqgiDOxr';

export function getSmokeContext() {
    return {
        suite: process.env.SMOKE_SUITE || 'preview',
        teamId: process.env.SMOKE_TEAM_ID || DEFAULT_TEAM_ID,
        gameId: process.env.SMOKE_GAME_ID || '',
        playerId: process.env.SMOKE_PLAYER_ID || ''
    };
}

function buildOptionalCorePages({ teamId, gameId, playerId }) {
    const pages = [
        {
            name: 'team details',
            path: `/team.html#teamId=${teamId}`,
            titlePatterns: [/Team Details - ALL PLAYS/i],
            readySelectors: ['#schedule-list', 'main'],
            forbiddenTexts: [/Team not found/i]
        }
    ];

    if (gameId) {
        pages.push(
            {
                name: 'game report',
                path: `/game.html#teamId=${teamId}&gameId=${gameId}`,
                titlePatterns: [/Match Report - ALL PLAYS/i],
                readySelectors: ['#game-header', '#stats-body', '#game-log'],
                forbiddenTexts: [/Error loading game\./i, /Game not found/i, /Please sign in to view this game\./i]
            },
            {
                name: 'live game',
                path: `/live-game.html?teamId=${teamId}&gameId=${gameId}`,
                titlePatterns: [/Live Game - ALL PLAYS/i],
                readySelectors: ['#scoreboard', '#plays-feed', '#stats-panel'],
                forbiddenTexts: [/Game not found\./i]
            }
        );
    }

    if (playerId) {
        pages.push({
            name: 'player details without game context',
            path: `/player.html#teamId=${teamId}&playerId=${playerId}`,
            titlePatterns: [/Player Details - ALL PLAYS/i],
            requiredSelectors: ['#player-header', '#season-overview', '#game-stats'],
            forbiddenTexts: [/Player not found/i, /Error loading player details/i],
            expectedAttributes: [
                { selector: '#back-link', attribute: 'href', value: `team.html#teamId=${teamId}` }
            ],
            tabChecks: [
                { tab: '#tab-season', content: '#content-season' },
                { tab: '#tab-games', content: '#content-games' }
            ],
            hiddenSelectors: ['#player-game-insights-section']
        });
    }

    if (gameId && playerId) {
        pages.push({
            name: 'player details',
            path: `/player.html#teamId=${teamId}&gameId=${gameId}&playerId=${playerId}`,
            titlePatterns: [/Player Details - ALL PLAYS/i],
            readySelectors: ['#player-header', '#season-overview', '#game-stats'],
            forbiddenTexts: [/Player not found/i, /Error loading player details/i]
        });
    }

    return pages;
}

export function getPublicSmokePages() {
    return [
        {
            name: 'parent marketing preferences',
            path: '/unsubscribe.html',
            titlePatterns: [/Email preferences .* ALL PLAYS/i],
            readySelectors: ['#status']
        },
        {
            name: 'homepage',
            path: '/',
            titlePatterns: [/ALL PLAYS/i],
            readySelectors: ['body']
        },
        {
            name: 'app authentication',
            path: '/app/#/auth',
            titlePatterns: [/ALL PLAYS APP/i],
            readySelectors: ['#root']
        },
        {
            name: 'teams',
            path: '/teams.html',
            titlePatterns: [/Teams - ALL PLAYS/i],
            readySelectors: ['#teams-list']
        },
        {
            name: 'scoreboard widget',
            path: '/widget-scoreboard.html',
            titlePatterns: [/ALL PLAYS Scoreboard Widget/i],
            readySelectors: ['#scoreboard-widget']
        },
        {
            name: 'live game overlay preview',
            path: '/live-game-overlay.html?demo=1',
            titlePatterns: [/Live Game Broadcast - ALL PLAYS/i],
            readySelectors: ['#broadcast-stage', '#score-bug', '#overlay-video']
        },
        {
            name: 'diamond live viewer shell',
            path: '/live-game-diamond-v2.html',
            titlePatterns: [/Diamond Live.*ALL PLAYS/i],
            readySelectors: ['#diamond-viewer-error', '#diamond-viewer-loading']
        },
        {
            name: 'privacy policy',
            path: '/privacy.html',
            titlePatterns: [/Privacy Policy.*ALL PLAYS/i],
            readySelectors: ['main']
        },
        {
            name: 'terms of use',
            path: '/terms.html',
            titlePatterns: [/Terms of Use.*ALL PLAYS/i],
            readySelectors: ['main']
        },
        {
            name: 'support',
            path: '/support.html',
            titlePatterns: [/Support.*ALL PLAYS/i],
            readySelectors: ['main']
        },
        {
            name: 'account deletion',
            path: '/account-deletion.html',
            titlePatterns: [/Delete Account.*ALL PLAYS/i],
            readySelectors: ['main']
        },
        {
            name: 'compare',
            path: '/compare.html',
            titlePatterns: [/ALL PLAYS/i],
            readySelectors: ['#header-container', 'footer']
        },
        {
            name: 'about',
            path: '/about.html',
            titlePatterns: [/ALL PLAYS/i],
            readySelectors: ['#header-container', 'footer']
        },
        {
            name: 'app landing',
            path: '/app.html',
            titlePatterns: [/ALL PLAYS/i],
            readySelectors: ['#header-container', 'footer']
        }
    ];
}

export function getPreviewBootPages(context) {
    const { teamId } = context;

    return [
        {
            name: 'badge controller boot',
            path: '/badge-controller.html',
            titlePatterns: [/ALL PLAYS.*Badge Controller/i],
            readySelectors: ['#status', '#team'],
        },
        {
            name: 'dashboard boot',
            path: '/dashboard.html',
            titlePatterns: [/ALL PLAYS APP/i],
            readySelectors: ['#root']
        },
        {
            name: 'parent dashboard boot',
            path: '/parent-dashboard.html',
            titlePatterns: [/ALL PLAYS APP/i],
            readySelectors: ['#root']
        },
        {
            name: 'edit schedule boot',
            path: `/edit-schedule.html#teamId=${teamId}`,
            titlePatterns: [/Edit Schedule - ALL PLAYS/i, /ALL PLAYS APP/i],
            readySelectors: ['#add-game-form', '#root']
        },
        {
            name: 'team chat boot',
            path: `/team-chat.html#teamId=${teamId}`,
            titlePatterns: [/Team Chat - ALL PLAYS/i, /ALL PLAYS APP/i],
            readySelectors: ['#messages-container', '#root']
        },
        {
            name: 'certificates demo boot',
            path: '/certificates.html?demo=1#teamId=demo-junior-current',
            titlePatterns: [/Certificates - ALL PLAYS/i],
            readySelectors: ['#cert-setup', '#cert-preview']
        },
        ...buildOptionalCorePages(context)
    ];
}

export function getLegacyAuthenticatedSmokePages(context) {
    const { teamId } = context;

    return [
        {
            name: 'legacy edit schedule',
            path: `/edit-schedule.html#teamId=${teamId}`,
            titlePatterns: [/Edit Schedule - ALL PLAYS/i],
            readySelectors: ['#add-game-form', '#schedule-list']
        },
        {
            name: 'legacy team chat',
            path: `/team-chat.html#teamId=${teamId}`,
            titlePatterns: [/Team Chat - ALL PLAYS/i],
            readySelectors: ['#messages-container', '#message-input']
        },
        {
            name: 'legacy certificates',
            path: `/certificates.html#teamId=${teamId}`,
            titlePatterns: [/Certificates - ALL PLAYS/i],
            readySelectors: ['#cert-setup', '#cert-parent-view']
        }
    ];
}
