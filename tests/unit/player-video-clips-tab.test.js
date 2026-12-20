import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { collectPlayerVideoClips } from '../../js/player-profile-stats.js';
import { GAME_REPLAY_ARCHIVE_FIELDS } from '../../js/game-replay-video.js';

function readPlayerPage() {
    return readFileSync(new URL('../../player.html', import.meta.url), 'utf8');
}

describe('player videos', () => {
    it('keeps the banner intact and places videos between analytics and the stats menu', () => {
        const html = readPlayerPage();

        expect(html).not.toContain('id="tab-clips"');
        const positions = ['player-header', 'season-overview', 'player-trend-chart-section', 'advanced-stats', 'content-clips', 'tab-games']
            .map(id => html.indexOf(`id="${id}"`));
        expect(positions).not.toContain(-1);
        expect(positions).toEqual([...positions].sort((a, b) => a - b));
        expect(html).toContain('id="content-clips"');
        expect(html).toContain("const tabs = ['games', 'season', 'events'];");
    });

    it('renders an empty state for clips without changing existing tab content', () => {
        const html = readPlayerPage();

        expect(html).toContain('No saved clips yet.');
        expect(html).toContain('No playable videos yet. Check Game Events for tracked plays.');
        expect(html).toContain('id="content-games"');
        expect(html).toContain('id="content-season"');
        expect(html).toContain('id="content-events"');
    });

    it('collects only playable player video clips from existing game metadata', () => {
        const clips = collectPlayerVideoClips([
            {
                id: 'game-1',
                opponentName: 'Tigers',
                date: '2026-04-25',
                replayVideo: {
                    url: 'https://cdn.example.com/replay.mp4',
                    posterUrl: 'https://cdn.example.com/poster.jpg',
                    highlights: [
                        { id: 'clip-1', playerIds: ['player-1'], title: 'Fast break', playDescription: 'Layup', startMs: 1000, endMs: 9000 },
                        { id: 'clip-2', playerIds: ['player-1'], title: 'Bad range' },
                        { id: 'clip-3', playerIds: ['player-2'], title: 'Other player', startMs: 0, endMs: 5000 }
                    ]
                },
                gameClips: [
                    { id: 'clip-4', playerId: 'player-1', title: 'Corner three', videoUrl: 'https://video.example.com/clip-4.mp4', thumbnailUrl: 'https://video.example.com/thumb.jpg' },
                    { id: 'clip-5', playerId: 'player-1', title: 'Unsafe', videoUrl: 'javascript:alert(1)' }
                ],
                clipMetadata: [
                    { id: 'clip-6', playerIds: ['player-1'], title: 'Metadata three', playDescription: 'Three pointer', startMs: 10000, endMs: 35000 }
                ],
                clips: [
                    { id: 'clip-7', taggedPlayerIds: ['player-1'], title: 'Saved replay clip', startMs: 40000, endMs: 52000 }
                ]
            }
        ], { teamId: 'team-1', playerId: 'player-1' });

        expect(clips).toEqual([
            {
                id: 'clip-4',
                title: 'Corner three',
                gameDate: '4/25/2026',
                playLabel: 'Highlight',
                url: 'https://video.example.com/clip-4.mp4',
                thumbnailUrl: 'https://video.example.com/thumb.jpg',
                gameLabel: 'Tigers'
            },
            {
                id: 'clip-6',
                title: 'Metadata three',
                gameDate: '4/25/2026',
                playLabel: 'Three pointer',
                url: 'live-game-overlay.html?teamId=team-1&gameId=game-1&replay=true&clipStart=10000&clipEnd=35000',
                thumbnailUrl: 'https://cdn.example.com/poster.jpg',
                gameLabel: 'Tigers'
            },
            {
                id: 'clip-7',
                title: 'Saved replay clip',
                gameDate: '4/25/2026',
                playLabel: 'Highlight',
                url: 'live-game-overlay.html?teamId=team-1&gameId=game-1&replay=true&clipStart=40000&clipEnd=52000',
                thumbnailUrl: 'https://cdn.example.com/poster.jpg',
                gameLabel: 'Tigers'
            },
            {
                id: 'clip-1',
                title: 'Fast break',
                gameDate: '4/25/2026',
                playLabel: 'Layup',
                url: 'live-game-overlay.html?teamId=team-1&gameId=game-1&replay=true&clipStart=1000&clipEnd=9000',
                thumbnailUrl: 'https://cdn.example.com/poster.jpg',
                gameLabel: 'Tigers'
            }
        ]);
    });

    it('does not synthesize player replay clips after every replay alias is cleared', () => {
        const game = {
            id: 'game-legacy',
            replayVideoPublicUrl: 'https://video.example.com/legacy-replay',
            clipMetadata: [
                { id: 'clip-legacy', playerIds: ['player-1'], startMs: 1_000, endMs: 5_000 }
            ]
        };

        expect(collectPlayerVideoClips([game], { teamId: 'team-1', playerId: 'player-1' })).toHaveLength(1);

        GAME_REPLAY_ARCHIVE_FIELDS.forEach((field) => delete game[field]);
        expect(collectPlayerVideoClips([game], { teamId: 'team-1', playerId: 'player-1' })).toEqual([]);
    });
});
