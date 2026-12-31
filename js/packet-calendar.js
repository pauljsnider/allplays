import {
    getCalendarEventStatus, MAX_ICS_PARSE_BYTES, MAX_ICS_RAW_EVENTS, MAX_ICS_OUTPUT_EVENTS,
    MAX_ICS_RECURRENCE_OCCURRENCES, MAX_ICS_TOTAL_RECURRENCE_OCCURRENCES
} from './utils.js?v=443420';

const DAY = 86400000;
const CHICAGO = 'America/Chicago';

function requireValid(condition) {
    if (!condition) throw new Error();
}

// Wall times use UTC fields as a civil coordinate only. setUTCFullYear preserves years 1–99.
function civil(year, month, day, hour, minute, second) {
    const date = new Date(0);
    date.setUTCFullYear(year, month - 1, day);
    date.setUTCHours(hour, minute, second, 0);
    return date.getTime();
}

function calendarClock(check) {
    let formatter;
    function chicagoWall(time) {
        check();
        formatter ??= new Intl.DateTimeFormat('en-US', {
            timeZone: CHICAGO, calendar: 'gregory', era: 'short', year: 'numeric', month: 'numeric',
            day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric', hourCycle: 'h23'
        });
        requireValid(formatter.resolvedOptions().timeZone === CHICAGO);
        const parts = Object.fromEntries(formatter.formatToParts(time).map(p => [p.type, p.value]));
        requireValid(parts.era === 'AD' || parts.era === 'BC');
        return civil(parts.era === 'BC' ? 1 - parts.year : +parts.year, +parts.month, +parts.day,
            +parts.hour, +parts.minute, +parts.second);
    }

    function validYear(wall) {
        const year = new Date(wall).getUTCFullYear();
        return year >= 1 && year <= 9999;
    }

    function resolve(wall, zone) {
        check();
        requireValid(validYear(wall));
        if (zone === 'UTC') return wall;
        // Try offsets on both sides of any transition and require a unique round trip.
        const matches = new Set();
        for (const probe of [wall - DAY, wall, wall + DAY]) {
            const candidate = wall - (chicagoWall(probe) - probe);
            if (chicagoWall(candidate) === wall) matches.add(candidate);
        }
        requireValid(matches.size === 1);
        return matches.values().next().value;
    }

    function read(value, zone = 'UTC') {
        check();
        const match = /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)(Z?)$/i.exec(value);
        requireValid(match && Boolean(match[7]) === (zone === 'UTC'));
        const wall = civil(...match.slice(1, 7).map(Number));
        requireValid(new Date(wall).toISOString().slice(0, 19).replace(/[-:]/g, '') === value.slice(0, 15).toUpperCase());
        return { wall, zone, time: resolve(wall, zone) };
    }
    function validEnd(time, zone) {
        return validYear(zone === 'UTC' ? time : chicagoWall(time));
    }
    return { read, resolve, validEnd };
}

function readRule(value, start, clock, check) {
    const fields = Object.create(null);
    for (const part of value.split(';')) {
        check();
        const match = /^(FREQ|INTERVAL|COUNT|UNTIL|BYDAY)=([a-z0-9]+)$/i.exec(part);
        requireValid(match && !(match[1].toUpperCase() in fields));
        fields[match[1].toUpperCase()] = match[2].toUpperCase();
    }
    const { FREQ, INTERVAL = '1', COUNT, UNTIL, BYDAY } = fields;
    requireValid(FREQ === 'DAILY' || FREQ === 'WEEKLY');
    if (BYDAY) {
        const weekday = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'][new Date(start.wall).getUTCDay()];
        requireValid(FREQ === 'WEEKLY' && BYDAY === weekday);
    }
    const step = Number(INTERVAL) * DAY * (FREQ === 'DAILY' ? 1 : 7);
    requireValid(/^\d+$/.test(INTERVAL) && step > 0 && Number.isSafeInteger(step));
    requireValid(Boolean(COUNT) !== Boolean(UNTIL));
    if (COUNT) {
        requireValid(/^\d+$/.test(COUNT) && +COUNT > 0 && +COUNT <= MAX_ICS_RECURRENCE_OCCURRENCES);
        return { step, count: +COUNT };
    }
    const until = clock.read(UNTIL).time;
    requireValid(until >= start.time);
    return { step, until };
}

