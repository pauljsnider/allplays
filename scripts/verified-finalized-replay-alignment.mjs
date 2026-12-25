import { fingerprintReplayActions } from '../js/live-game-overlay-actions.js';
import { normalizeOverlayEvent } from '../js/live-game-overlay-model.js';

const idPattern = /^[A-Za-z0-9_-]{1,160}$/;
const videoPattern = /^[A-Za-z0-9_-]{11}$/;

async function digest(value) {
    const bytes = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(value)));
    return Array.from(new Uint8Array(bytes), n => n.toString(16).padStart(2, '0')).join('');
}

/**
 * Produce only the field accepted by the deployed overlay. No network,
 * database writes, provider lookup, inference or video downloading.
 * Input rows must be exactly those returned by getGameEvents (newest first).
 * A reviewer supplies independently checked media ranges and a private
 * evidence receipt per mark; those receipts do not enter the published field.
 */
export async function buildVerifiedFinalizedReplayAlignment({ videoId, durationSec, events, marks } = {}) {
    if (!videoPattern.test(videoId || '') || !Number.isFinite(durationSec) || durationSec <= 0) {
        throw new Error('A verified YouTube ID and finite recording duration are required.');
    }
    if (!Array.isArray(events) || !events.length || events.length >= 200 || !Array.isArray(marks) || !marks.length) {
        throw new Error('A nonempty, complete final-event snapshot below the reader cap and verified marks are required.');
    }
    const ids = new Set();
    const rows = events.slice().reverse().map((event, index) => {
        if (!idPattern.test(event?.id || '') || ids.has(event.id)) throw new Error('Missing or duplicate action ID.');
        ids.add(event.id);
        const clock = String(event.gameTime || '').match(/^(\d+):([0-5]\d)$/);
        return normalizeOverlayEvent({
            ...event, description: event.description || event.text,
            gameClockMs: Number.isFinite(event.gameClockMs) ? event.gameClockMs :
                clock ? (Number(clock[1]) * 60 + Number(clock[2])) * 1000 : undefined
        }, index);
    });
    const marked = new Set();
    let starts = 0;
    const clean = marks.map(({ id, earliestSec, latestSec, isGameStart = false, verificationRef } = {}) => {
        if (!ids.has(id) || marked.has(id) || typeof verificationRef !== 'string' || !verificationRef.trim() ||
            !Number.isFinite(earliestSec) || !Number.isFinite(latestSec) || earliestSec < 0 ||
            latestSec < earliestSec || latestSec > durationSec || latestSec - earliestSec > 5 ||
            typeof isGameStart !== 'boolean' || (isGameStart && ++starts > 1)) {
            throw new Error('Each unique action needs a verified media range of at most five seconds in bounds.');
        }
        marked.add(id);
        return { id, confirmedMediaRange: [earliestSec, latestSec], ...(isGameStart ? { isGameStart } : {}) };
    });
    const eventListRevision = await fingerprintReplayActions(rows);
    if (!eventListRevision) throw new Error('Event list fingerprint was not available.');
    const revision = await digest([1, videoId, durationSec, eventListRevision, clean]);
    return {
        sourceKind: 'finalized', eventListRevision, revision,
        recording: { videoId, revision, durationSec },
        events: clean.map(mark => ({ ...mark, confirmedRevision: revision, confirmedVideoId: videoId }))
    };
}
