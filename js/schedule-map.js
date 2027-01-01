// Forecast keeps the original venue/address gate; Maps can search unfamiliar names.
export function supportsScheduleForecast(location) {
    const normalized = String(location || '').trim();
    if (!normalized || /^tbd\b/i.test(normalized)) return false;
    if (/^\d+[a-z]?\s+\p{L}/iu.test(normalized)) return true;
    return /\b(gym|gymnasium|fields?|fieldhouse|courts?|park|center|centre|school|stadium|arena|complex|dome|rink|pool|track|diamond|pavilion|hall|club|sportsplex|turf)\b(?!['’])/i.test(normalized);
}

// Require an instruction or a recognizable clause, not just a word that
// could start a venue name (e.g. Walk of Fame or Once Upon a Time).
const qualifiedArrivalInstruction = /^(?:(?:please|just|then)\s+)*(?:(?:don['’]t|do\s+not)\s+\p{L}|(?:walk|drive|follow|continue|head)\s+(?:(?:the|our|your|their|this|that)\s+\p{L}|(?:around|out)\s+back\b|(?:straight|upstairs|downstairs|inside|outside)(?=$|\s|[\p{P}\p{S}])))/iu;
// After house/home/place, require an explicit path object rather than treating
// the leading verb as an instruction (e.g. Take Five or Walk Through Time).
const pathInstructionPrefix = /^(?:(?:please|just|then)\s+)*(?:take\s+|(?:walk|drive|head|continue|follow|go|come|turn|enter|pull|step)\s+(?:to|through|up|down|towards?|past|along|from|around|into|onto|across|over|under|out\s+of)\s+)/iu;
// A path can end at its object or continue with a recognizable instruction.
// Unknown trailing words can be part of a name (e.g. Walk to the Door County Annex).
const pathObject = /^(?:the|a|an|our|your|their|my|his|her|its|this|that)\s+(?:[\p{L}\p{M}-]+\s+)*?(?:driveway|drive|lane|road|path|walkway|sidewalk|stairs?|steps?|passage|ramp|curb|gate|entrance|door|mailbox|fence|corner|right|left)(?=$|[\p{P}\p{S}]|\s+(?:[\p{P}\p{S}]|(?:all\s+the\s+way|first|last|next|again|straight|slowly|quickly|carefully|quietly|gently|please)(?=$|\s|\p{P})|(?:and|then|until|to|at|on|by|before|after|once|when|without|with|for|so|up\s+to|down\s+to|as\s+soon\s+as|(?:only\s+)?if)\s+\p{L}))/iu;
const householdClause = /^(?:where|when|once|before|after|until)\s+(?:we|you|they|i|he|she|everyone|everybody|someone|somebody|(?:the|our|your|their|my)\s+[\p{L}\p{M}]+)\s+(?:(?:is|are|am|was|were|will|can)\s+\p{L}|(?:get|arrive|live|meet|wait|leave|return)s?(?=$|\s|[\p{P}\p{S}]))/iu;

// Read the suffix at each possessive boundary, not apostrophes inside names.
function isPossessiveHouseholdLabel(location) {
    const noteSeparator = /^(?![-‐‑'’][\p{L}\p{M}\p{N}])[\p{P}\p{S}]/u;
    const arrivalInstruction = /^(?:please|use|knock|ring|buzz|wait|enter|call|text|meet|come|go|turn|pull|leave|bring|(?:front|back|side|rear)\s+(?:door|entrance|gate))(?=$|\s|[\p{P}\p{S}])/iu;
    // After an explicit household descriptor, look for a short locator
    // followed by a determiner, or a personal clause. Require both
    // parts: "down the lane" is a note but "Down River" is ambiguous.
    const relativeLocationNote = /^(?:(?:just|right|directly|straight|immediately)\s+)?(?:at|by|near|behind|beside|beyond|past|around|on|off|under|inside|outside|across(?:\s+from)?|next\s+to|in(?:\s+front\s+of)?|down|up|opposite|along|over|above|below|through|between|before|after|towards?|adjacent\s+to)\s+(?:the|a|an|our|your|their|my|his|her|its|this|that)\s+\p{L}/iu;
    const personalClause = /^(?:(?:where|when|that|which|as|if)\s+)?(?:we|you|they|i|he|she)(?:['’](?:re|ll|ve|d|m|s))?\s+\p{L}/iu;
    for (const { index, 0: possessive } of location.matchAll(/(?:\S['’]s|s['’])(?=$|\s|[\p{P}\p{S}])/giu)) {
        const suffix = location.slice(index + possessive.length).trimStart();
        if (!suffix) return true;
        // Bare possessive notes start at a separator; preserve numbered fields and named partners.
        if (arrivalInstruction.test(suffix) || qualifiedArrivalInstruction.test(suffix)) return true;
        if (noteSeparator.test(suffix) && !/^(?:#\s*\d|&\s*\p{L})/u.test(suffix)) return true;

        const descriptor = /^(?:house|home|place)(?=$|\s|[\p{P}\p{S}])/iu.exec(suffix);
        if (!descriptor) continue;
        const afterDescriptor = suffix.slice(descriptor[0].length);
        const rest = afterDescriptor.trimStart();
        if (!rest || noteSeparator.test(rest)) return true;
        if (rest === afterDescriptor) continue;
        const pathPrefix = pathInstructionPrefix.exec(rest);
        if (pathPrefix ? pathObject.test(rest.slice(pathPrefix[0].length)) : arrivalInstruction.test(rest)) return true;
        if (qualifiedArrivalInstruction.test(rest) || relativeLocationNote.test(rest) ||
            personalClause.test(rest) || householdClause.test(rest)) return true;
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