function* unfold(text, check) {
    requireValid(typeof text === 'string' && text.length <= MAX_ICS_PARSE_BYTES);
    requireValid(!/[\uD800-\uDFFF]/u.test(text) && !/\r(?!\n)/.test(text));
    check();
    requireValid(new TextEncoder().encode(text).length <= MAX_ICS_PARSE_BYTES);
    check();
    let line;
    for (const part of text.replace(/\r?\n$/, '').split(/\r?\n/)) {
        check();
        requireValid(part.length);
        if (/^[ \t]/.test(part)) {
            requireValid(line !== undefined);
            line += part.slice(1);
        } else {
            if (line !== undefined) yield line;
            line = part;
        }
    }
    yield line;
}

function readField(item, line, clock, check) {
    const colon = line.indexOf(':');
    const header = line.slice(0, colon);
    requireValid(colon > 0 && /^[a-z;=\/-]+$/i.test(header));
    const [name, ...params] = header.toUpperCase().split(';');
    const value = line.slice(colon + 1);
    requireValid(!(name in item));
    if (['DTSTART', 'DTEND', 'DTSTAMP', 'RECURRENCE-ID', 'EXDATE'].includes(name)) {
        requireValid(params.length <= 2 && new Set(params).size === params.length);
        for (const param of params) {
            check();
            requireValid(param === 'VALUE=DATE-TIME' || param === 'TZID=AMERICA/CHICAGO');
        }
        const zone = params.includes('TZID=AMERICA/CHICAGO') ? CHICAGO : 'UTC';
        requireValid(name !== 'DTSTAMP' || zone === 'UTC');
        if (name === 'EXDATE') {
            for (const member of value.split(',')) {
                check();
                requireValid(item.exclusions.length < MAX_ICS_RECURRENCE_OCCURRENCES);
                item.exclusions.push(clock.read(member, zone));
            }
        } else item[name] = clock.read(value, zone);
        return;
    }
    requireValid(!params.length);
    if (name === 'UID') requireValid(value && value === value.trim());
    else if (name === 'SUMMARY') requireValid(value.trim());
    else if (name === 'STATUS') requireValid(/^(CONFIRMED|TENTATIVE|CANCELLED)$/i.test(value));
    else if (name === 'RRULE') requireValid(value);
    else requireValid(name === 'DESCRIPTION' || name === 'LOCATION');
    item[name] = value;
}

function indexEvent(item, masters, exceptions, clock, check) {
    const { UID, DTSTART, DTEND, STATUS, SUMMARY, RRULE, exclusions } = item;
    requireValid(UID);
    item.cancelled = getCalendarEventStatus({ status: STATUS, summary: SUMMARY }) === 'cancelled';
    const anchor = item['RECURRENCE-ID'];
    if (anchor) {
        requireValid(!RRULE && !exclusions.length);
    } else {
        requireValid(!masters.has(UID) && SUMMARY && DTSTART && (!DTEND || DTEND.time > DTSTART.time));
        if (RRULE) item.rule = readRule(RRULE, DTSTART, clock, check);
        masters.set(UID, item);
    }
    if (anchor || exclusions.length) {
        if (!exceptions.has(UID)) exceptions.set(UID, new Map());
        const slots = exceptions.get(UID);
        for (const date of anchor ? [anchor] : exclusions) {
            check();
            requireValid(!slots.has(date.time));
            slots.set(date.time, { zone: date.zone, replacement: anchor ? item : null });
        }
    }
}

