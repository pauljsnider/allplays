// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { formatGameReportEventTimestamp } from '../../js/game-report-stats.js';

const html = readFileSync('game.html', 'utf8');
const source = html.slice(html.indexOf('const gameLogDiv ='), html.indexOf("} else if (eventsLoadStatus !== 'complete')"));
const render = new Function('events', 'gameLogFiltersDiv', 'formatGameReportEventTimestamp', 'escapeHtml', 'cleanPlayByPlayText', source);

function rows(events) {
    document.body.innerHTML = '<div id="filters"></div><div id="game-log"></div>';
    render(events, document.querySelector('#filters'), formatGameReportEventTimestamp, String, String);
    return () => Array.from(document.querySelectorAll('#game-log .flex-grow'), row =>
        [row.firstElementChild.textContent, ...Array.from(row.querySelectorAll('span'), span => span.textContent)]);
}

it('keeps recorded times first and clocks with their plays through filters', () => {
    const times = [0, 1, 2, 3].map(minute => new Date(2026, 0, 1, 9, minute).getTime());
    const recorded = times.map(time => 'Recorded: ' + formatGameReportEventTimestamp(time));
    const read = rows([
        { text: 'First', statKey: 'pts', timestamp: times[0] },
        { text: 'Foul', gameTime: '01:28', timestamp: { seconds: times[1] / 1000 } },
        { text: 'Rebound', timestamp: times[2] },
        { text: 'Second', statKey: 'pts', gameTime: '03:17', timestamp: times[3] }
    ]);
    const all = [['First', recorded[0]], ['Foul', recorded[1], 'Game clock: 01:28'],
        ['Rebound', recorded[2]], ['Second', recorded[3], 'Game clock: 03:17']];
    expect(read()).toEqual(all);
    document.querySelector('[data-pbp-filter="scoring"]').click();
    expect(read()).toEqual([all[0], all[3]]);
    document.querySelector('[data-pbp-filter="all"]').click();
    expect(read()).toEqual(all);
});

it.each([
    [{}, []],
    [{ timestamp: new Date(NaN), gameTime: ' ' }, []],
    [{ gameTime: '00:00' }, ['Game clock: 00:00']],
    [{ clock: '8:00' }, ['Game clock: 8:00']],
    [{ gameTime: ' ', clock: '8:00' }, ['Game clock: 8:00']],
    [{ gameTime: '01:28', clock: '03:17' }, ['Game clock: 01:28']]
])('shows only saved times for %j', (event, expected) => {
    expect(rows([{ text: 'Play', ...event }])()).toEqual([['Play', ...expected]]);
});
