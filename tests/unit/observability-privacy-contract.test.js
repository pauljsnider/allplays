import { describe, expect, it } from 'vitest';
import fs from 'node:fs';

describe('privacy-preserving observability contract', () => {
    const client = fs.readFileSync('js/telemetry.js', 'utf8');
    const collector = fs.readFileSync('functions/index.js', 'utf8');
    const rules = fs.readFileSync('firestore.rules', 'utf8');
    const indexes = JSON.parse(fs.readFileSync('firestore.indexes.json', 'utf8'));
    const workflow = fs.readFileSync('.github/workflows/critical-workflow-health.yml', 'utf8');

    it('does not send auth identity or persistent visitor storage', () => {
        expect(client).not.toContain("const VISITOR_KEY");
        expect(client).not.toContain('headers.Authorization');
        expect(client).not.toContain('payloadObject.authToken');
        expect(client).toContain('return getSessionId();');
        expect(collector).toContain('visitorId: null');
        expect(collector).toContain('userId: null');
    });

    it('cache-busts the privacy contract across every legacy entry point', () => {
        const rootHtml = fs.readdirSync('.', { withFileTypes: true })
            .filter((entry) => entry.isFile() && entry.name.endsWith('.html'))
            .map((entry) => entry.name);
        const nestedHtml = ['beta', 'mockups'].flatMap((directory) => (
            fs.readdirSync(directory, { recursive: true })
                .filter((name) => name.endsWith('.html'))
                .map((name) => `${directory}/${name}`)
        ));
        const direct = [...rootHtml, ...nestedHtml].flatMap((path) =>
            [...fs.readFileSync(path, 'utf8').matchAll(/telemetry\.js[^"'\s]*/g)].map(([url]) => url)
        );
        expect(direct.length).toBeGreaterThan(31);
        expect([...new Set(direct)]).toEqual(['telemetry.js?v=9']);
        const fallback = fs.readFileSync('js/utils.js', 'utf8');
        expect([...fallback.matchAll(/telemetry\.js[^"'\s]*/g)].map(([url]) => url))
            .toEqual(['telemetry.js?v=9']);
        expect(fs.readFileSync('scripts/build-help-workflow-html-loop.mjs', 'utf8'))
            .toContain('./js/help-workflow-chrome.js?v=14');
        expect(client).toContain("from './telemetry-utils.js?v=3'");
    });

    it('hashes identifiers, templates paths, samples, and deduplicates', () => {
        expect(collector).toContain("createHash('sha256')");
        expect(client).toContain('ERROR_DEDUPE_WINDOW_MS');
        expect(client).toContain('event.sampleWeight');
        expect(client).toContain('sanitizeTelemetryRoute');
        expect(collector).toContain("if (looksDynamic) return ':id';");
        expect(collector).toContain("return ':redacted';");
        expect(client).not.toContain('targetXPercent');
        expect(client).not.toContain('targetYPercent');
    });

    it('declares TTL for every telemetry collection', () => {
        const ttlGroups = indexes.fieldOverrides
            .filter((entry) => entry.fieldPath === 'expiresAt' && entry.ttl === true)
            .map((entry) => entry.collectionGroup);
        expect(ttlGroups).toEqual(expect.arrayContaining([
            'telemetryEvents', 'telemetrySessions', 'telemetryRateLimits', 'telemetryDaily',
            'telemetryPagesDaily', 'telemetryRoutesDaily', 'telemetryEventsDaily'
        ]));
        expect(rules).toContain('match /telemetryRateLimits/{limitId}');
        expect(rules).toMatch(/match \/telemetryRateLimits\/\{limitId\} \{\s*allow read, write: if false;/);
    });

    it('keeps the watchdog read-only except for tightly scoped incident reconciliation', () => {
        expect(workflow).toContain('permissions: {}');
        expect(workflow).toContain('actions: read');
        expect(workflow).toContain('issues: write');
        expect(workflow).not.toContain('id-token: write');
        expect(workflow).not.toContain('pull-requests: write');
    });
});
