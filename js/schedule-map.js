// Forecast keeps the original venue/address gate; Maps can search unfamiliar names.
export function supportsScheduleForecast(location) {
    const normalized = String(location || '').trim();
    if (!normalized || /^tbd\b/i.test(normalized)) return false;
    if (/^\d+[a-z]?\s+\p{L}/iu.test(normalized)) return true;
    return /\b(gym|gymnasium|fields?|fieldhouse|courts?|park|center|centre|school|stadium|arena|complex|dome|rink|pool|track|diamond|pavilion|hall|club|sportsplex|turf)\b(?!['’])/i.test(normalized);
}

// A possessive followed by house/home/place already identifies a household.
// Require evidence of a name after it instead of trying to parse every possible
// arrival instruction. This fallback never runs for an existing destination.
function hasNamedContinuation(text) {
    if (/^(?:north|south|east|west)$/i.test(text)) return true;

    // Require a compact title, not sentence text or an all-caps note.
    // Count name parts, not joining words ("Walk to the Door County Annex").
    const words = text.split(/\s+/);
    const name = /^(?:\p{Lu}[\p{L}\p{M}'’-]*|#?\d+[a-zA-Z]?)$/u;
    const connector = /^(?:at|by|on|onto|of|the|to|a|an|and|in|for|&)$/;
    const parts = words.filter(word => !connector.test(word));
    if (/^(?:at|by|on)\s+[\p{L}\p{M}'’-]+$/iu.test(text)) return true;
    if (parts.length > 5 || !name.test(words.at(-1)) || !parts.every(word => name.test(word))) return false;
    if (!parts.some(word => /^(?:\p{Lu}.*\p{Ll}|#\d)/u.test(word))) return false;
    if (parts.some(word => /^(?:The|A|An|Our|Your|Their|My|We|You|They)$/.test(word))) return false;

    // After an article a path object can start a compound name (Door County),
    // but a modified object (the back door) is still an instruction.
    const article = words.findIndex(word => /^(?:the|a|an)$/.test(word));
    if (article < 0) return true;
    const tail = words.slice(article + 1);
    if (article > 2 || tail.length > 3 || !tail.every(word => name.test(word))) return false;
    const pathObject = /^(?:driveway|drive|lane|road|path|walkway|sidewalk|stairs?|steps?|passage|ramp|curb|gate|entrance|door|mailbox|fence|corner|right|left)$/i;
    const object = tail.findIndex(word => pathObject.test(word));
    if (object < 0) return true;
    return object === 0 && tail.length > 1 && !/^(?:first|last|next|again|please|with|without|.*ly)$/i.test(tail[1]);
}

const qualifiedArrivalInstruction = /^(?:(?:please|just|then)\s+)*(?:(?:don['’]t|do\s+not)\s+\p{L}|(?:walk|drive|follow|continue|head)\s+(?:(?:the|our|your|their|this|that)\s+\p{L}|(?:around|out)\s+back\b|(?:straight|upstairs|downstairs|inside|outside)(?=$|\s|[\p{P}\p{S}])))/iu;
const householdClause = /^(?:where|when|once|before|after|until)\s+(?:we|you|they|i|he|she|everyone|everybody|someone|somebody|(?:the|our|your|their|my)\s+[\p{L}\p{M}]+)\s+(?:(?:is|are|am|was|were|will|can)\s+\p{L}|(?:get|arrive|live|meet|wait|leave|return)s?(?=$|\s|[\p{P}\p{S}]))/iu;

// Read the suffix at each possessive boundary, not apostrophes inside names.
function isPossessiveHouseholdLabel(location) {
    const noteSeparator = /^(?![-‐‑'’][\p{L}\p{M}\p{N}])[\p{P}\p{S}]/u;
    const arrivalInstruction = /^(?:please|use|knock|ring|buzz|wait|call|text|meet|leave|bring|(?:front|back|side|rear)\s+(?:door|entrance|gate))(?=$|\s|[\p{P}\p{S}])/iu;
    const motion = /^(?:enter|come|go|turn|pull)(?=$|\s|[\p{P}\p{S}])/iu;
    for (const { index, 0: possessive } of location.matchAll(/(?:\S['’]s|s['’])(?=$|\s|[\p{P}\p{S}])/giu)) {
        const suffix = location.slice(index + possessive.length).trimStart();
        if (!suffix) return true;
        // Bare possessive notes start at a separator; preserve numbered fields and named partners.
        if (arrivalInstruction.test(suffix) || motion.test(suffix) || qualifiedArrivalInstruction.test(suffix)) return true;
        if (noteSeparator.test(suffix) && !/^(?:#\s*\d|&\s*\p{L})/u.test(suffix)) return true;

        const descriptor = /^(?:house|home|place)(?=$|\s|[\p{P}\p{S}])/iu.exec(suffix);
        if (!descriptor) continue;
        const afterDescriptor = suffix.slice(descriptor[0].length);
        const rest = afterDescriptor.trimStart();
        if (!rest || noteSeparator.test(rest)) return true;
        if (rest === afterDescriptor) continue;
        if (arrivalInstruction.test(rest) || qualifiedArrivalInstruction.test(rest) ||
            householdClause.test(rest) || !hasNamedContinuation(rest)) return true;
    }
    return false;
}

// Free text remains valid for scheduling, even when it is not a destination.
function isMapDestination(normalized) {
    if (!normalized || /^tbd\b/i.test(normalized)) return false;
    if (supportsScheduleForecast(normalized)) return true;

    if (!/\p{L}/u.test(normalized) || /^(home|away|tba|location\s+tbd)$/i.test(normalized)) return false;
    if (/^(dad|mom|grandma|grandpa|mum|papa|nana)(?:['’]s\b|$)/iu.test(normalized)) return false;
    if (/^household['’]s\b/iu.test(normalized)) return false;
    if (isPossessiveHouseholdLabel(normalized)) return false;
    if (/^coach\s+[\p{L}\p{M}]+$/iu.test(normalized)) return false;
    if (/^[\p{L}\p{M}]+,\s+[\p{L}\p{M}]+$/u.test(normalized)) return false;
    return true;
}

export function isScheduleMapLocation(location) {
    return typeof location === 'string' && isMapDestination(location.trim());
}

export function mapLink(location) {
    if (!isScheduleMapLocation(location)) return null;

    const url = new URL('https://www.google.com/maps/search/');
    url.searchParams.set('api', '1');
    url.searchParams.set('query', location.trim());
    return url.toString();
}
