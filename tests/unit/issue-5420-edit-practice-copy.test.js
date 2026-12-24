import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const source = readFileSync(
    new URL('../../apps/app/src/pages/schedule/ScheduleGameHubSection.tsx', import.meta.url),
    'utf8'
);

function editPracticeSection() {
    const start = source.indexOf('aria-label="Edit practice schedule"');
    const end = source.indexOf('<form', start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    return source.slice(start, end);
}

describe('#5420 Edit practice helper copy', () => {
    it('does not use developer jargon in the coach-facing helper text', () => {
        const section = editPracticeSection();
        expect(section).not.toMatch(/backend/i);
        expect(section).not.toMatch(/semantics/i);
        expect(section).not.toMatch(/same .* as the website/i);
    });

    it('explains what saving does in plain language for single and recurring practices', () => {
        const section = editPracticeSection();
        expect(section).toContain('Change the time, location, or notes.');
        expect(section).toContain('Change just this practice or the whole weekly series.');
        expect(section).toContain('Saved changes show up on the team schedule for coaches and families.');
    });
});
