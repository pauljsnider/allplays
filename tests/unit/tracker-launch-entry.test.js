import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { expect, test } from 'vitest';

test('a marked Live document blocks interaction before loading any tracker module', () => {
    const html = readFileSync('live-tracker.html', 'utf8');
    const dom = new JSDOM(html, {
        url: 'https://example.test/live-tracker.html#teamId=t&gameId=g&fromHub=1',
        runScripts: 'dangerously'
    });
    try {
        const { document } = dom.window;
        expect(document.getElementById('tracker-workspace')?.hasAttribute('inert')).toBe(true);
        expect(document.getElementById('tracker-arrival-status')?.textContent).toContain('Checking game');
    } finally {
        dom.window.close();
    }
});

test.each([
    '?fromHub=0#teamId=t&gameId=g',
    '#teamId=t&gameId=g&%66romHub=1',
    '#teamId=t&gameId=g&fromHub=1&fromHub=0'
])('latches every marked spelling even if later route changes (%s)', suffix => {
    const dom = new JSDOM(readFileSync('live-tracker.html', 'utf8'), {
        url: 'https://example.test/live-tracker.html' + suffix,
        runScripts: 'dangerously'
    });
    try {
        const { history, document, trackerArrivalBoot } = dom.window;
        history.replaceState({}, '', '/live-tracker.html#teamId=t&gameId=adjacent');
        history.replaceState({}, '', suffix);
        expect(trackerArrivalBoot.generation()).toBeGreaterThan(0);
        expect(document.activeElement.getAttribute('role')).toBe('alert');
        expect(document.querySelector('#tracker-arrival-exit').getAttribute('href')).toBe('/app/#/schedule');
        expect(document.querySelector('#tracker-workspace').hasAttribute('inert')).toBe(true);
    } finally {
        dom.window.close();
    }
});

test('an ordinary link does not install the marked barrier', () => {
    const dom = new JSDOM(readFileSync('live-tracker.html', 'utf8'), {
        url: 'https://example.test/live-tracker.html#teamId=t&gameId=g',
        runScripts: 'dangerously'
    });
    try {
        expect(dom.window.trackerArrivalBoot).toBeUndefined();
        expect(dom.window.document.querySelector('#tracker-workspace').hasAttribute('inert')).toBe(false);
        expect(dom.window.document.querySelector('#tracker-arrival-status').hidden).toBe(true);
    } finally { dom.window.close(); }
});
