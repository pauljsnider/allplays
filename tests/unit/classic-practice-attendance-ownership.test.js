import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';

const html = readFileSync(new URL('../../drills.html', import.meta.url), 'utf8');
const functions = html.slice(html.indexOf('        function ownsAttendance('),
    html.indexOf('        async function refreshAttendance('));
const setup = new Function('state', 'attendanceId', 'saving', 'confirmed', 'refreshAttendance', `
    ${functions}
    return { ownsAttendance, hydrateAttendance };
`);

it.each([
    ['first read', 'same', undefined, false, undefined, false],
    ['read or mark in flight', 'same', 'same', true, undefined, true],
    ['settled mark or retained failure baseline', 'same', 'same', false, { attendance: { players: [] } }, true],
    ['uninitialized roster after read', 'same', 'same', false, { attendance: null }, false],
    ['retry located the current document', null, 'same', false, { attendance: { players: [] } }, true],
    ['different document', 'other', 'same', true, { attendance: { players: [] } }, false]
])('automatic hydration respects attendance ownership: %s', (_case, sessionId, attendanceId, saving, confirmed, owned) => {
    const read = vi.fn();
    const { ownsAttendance, hydrateAttendance } = setup({ sessionId }, attendanceId, saving, confirmed, read);
    expect(ownsAttendance(sessionId || attendanceId)).toBe(owned);
    hydrateAttendance();
    expect(read).toHaveBeenCalledTimes(owned ? 0 : 1);
});
