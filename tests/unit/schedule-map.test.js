// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { getScheduleMapHref, looksLikeVenueLocation } from '../../apps/app/src/lib/scheduleLogic.ts';
import * as appMap from '../../apps/app/src/lib/adapters/legacyScheduleMap.ts';
import { mapLink, supportsScheduleForecast } from '../../js/schedule-map.js';
import { escapeHtml } from '../../js/utils.js';
import { getGameReplayLifecycle } from '../../js/game-replay-video.js';
import { teamScheduleHelpers } from './team-schedule-extract.js';

const negative = [
    "Dad's", 'Dad’s', "Mom's house", "Grandma's", 'Nana’s place', 'Dad',
    'Dad’s & <Annex>', 'Coach Example', 'Example, Fixture', 'Sam’s home', 'Park’s', "Park's",
    "Taylor's house", "Coach Taylor's house", "  Coach Taylor’s HOME  ", "Alex and Taylor's place",
    'Miller’s house walk about ten feet down the driveway', 'Taylor’s place in the cul-de-sac',
    'Home', 'Away', 'TBA', 'Location TBD', 'TBD', '  tBd Gym ', 'tBd: Main Gym', '#42 &',
    '   ', '', null, undefined, 42
];
const positive = [
    'Riverside Minerals #8 North', "Miller's #7 North", 'Miller’s #7 North', 'Legacy East',
    'Blue Valley Rec', 'Prairie Star', 'Dad’s #7 North', 'O’Shea East', 'St. Mary’s #12 East', '  Oak & Étoile #12 East  ', 'Aster',
    "Coach Taylor's house walk about ten feet down the driveway to the Gym", "123 Taylor’s home knock first",
    "Coach Taylor's Gym", 'Main Gym', 'Home Field', 'Dad’s Gym', '123 Main St', '12B École St', '  North & South Gym #2  '
];
const travelNotes = [
    'walk to the back door closest to the garage',
    'walk about ten feet down the driveway',
    'walk up the stairs one at a time',
];
const titleCaseNotes = [
    'Go Around Back', 'Turn Left Here', 'Take Shoes Off', 'Drive Slowly', 'Come In Quietly',
    'Go Back Inside', 'Enter From Behind', 'Upstairs Only', 'Parking Around Back', 'On Arrival',
    'Through Back Gate', 'Come Back Later',
];
const householdNotes = [
    ...titleCaseNotes.flatMap(note => [note, note.toLowerCase()]),
    ...travelNotes, ...travelNotes.map(note => note.toUpperCase()),
    'Where the Family Lives', 'When the Hosts Arrive', 'Take the Second Right First',
    'Proceed Via the Patio in Pairs', 'Drop Bags Beside the Shed',
    'Walk to the Back Door Closest to the Garage', 'Walk About Ten Feet Down the Driveway',
    'Turn Into the Driveway Without Knocking', 'Walk to the Gate House Driveway First',
    'Walk Up the Stairs One at a Time', 'Take the Gravel Driveway First', 'Turn Into the Driveway Slowly',
    'walk to the back door. Please knock', 'drive up the driveway keeping to the left',
    'Cross roughly 20 yards beyond the hedge', 'bear left until the porch light flashes',
    'head diagonally across our lawn', 'proceed via the patio in pairs',
    'drop bags beside the shed', 'the spare key is with the neighbors',
    'at the gate', 'KNOCK FIRST', 'Walk to the Back Door', 'Knock First', 'Please Wait',
    'Use Side Door', 'Ring Twice', 'Back Door', 'Walk To The Back Door Closest To The Garage',
    'don’t ring the bell', 'do not ring the bell', 'please don’t knock',
    'walk around back', 'follow the gravel drive', 'just follow the gravel drive',
    'where everyone is meeting', 'where the family lives', 'once you get there knock',
    'when the hosts arrive', 'after we arrive',
    'take the gravel driveway', 'take the second right', 'then take our gravel driveway',
    'walk to the back door', 'walk through the side gate', 'drive up the driveway',
    'head toward the mailbox', 'continue past the mailbox', 'follow along the fence',
    'please turn into our driveway', 'enter from their gravel lane', 'go around the corner',
    'come down our lane', 'pull onto the gravel driveway',
];
// Replay past path-note regressions alongside formerly ambiguous venue names.
const pathContinuations = [
    'take the gravel driveway', 'walk to the back door', 'turn into the driveway',
    'head towards the side gate', 'drive up the driveway', 'follow along our stone walkway',
    'come down their lane', 'walk to the gate house driveway', 'go through the short passage', 'please pull onto the ramp',
    'take the second right', 'walk past the oak fence', 'then step over the low curb'
].flatMap(path => [
    ' all the way to the end', ' first', ' slowly', ' without knocking', ' (slowly)',
    ' and knock', ' until you see us', ' after the van leaves', ' before you ring',
    ' straight to the end', ' — we will meet you there', ' as soon as you arrive',
    ' so we can see you', ' once the light comes on', ' when everyone arrives',
    ' only if the light is on', ' then ring twice', ' quietly', ' again',
    ' please', ' for a minute', ' with your bags', ' up to the fence'
].map(tail => path + tail));
const namedContinuations = [
    'at riverbend', 'EAST', 'Enter From Ash Lane North', 'at #9 South', 'by Étoile & Sons', 'Walk Across Willow Bend', 'Beyond the Hedge',
    'Walk of Fame', 'Follow River', 'Where Eagles Fly', 'Where the Wild Things Are',
    'Once Upon a Time', 'After Hours', 'Near North', 'at Riverbend', 'East', 'on Oak', 'Gym',
    'Take Five', 'Take the Lead', 'Walk to Remember', 'Walk Through Time', 'Drive Up North',
    'Head Toward Morning', 'Continue Past Midnight', 'Follow Along Alder Run',
    'Turn Into Gold', 'Enter From Ash Lane', 'Go Around Again', 'Come Down River',
    'Pull onto Oak', 'Drive Through History', 'Walk to the Door County Annex',
    'Take the Road Less Traveled', 'Turn Into the Driveway Sessions',
    'Head Towards the Gate City Annex', 'Step Over Time',
];
const householdBoundary = ['Taylor', 'Coach Taylor', 'Parents', 'Grandparents'].flatMap(owner =>
    ["'", '’'].flatMap(mark => ['', '  '].flatMap(pad => ['house', 'home', 'place'].flatMap(descriptor =>
        [...[...householdNotes, ...pathContinuations].map(note => [note, false]), ...namedContinuations.map(name => [name, name === 'Gym' || /#\d/.test(name)])]
            .map(([suffix, link]) => [
                pad + owner + mark + (owner.endsWith('s') ? '' : 's') + ' ' +
                (pad ? descriptor.toUpperCase() : descriptor) + ' ' + suffix + pad, link, suffix === 'Gym'
            ])
    )))
);
const possessiveCases = [
    [' house', false], [' HOME', false], [' place', false],
    [' Gym', true], [' note #7 North', true], ['#7 North', true], [' 7 North', false], [' #7A North', false], [' #7 North', true], [' Place East', false],
    [' house.', false], [' house (use side door)', false],
    [' home, back door', false], [' place — knock first', false], ['', false],
    [' house / use side door', false], [' home • back door', false],
    [' place: wait outside', false], [' house | use side door', false],
    [' home… ring bell', false], [' place—knock first', false],
    [' (use side door)', false], [' — knock first', false], [' / back door', false],
    [' • please wait', false], [': call on arrival', false], ['… ring twice', false],
    [' use side door', false], [' knock twice', false], [' house use side door', false], [' place KNOCK FIRST', false], [' HOME please wait outside', false],
    ...['house', 'HOME', 'place'].flatMap(descriptor => [
        ...['down the lane', 'up the hill', 'across the road', 'opposite the mailbox', 'in the cul-de-sac',
            'where we met last week', 'we are meeting there', 'where they live', 'just beyond our driveway'
        ].map(note => [' ' + descriptor + ' ' + note, false]),
        ...['East', 'at Riverbend', 'on Oak', 'Gym', 'Where Eagles Fly', 'Down River', 'of the Arts'
        ].map(name => [' ' + descriptor + ' ' + name, name === 'Gym'])
    ]),
    [' house at the end of the road', false], [' HOME AT THE END OF THE ROAD', false],
    [' place by the blue mailbox', false], [' house across from the fountain', false],
    [' home behind our building', false], [' place next to a red barn', false],
    [' home near their driveway', false], [' house around the corner', false],
    [' House at Riverbend', false], [' Place by Oak & Étoile', false],
    [' House at #7 North', true], [' House at 42 North', false],
    [' house back door', false], [' Home call on arrival', false], [' Place-East', false],
    [' & Sons', false], [' Houseboat', false], [' Home-Court Annex', true], [' Place2', false]
];
const possessiveLabels = [
    'Taylor', 'Coach Taylor', 'Assistant Coach Taylor', 'Avery Taylor',
    'The Taylor Family', 'Jean-Luc Taylor', 'Élodie Taylor', 'Taylor-Smith',
    'Parents', 'Grandparents', 'The Millers', 'Teammates', 'Neighbors'
].flatMap(owner => ["'", '’'].flatMap(mark => ['', '  '].flatMap(pad =>
    possessiveCases.map(([suffix, link]) => [pad + owner + mark + (owner.endsWith('s') ? '' : 's') + suffix + pad, link])
)));

function assertMapsQuery(href, location) {
    const url = new URL(href);
    expect(url.origin + url.pathname).toBe('https://www.google.com/maps/search/');
    expect([...url.searchParams]).toEqual([['api', '1'], ['query', location.trim()]]);
    expect(url.hash).toBe('');
}

it.each([...negative.map(location => [location, false]), ...positive.map(location => [location, true]), ...possessiveLabels, ...householdBoundary])(
    'matches the React map decision for %s', (location, link, forecast) => {
        if (forecast !== undefined) {
            expect(supportsScheduleForecast(location)).toBe(forecast);
            expect(appMap.supportsScheduleForecast(location)).toBe(forecast);
        }
        const legacy = mapLink(location);
        const react = getScheduleMapHref(location);
        expect(looksLikeVenueLocation(location)).toBe(link);
        expect(appMap.isScheduleMapLocation(location)).toBe(link);
        if (link) {
            assertMapsQuery(legacy, location);
            assertMapsQuery(react, location);
            assertMapsQuery(appMap.mapLink(location), location);
        } else {
            expect(react).toBe('');
            expect(legacy).toBeNull();
            expect(appMap.mapLink(location)).toBeNull();
        }
    }
);

const deps = {
    escapeHtml, getGameReplayLifecycle, currentTeamId: 'team-1', gamesCache: {},
    formatDate: () => '', formatTime: () => '', formatTimeRange: () => '',
    hasReplayVideoEvidence: () => false, isCancelledGame: () => false,
    renderPracticePlanSummary: () => '', buildPracticePlanHref: () => '#plan',
    renderTournamentSummary: () => '', renderOfficiatingSummary: () => ''
};

describe.each([
    ['team.html', ['renderDbGame', 'renderCalendarEvent']],
    ['edit-schedule.html', ['renderPractice', 'renderCalendarEvent', 'renderDbGame']]
])('%s schedule map links', (file, renderers) => {
    const source = readFileSync(file, 'utf8');
    const isTeam = file === 'team.html';

    it.each(renderers)('%s renders the current location as escaped text or a protected link', (name) => {
        const definition = source.match(new RegExp(`^        function ${name}\\([\\s\\S]*?^        }`, 'm'))[0];
        expect(source).toContain("import { mapLink } from './js/schedule-map.js?v=12';");
        const bindings = { ...deps, mapLink };
        const render = new Function(...Object.keys(bindings), `
            ${isTeam ? teamScheduleHelpers(source) : ''}
            ${definition}
            return ${name};
        `)(...Object.values(bindings));
        const card = document.createElement('div');
        const event = { id: 'fixture', opponent: 'Fixture', date: new Date('2030-04-04T19:00:00Z') };
        const household = `Household's "${'A'.repeat(120)}" & <Annex>`;
        const personal = [
            'Coach Taylor’s house Go Around Back', 'Parents’ home Turn Left Here',
            'Grandparents’ place Through Back Gate', 'Miller’s House at Riverbend', 'Miller’s Place East',
            'Miller’s Place Walk of Fame', 'Miller’s House Take Five', 'Miller’s House Walk to the Door County Annex',
            'Miller’s House Turn Into the Driveway Sessions',
            'Coach Taylor’s house ' + travelNotes[0], 'Parents’ home ' + travelNotes[1], 'Taylor’s house ' + travelNotes[2],
            "Coach Taylor's house", "Coach Taylor's house.", "Coach Taylor's house (use side door)",
            'Taylor’s home, back door', 'Taylor’s place — knock first', "Coach Taylor's", "Parents' house", 'Grandparents’ place',
            "Coach Taylor's house / use side door", 'Taylor’s home • back door', 'Coach Taylor’s (use side door)',
            "Parents' — knock first", 'Grandparents’ / back door', 'Taylor’s house use side door', 'Taylor’s house at the end of the road', "Parents' place by the blue mailbox",
            'Coach Taylor’s house don’t ring the bell', 'Parents’ home walk around back',
            'Coach Taylor’s house just follow the gravel drive', 'Grandparents’ place where everyone is meeting',
            'Parents’ home once you get there knock', 'Coach Taylor’s house take the gravel driveway',
            'Parents’ home walk to the back door', 'Coach Taylor’s house take the gravel driveway all the way to the end',
            'Parents’ home walk to the back door first', 'Coach Taylor’s house turn into the driveway slowly',
            'Grandparents’ place head towards the side gate without knocking', 'Grandparents’ place drive up the driveway (slowly)'];
        const venues = [...positive.slice(0, 6), "Coach Taylor's Gym", '  Aster "A" & <Annex> #2  '];
        for (const isPractice of name === 'renderPractice' ? [true] : [true, false]) {
            event.isPractice = isPractice;
            for (const location of [venues[0], household, ...personal, ...venues.slice(1), ...negative.slice(0, 4), null, '', '  ']) {
                event.location = location;
                card.innerHTML = render(event, 0);
                const links = card.querySelectorAll('a[href^="https://www.google.com/maps/"]');
                expect(links).toHaveLength(venues.includes(location) ? 1 : 0);
                if (venues.includes(location)) {
                    assertMapsQuery(links[0].href, location);
                    expect(links[0].textContent).toBe(location);
                    expect(links[0].target).toBe('_blank');
                    expect([...links[0].relList]).toEqual(['noopener', 'noreferrer']);
                }
                if (location) expect(card.textContent).toContain(location);
                expect(card.querySelector('annex')).toBeNull();
                if (isTeam) {
                    expect(card.querySelector('span.truncate')?.textContent).toBe(venues.includes(location) ? undefined : (location || ''));
                } else {
                    expect(card.querySelector('.text-sm.text-gray-600').textContent.trim()).toBe((location || 'TBD').trim());
                }
            }
        }
    });
});

it('keeps the Classic day modal text-only for a Maps-eligible venue', () => {
    const source = readFileSync('team.html', 'utf8');
    const definition = source.match(/^        function renderModalEvent\([\s\S]*?^        }/m)[0];
    const render = new Function('escapeHtml', 'formatDate', 'formatTime', 'isCompletedScheduleGame',
        definition + '\nreturn renderModalEvent;')(escapeHtml, () => '', () => '', () => false);
    const card = document.createElement('div');
    const location = 'Oak & Étoile #12 East';
    card.innerHTML = render({ location });
    expect(card.textContent).toContain(location);
    expect(card.querySelector('a')).toBeNull();
});
