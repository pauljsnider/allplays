import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const html = readFileSync(new URL('../../drills.html', import.meta.url), 'utf8');
const creation = html.slice(html.indexOf('        function getCreationContext()'),
    html.indexOf('        async function markPracticeStatus('));
const setup = new Function(`
    const state = { teamId: 'team', accessLevel: 'full' };
    let defaults, creationContext, pageRevision = 0, finish, stored;
    let currentPracticePage = () => true;
    function createPracticeSession(_team, data) {
        stored = structuredClone(data);
        return new Promise(resolve => { finish = () => resolve('created'); });
    }
    function refreshAttendance() {}
    async function fillClassicPracticeCreationContext(_team, _id, branches, current) {
        if (!current()) return;
        for (const [key, value] of Object.entries(branches)) {
            stored.aiContext ??= {};
            if (!Object.hasOwn(stored.aiContext, key)) stored.aiContext[key] = value;
        }
    }
    ${creation}
    return { state, begin: () => createClassicSession({}), finish: () => finish(),
        read: () => stored, flush: flushCreationContext };
`);

it('converges across repeated, reordered and missing seed arrivals', async () => {
    const game = { focus: 'Passing' };
    const notes = { sessionId: 'previous', date: null, duration: 60, notes: [] };
    const events = ['game', 'notes', 'both', 'none'];
    // Place the roster-independent save and acknowledgement between separate bursts of deliveries.
    for (let order = 0; order < 4 ** 4; order++) {
        const scenario = Array.from({ length: 4 }, (_, i) => events[(order >> (2 * i)) & 3]);
        const practice = setup();
        function deliver(event) {
            if (event === 'game' || event === 'both') practice.state.gameIntelligence = game;
            if (event === 'notes' || event === 'both') practice.state.lastPracticeSeed = notes;
            practice.flush();
        }
        deliver(scenario[0]);
        const save = practice.begin();
        deliver(scenario[1]);
        practice.finish();
        deliver(scenario[2]);
        await save;
        deliver(scenario[3]);
        const expected = {};
        if (scenario.includes('game') || scenario.includes('both')) expected.gameIntelligence = game;
        if (scenario.includes('notes') || scenario.includes('both')) expected.lastPractice = notes;
        expect(practice.read().aiContext ?? {}, scenario.join(',')).toEqual(expected);
        expect(practice.read().attendance).toBeNull();
    }
});
