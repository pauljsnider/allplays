import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

function readEditSchedule() {
    return readFileSync(new URL('../../edit-schedule.html', import.meta.url), 'utf8');
}

function extractFunction(source, signature) {
    const startIndex = source.indexOf(signature);
    expect(startIndex).toBeGreaterThanOrEqual(0);

    const bodyStart = source.indexOf('{', startIndex);
    expect(bodyStart).toBeGreaterThan(startIndex);

    let depth = 0;
    for (let index = bodyStart; index < source.length; index += 1) {
        const char = source[index];
        if (char === '{') depth += 1;
        if (char === '}') {
            depth -= 1;
            if (depth === 0) {
                return source.slice(startIndex, index + 1);
            }
        }
    }

    throw new Error(`Could not extract function for signature: ${signature}`);
}

function runInTimezone(script, tz = 'America/Chicago') {
    return execFileSync(process.execPath, ['--input-type=module', '--eval', script], {
        encoding: 'utf8',
        env: {
            ...process.env,
            TZ: tz
        }
    }).trim();
}

describe('edit schedule practice datetime-local prefill', () => {
    it('formats stored practice timestamps into local datetime-local values', () => {
        const source = readEditSchedule();
        const formatIsoForInput = extractFunction(source, 'function formatIsoForInput(value) {');

        const output = runInTimezone(`
${formatIsoForInput}
console.log(formatIsoForInput('2026-01-16T00:00:00.000Z'));
        `);

        expect(output).toBe('2026-01-15T18:00');
    });

    it('prefills practice edit inputs without shifting by the timezone offset', () => {
        const source = readEditSchedule();
        const formatIsoForInput = extractFunction(source, 'function formatIsoForInput(value) {');
        const syncPracticeFrequencyDisplay = extractFunction(source, 'function syncPracticeFrequencyDisplay() {');
        const startEditPractice = extractFunction(source, 'function startEditPractice(practice) {');

        const output = runInTimezone(`
let editingPracticeId = null;
let editingSeriesId = null;
const elements = {};
const recurrenceEndInputs = [
    { checked: false, value: 'never' },
    { checked: false, value: 'until' },
    { checked: false, value: 'count' }
];
const document = {
    getElementById(id) {
        if (!elements[id]) {
            elements[id] = {
                value: '',
                textContent: '',
                classList: {
                    add() {},
                    remove() {},
                    toggle() {}
                }
            };
        }
        return elements[id];
    },
    querySelectorAll(selector) {
        if (selector === 'input[name="recurrenceEnd"]') {
            return recurrenceEndInputs;
        }
        return [];
    }
};
function switchTab() {}
${formatIsoForInput}
${syncPracticeFrequencyDisplay}
${startEditPractice}
startEditPractice({
    id: 'practice-1',
    title: 'Practice',
    date: '2026-01-16T00:00:00.000Z',
    end: '2026-01-16T01:30:00.000Z',
    location: 'Main Gym',
    notes: 'Keep time stable'
});
console.log(JSON.stringify({
    practiceStart: elements.practiceStart.value,
    practiceEnd: elements.practiceEnd.value,
    submitLabel: elements['submit-practice-btn'].textContent
}));
        `);

        expect(JSON.parse(output)).toEqual({
            practiceStart: '2026-01-15T18:00',
            practiceEnd: '2026-01-15T19:30',
            submitLabel: 'Update Practice'
        });
    });

    it('uses the shared local-input helper for editable schedule datetime-local fields', () => {
        const source = readEditSchedule();

        expect(source).toContain('function formatIsoForInput(value) {');
        expect(source).toContain("document.getElementById('practiceStart').value = formatIsoForInput(practice.date);");
        expect(source).toContain("document.getElementById('practiceEnd').value = formatIsoForInput(practice.end);");
        expect(source).toContain("document.getElementById('gameDate').value = formatIsoForInput(date);");
        expect(source).toContain("document.getElementById('arrivalTime').value = formatIsoForInput(at);");
        expect(source).not.toContain('value="${date.toISOString().slice(0, 16)}"');
    });
});

describe('recurring practice local calendar defaults', () => {
    it.each(['America/Chicago', 'America/Los_Angeles'])('formats occurrence keys as local dates in %s', (tz) => {
        const source = readEditSchedule();
        const formatOccurrenceDate = extractFunction(source, 'function formatOccurrenceDate(isoDate) {');
        const output = runInTimezone(`
${formatOccurrenceDate}
console.log(JSON.stringify(['2026-12-24', '2026-12-31', '2027-01-07'].map(formatOccurrenceDate)));
        `, tz);
        expect(JSON.parse(output)).toEqual(['12/24/2026', '12/31/2026', '1/7/2027']);
    });
});
