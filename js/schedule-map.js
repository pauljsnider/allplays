// Forecast keeps the original venue/address gate; Maps can search unfamiliar names.
export function supportsScheduleForecast(location) {
    const normalized = String(location || '').trim();
    if (!normalized || /^tbd\b/i.test(normalized)) return false;
    if (/^\d+[a-z]?\s+\p{L}/iu.test(normalized)) return true;
    return /\b(gym|gymnasium|fields?|fieldhouse|courts?|park|center|centre|school|stadium|arena|complex|dome|rink|pool|track|diamond|pavilion|hall|club|sportsplex|turf)\b(?!['’])/i.test(normalized);
}

// Read the suffix at each possessive boundary, not apostrophes inside names.
function isPossessiveHouseholdLabel(location) {
    const noteSeparator = /^(?![-‐‑'’][\p{L}\p{M}\p{N}])[\p{P}\p{S}]/u;
    const arrivalInstruction = /^(?:please|use|knock|ring|buzz|wait|enter|call|text|meet|come|go|turn|pull|leave|bring|(?:front|back|side|rear)\s+(?:door|entrance|gate))(?=$|\s|[\p{P}\p{S}])/iu;
    // A relative location with a determiner reads as a note, not a named
    // destination continuation such as "Place East" or "House at Riverbend".
    const relativeLocationNote = /^(?:at|by|near|behind|beside|beyond|past|around|on|off|under|inside|outside|across\s+from|next\s+to|in\s+front\s+of)\s+(?:the|a|an|our|your|their|my|his|her|its|this|that)\s+\p{L}/iu;
    for (const { index, 0: possessive } of location.matchAll(/(?:\S['’]s|s['’])(?=$|\s|[\p{P}\p{S}])/giu)) {
        const suffix = location.slice(index + possessive.length).trimStart();
        if (!suffix) return true;
        // Bare possessive notes start at a separator; preserve numbered fields and named partners.
        if (arrivalInstruction.test(suffix)) return true;
        if (noteSeparator.test(suffix) && !/^(?:#\s*\d|&\s*\p{L})/u.test(suffix)) return true;

        const descriptor = /^(?:house|home|place)(?=$|\s|[\p{P}\p{S}])/iu.exec(suffix);
        if (!descriptor) continue;
        const afterDescriptor = suffix.slice(descriptor[0].length);
        const rest = afterDescriptor.trimStart();
        if (!rest || noteSeparator.test(rest) || (rest !== afterDescriptor && (arrivalInstruction.test(rest) || relativeLocationNote.test(rest)))) return true;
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