function readCalendar(text, clock, check) {
    const masters = new Map();
    const exceptions = new Map();
    const metadata = new Set();
    let state = 'begin', item, count = 0;
    for (const line of unfold(text, check)) {
        check();
        requireValid(!/[\x00-\x1f\x7f-\x9f]/.test(line));
        if (state === 'begin') {
            requireValid(/^BEGIN:VCALENDAR$/i.test(line));
            state = 'calendar';
        } else if (item) {
            if (!/^END:VEVENT$/i.test(line)) {
                readField(item, line, clock, check);
                continue;
            }
            indexEvent(item, masters, exceptions, clock, check);
            item = null;
        } else {
            requireValid(state === 'calendar');
            if (/^BEGIN:VEVENT$/i.test(line)) {
                requireValid(++count <= MAX_ICS_RAW_EVENTS);
                item = { exclusions: [] };
            } else if (/^END:VCALENDAR$/i.test(line)) {
                state = 'done';
            } else {
                const name = line.split(':', 1)[0].toUpperCase();
                requireValid(!count && !metadata.has(name) && (/^VERSION:2\.0$/i.test(line)
                    || (/^PRODID:/i.test(line) && line.slice(7).trim())));
                metadata.add(name);
            }
        }
    }
    requireValid(state === 'done');
    return { masters, exceptions };
}

function expand({ masters, exceptions }, clock, check) {
    const rows = [];
    // Generated keys are unique by master UID and increasing anchor. Reserve any
    // matching single suffixes without hashing a potentially long UID for every slot.
    for (const [uid, item] of masters) {
        check();
        const split = uid.lastIndexOf('__');
        if (item.rule || split < 1) continue;
        const series = masters.get(uid.slice(0, split));
        if (series?.rule) (series.reserved ??= new Set()).add(uid.slice(split + 2));
    }
    let total = 0;
    for (const [uid, master] of masters) {
        check();
        const { DTSTART: start, DTEND: end, rule } = master;
        const duration = end ? end.time - start.time : null;
        const slots = exceptions.get(uid);
        requireValid(rule || !slots);
        let wall = start.wall;
        let previous = -Infinity;
        for (let number = 1; ; number++) {
            check();
            const time = number === 1 ? start.time : clock.resolve(wall, start.zone);
            requireValid(time > previous);
            previous = time;
            if (rule?.until !== undefined && time > rule.until) break;
            if (rule) {
                requireValid(number <= MAX_ICS_RECURRENCE_OCCURRENCES);
                requireValid(++total <= MAX_ICS_TOTAL_RECURRENCE_OCCURRENCES);
            }
            // Match buildICSOccurrenceId on validated anchors, including excluded slots.
            const recurrenceId = rule ? new Date(time) : null;
            const suffix = recurrenceId?.toISOString();
            requireValid(!master.reserved?.has(suffix));
            const id = rule ? uid + '__' + suffix : uid;
            const exception = slots?.get(time);
            if (exception) {
                check();
                requireValid(exception.zone === start.zone);
                slots.delete(time);
            }
            const replacement = exception?.replacement;
            if (!exception || replacement) {
                check();
                requireValid(rows.length < MAX_ICS_OUTPUT_EVENTS);
                const from = replacement?.DTSTART?.time ?? time;
                const to = replacement?.DTEND?.time ?? (duration === null ? null : from + duration);
                const startZone = replacement?.DTSTART?.zone ?? start.zone;
                requireValid(to === null || (to > from && clock.validEnd(to, replacement?.DTEND?.zone ?? end.zone)));
                rows.push({
                    id, uid, summary: replacement?.SUMMARY ?? master.SUMMARY, dtstart: new Date(from),
                    dtend: to === null ? null : new Date(to), recurrenceId,
                    startZone, anchorZone: rule ? start.zone : null,
                    isCancelled: master.cancelled || Boolean(replacement?.cancelled)
                });
            }
            if (!rule || number === rule.count || time === rule.until) break;
            wall += rule.step;
            requireValid(Number.isSafeInteger(wall));
        }
        requireValid(!slots?.size);
        exceptions.delete(uid);
    }
    requireValid(!exceptions.size);
    return rows;
}

/** Internal synchronous validator. No display normalization or partial results. */
export function parsePacketCalendar(text, check) {
    try {
        const checkpoint = () => requireValid(typeof check()?.then !== 'function');
        checkpoint();
        const clock = calendarClock(checkpoint);
        const rows = expand(readCalendar(text, clock, checkpoint), clock, checkpoint);
        checkpoint();
        return rows;
    } catch {
        throw new Error('Invalid packet calendar');
    }
}
