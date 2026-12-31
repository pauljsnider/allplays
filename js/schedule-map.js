// Forecast keeps the original venue/address gate; Maps can search unfamiliar names.
export function supportsScheduleForecast(location) {
    const normalized = String(location || '').trim();
    if (!normalized || /^tbd\b/i.test(normalized)) return false;
    if (/^\d+[a-z]?\s+\p{L}/iu.test(normalized)) return true;
    return /\b(gym|gymnasium|fields?|fieldhouse|courts?|park|center|centre|school|stadium|arena|complex|dome|rink|pool|track|diamond|pavilion|hall|club|sportsplex|turf)\b(?!['’])/i.test(normalized);
}

// Free text remains valid for scheduling, even when it is not a destination.
function isMapDestination(normalized) {
    if (!normalized || /^tbd\b/i.test(normalized)) return false;
    if (supportsScheduleForecast(normalized)) return true;

    if (!/\p{L}/u.test(normalized) || /^(home|away|tba|location\s+tbd)$/i.test(normalized)) return false;
    if (/^(dad|mom|grandma|grandpa|mum|papa|nana)(?:['’]s\b|$)/iu.test(normalized)) return false;
    if (/^household['’]s\b/iu.test(normalized)) return false;
    // Match singular and plural possessives, with or without a household descriptor.
    // A punctuation or symbol starts a note; an adjoining name character does not.
    if (/(?:\S['’]s|s['’])(?:$|\s+(?:house|home|place)(?:$|\s*(?![-‐‑'’][\p{L}\p{M}\p{N}])[\p{P}\p{S}]))/iu.test(normalized)) return false;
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
