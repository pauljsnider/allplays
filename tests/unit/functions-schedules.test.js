import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// A release updates every scheduled job, and "every 24 hours" then starts to wait again.
// With several releases a day the wait never ends: six jobs stopped on December 24, 2026 (#6068).
const functionsDir = new URL('../../functions/', import.meta.url);
const sources = readdirSync(functionsDir)
    .filter((name) => /\.(js|cjs|mjs)$/.test(name))
    .map((name) => readFileSync(new URL(name, functionsDir), 'utf8'));

const SCHEDULED = /exports\.(\w+)\s*=\s*(?:(?!exports\.)[^;])*?\.schedule\(\s*(['"`])(.*?)\2\s*\)(\s*\.timeZone\(\s*'America\/Chicago'\s*\))?/gs;
const scheduledJobs = (text) => [...text.matchAll(SCHEDULED)].map(([, name, , when, zone]) => ({ name, when, zoned: Boolean(zone) }));
const restartsItsWait = ({ when }) => /^\s*every\s+\d+\s+(?:hour|day)s?\b/i.test(when);

describe('scheduled Cloud Functions', () => {
    const jobs = sources.flatMap(scheduledJobs);

    it('are all read by this test', () => {
        const calls = sources.join('\n').match(/\.schedule\(/g);
        expect(jobs).toHaveLength(calls.length);
        expect(sources.join('\n')).not.toMatch(/\bonSchedule\(/); // the newer API, which this test can't read yet
    });

    it('runs the three clean-up jobs at a fixed time at night, in different minutes', () => {
        const at = (name) => jobs.find((job) => job.name === name);
        expect(at('sweepStaleNotificationDeviceTokens')).toMatchObject({ when: '7 3 * * *', zoned: true });
        expect(at('sweepIneligiblePublicUserProfiles')).toMatchObject({ when: '27 3 * * *', zoned: true });
        expect(at('reconcileLegacyTeamOwnership')).toMatchObject({ when: '47 3 * * *', zoned: true });
    });

    it('use a fixed time of day, because each release restarts a wait of hours', () => {
        // Only these three are left. They write to families, and #6592 moves them once nobody can get an old or a second reminder.
        expect(jobs.filter(restartsItsWait).map(({ name }) => name).sort()).toEqual([
            'queueDueRegistrationFailedPaymentReminders',
            'sendFeeUnpaidDueReminders',
            'sendPracticePacketDueTomorrowReminders'
        ]);
    });

    it('finds a new job that waits for hours, however it is written', () => {
        const added = [
            "exports.a = functions.pubsub.schedule('every 24 hours').onRun(run);",
            'exports.b = functions\n  .runWith({ memory: "1GB" })\n  .pubsub\n  .schedule(\n "every  1  hour" )\n .onRun(run);',
            'exports.c = functions.pubsub.schedule(`every 2 days`).onRun(run);',
            "exports.d = functions.pubsub.schedule('every 15 minutes').onRun(run);"
        ].join('\n');
        expect(scheduledJobs(added).filter(restartsItsWait).map(({ name }) => name)).toEqual(['a', 'b', 'c']);
    });
});
