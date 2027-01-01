import { readdirSync, readFileSync } from 'node:fs';
import { parseSync } from 'vite';
import { describe, expect, it } from 'vitest';

// functions/test/scheduled-jobs.test.cjs reads the schedules of the loaded functions. It can't see
// what another setting would choose at deploy time, such as process.env.INTERVAL || '7 3 * * *' (#6068).
// So every schedule is written out as plain text, where it is used. There is one way to write it:
// functions.pubsub.schedule('…'), or onSchedule('…') and onSchedule({ schedule: '…' }). The scheduler
// under another name, kept in a variable or handed on is refused, whatever it would be used for.
const isText = (node) => (node?.type === 'Literal' && typeof node.value === 'string')
    || (node?.type === 'TemplateLiteral' && node.expressions.length === 0);
const nameOf = (node) => (node?.type === 'Identifier' ? node.name : node?.value);
const keyOf = (node) => (!node.computed || isText(node.key) ? nameOf(node.key) : undefined);
const memberOf = (node) => (node?.type === 'MemberExpression' && (!node.computed || isText(node.property)) ? nameOf(node.property) : undefined);

function isPlainSchedule(argument) {
    if (argument?.type !== 'ObjectExpression') return isText(argument);
    // A spread or a computed key could replace the schedule, and a second one does.
    const schedules = argument.properties.filter((property) => property.type !== 'Property' || keyOf(property) === undefined || keyOf(property) === 'schedule');
    return schedules.length === 1 && schedules[0].type === 'Property' && isText(schedules[0].value);
}

const textOf = (node) => (node.type === 'ObjectExpression'
    ? textOf(node.properties.find((property) => keyOf(property) === 'schedule').value)
    : node.value ?? node.quasis[0].value.cooked);

function readSchedules(source, name = 'sample.js') {
    const { program, errors } = parseSync(name, source, { sourceType: 'commonjs' });
    if (errors.length) throw new Error(`${name}: ${errors[0].message}`);
    const hidden = [];
    const written = [];
    const allowed = new Set();
    const report = (node) => hidden.push(`${name}:${source.slice(0, node.start).split('\n').length}`);
    const visit = (node) => {
        if (Array.isArray(node)) return node.forEach(visit);
        if (!node || typeof node.type !== 'string') return undefined;
        if (node.type === 'CallExpression') {
            const made = memberOf(node.callee) ?? nameOf(node.callee);
            if (['schedule', 'onSchedule'].includes(made)) {
                allowed.add(node.callee).add(node.callee.property);
                if (isPlainSchedule(node.arguments[0])) written.push(textOf(node.arguments[0]));
                else report(node);
            }
            // .pubsub.schedule(…) and .pubsub.topic(…), called on the spot
            if (['schedule', 'topic'].includes(memberOf(node.callee))) allowed.add(node.callee.object).add(node.callee.object.property);
        }
        // const { onSchedule } = require(…), under its own name
        if (node.type === 'Property' && !node.computed && keyOf(node) === 'onSchedule' && nameOf(node.value) === 'onSchedule') allowed.add(node.key).add(node.value);
        const member = memberOf(node);
        if (member) allowed.add(node.property); // the whole expression is looked at, not its last word again
        const used = member ?? (node.type === 'Property' ? keyOf(node) : node.type === 'Identifier' ? node.name : undefined);
        const own = node.type === 'Property' && allowed.has(node.key);
        const module = node.type === 'Literal' && /^firebase-functions\/.*pubsub/.test(node.value);
        const unknown = node.type === 'MemberExpression' && node.computed && !member && nameOf(node.object) === 'functions';
        if (module || unknown || (['pubsub', 'onSchedule'].includes(used) && !allowed.has(node) && !own)) {
            report(node);
            return undefined;
        }
        return Object.values(node).forEach((value) => value && typeof value === 'object' && visit(value));
    };
    visit(program);
    return { hidden, written };
}
const hiddenSchedules = (source) => readSchedules(source).hidden;

