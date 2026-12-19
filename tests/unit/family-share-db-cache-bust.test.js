import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

// Regression for the #3232 gap (Codex P1, unaddressed at merge): family.html
// imports its Family Share callable export from db.js and must keep a fresh
// cache-bust version (>= 75) so cached older db.js bundles cannot break named
// imports. After Phase B closure (#5055), family.html exclusively imports
// getFamilyShareView and never imports getFamilyShareToken or
// resolveFamilyShareTokenChildren.

function read(rel) {
    return readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');
}

describe('family-share db.js cache-busting', () => {
    const html = read('family.html');

    it('family.html imports only getFamilyShareView from db.js', () => {
        expect(html).toMatch(/import\s*\{\s*getFamilyShareView\s*\}\s*from\s*'\.\/js\/db\.js\?v=\d+'/);
        expect(html).not.toContain('getFamilyShareToken');
        expect(html).not.toContain('resolveFamilyShareTokenChildren');
    });

    it('the db.js import is not pinned to a pre-export cache version', () => {
        const match = html.match(/getFamilyShareView[^}]*\}\s*from\s*'\.\/js\/db\.js\?v=(\d+)'/);
        expect(match, 'db.js import with getFamilyShareView should exist').toBeTruthy();
        const version = Number(match[1]);
        expect(version).toBeGreaterThanOrEqual(75);
    });

    it('the export actually exists in js/db.js', () => {
        expect(read('js/db.js')).toMatch(/export\s+(async\s+)?function\s+getFamilyShareView\b|export\s*\{[^}]*\bgetFamilyShareView\b/);
    });
});