describe('schedules of the Cloud Functions', () => {
    it('are all written out where they are used', () => {
        const folder = new URL('../../functions/', import.meta.url);
        const files = readdirSync(folder, { recursive: true })
            .filter((file) => /\.[cm]?js$/.test(file) && !/(^|[\\/])(node_modules|test)[\\/]/.test(file));
        expect(files).toContain('index.js');
        const sources = files.map((file) => [file, readFileSync(new URL(file.replaceAll('\\', '/'), folder), 'utf8')])
            .filter(([, source]) => /schedule|pubsub/i.test(source));
        const found = sources.map(([file, source]) => readSchedules(source, file));
        expect(found.flatMap(({ hidden }) => hidden)).toEqual([]);
        // Also where only another setting would switch the job on. #6592 moves these last three.
        expect(found.flatMap(({ written }) => written).filter((text) => /^\s*every\s+(?:\d+\s+)?(?:hour|day)s?\b/i.test(text)).sort())
            .toEqual(['every 24 hours', 'every 24 hours', 'every 6 hours']);
    });

    it.each([
        ["functions.pubsub.schedule(process.env.DEMO_JOB_INTERVAL || '7 3 * * *').onRun(run);"],
        ["functions.pubsub.schedule(INTERVAL).onRun(run);"],
        ['functions.pubsub.schedule(`every ${hours} hours`).onRun(run);'],
        ["functions.pubsub['schedule'](INTERVAL).onRun(run);"],
        ["functions.runWith({}).pubsub\n  .schedule /* why */ (night ? '7 3 * * *' : 'every 2 hours').onRun(run);"],
        ['functions.pubsub.schedule().onRun(run);'],
        ['onSchedule(INTERVAL, run);'],
        ["scheduler.onSchedule(process.env.INTERVAL ?? '7 3 * * *', run);"],
        ["onSchedule({ schedule: process.env.INTERVAL || '7 3 * * *' }, run);"],
        ["onSchedule({ 'schedule': INTERVAL }, run);"],
        ['onSchedule({ schedule }, run);'],
        ["onSchedule({ schedule: '7 3 * * *', ...options }, run);"],
        ["onSchedule({ schedule: '7 3 * * *', [key]: INTERVAL }, run);"],
        ["onSchedule({ schedule: '7 3 * * *', schedule: INTERVAL }, run);"],
        ['onSchedule(options, run);'],
        ['exports.jobs = { nightly: { probe: functions.pubsub.schedule(INTERVAL).onRun(run) } };'],
        ['if (process.env.EXTRA) exports.probe = functions.pubsub.schedule(INTERVAL).onRun(run);'],
        ["const { onSchedule: every } = require('firebase-functions/v2/scheduler');"],
        ['const every = functions.pubsub.schedule;'],
        ["const { schedule: every } = functions.pubsub; exports.probe = every(process.env.INTERVAL || '7 3 * * *').onRun(run);"],
        ["const jobs = functions.pubsub; const every = jobs.schedule; exports.probe = every(process.env.INTERVAL || '7 3 * * *').onRun(run);"],
        ['const { pubsub } = functions;'],
        ['const { pubsub: jobs } = functions;'],
        ['const { pubsub: { schedule: every } } = functions;'],
        ["const jobs = functions['pubsub'];"],
        ['const jobs = functions[name];'],
        ['startJobs(functions.runWith({}).pubsub);'],
        ['const every = functions.pubsub.schedule.bind(null);'],
        ["const jobs = require('firebase-functions/v1/pubsub');"],
        ['const every = onSchedule;'],
        ['startJobs({ make: onSchedule });'],
        ['const every = scheduler.onSchedule;']
    ])('refuses %s', (source) => {
        expect(hiddenSchedules(source)).toHaveLength(1);
    });

    it('reads the text in each way of writing it', () => {
        const source = "pubsub.schedule('every 2 hours'); onSchedule(`every 1 day`, run); if (process.env.EXTRA) onSchedule({ memory, schedule: 'every 24 hours' }, run);";
        expect(readSchedules(source)).toEqual({ hidden: [], written: ['every 2 hours', 'every 1 day', 'every 24 hours'] });
    });

    it.each([
        ["functions.pubsub.schedule('7 3 * * *').timeZone('America/Chicago').onRun(run);"],
        ['functions.pubsub\n  .schedule (\n    "every 15 minutes" // often\n  ).onRun(run);'],
        ['functions.pubsub.schedule(`7 3 * * *`).onRun(run);'],
        ["const { onSchedule } = require('firebase-functions/v2/scheduler'); onSchedule('every 5 minutes', run);"],
        ["scheduler.onSchedule({ memory, 'schedule': '7 3 * * *', timeZone: zone }, run);"],
        ['// functions.pubsub.schedule(INTERVAL).onRun(run);'],
        ["const text = 'functions.pubsub.schedule(INTERVAL)';"],
        ['const games = team.schedule.filter(isOpen);'],
        ["exports.onMail = functions.runWith({}).pubsub.topic('mail').onPublish(run);"]
    ])('accepts %s', (source) => {
        expect(hiddenSchedules(source)).toEqual([]);
    });
});
