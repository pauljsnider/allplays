import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';

import {
    checkLegacyTailwindCss,
    LEGACY_TAILWIND_HREF,
    LEGACY_TAILWIND_OUTPUT_RELATIVE_PATH,
    LEGACY_TAILWIND_SAFELIST
} from '../../scripts/build-legacy-tailwind.mjs';
import { stagePagesBundle } from '../../scripts/stage-pages-bundle.mjs';

const repoRoot = path.resolve(import.meta.dirname, '../..');
const tempDirs = [];

function makeTempDir() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'allplays-legacy-tailwind-'));
    tempDirs.push(dir);
    return dir;
}

function listLegacyHtmlFiles() {
    const tracked = execFileSync('git', ['ls-files', '*.html'], {
        cwd: repoRoot,
        encoding: 'utf8'
    })
        .trim()
        .split('\n')
        .filter(Boolean);

    return tracked.filter((relPath) => (
        !relPath.startsWith('apps/')
        && !relPath.startsWith('tests/')
    ));
}

afterEach(() => {
    while (tempDirs.length > 0) {
        fs.rmSync(tempDirs.pop(), { recursive: true, force: true });
    }
});

describe('precompiled legacy Tailwind CSS pipeline (#5529)', () => {
    it('removes cdn.tailwindcss.com and inline tailwind.config from all legacy HTML pages and generator scripts', () => {
        const legacyHtmlFiles = listLegacyHtmlFiles();
        const migratedFiles = [];

        for (const relPath of legacyHtmlFiles) {
            const source = fs.readFileSync(path.join(repoRoot, relPath), 'utf8');
            expect(source, `${relPath} must not load cdn.tailwindcss.com`).not.toContain('cdn.tailwindcss.com');
            expect(source, `${relPath} must not contain inline tailwind.config`).not.toMatch(/\btailwind\.config\s*=/);

            if (source.includes('css/tailwind.generated.css')) {
                const depth = relPath.split('/').length - 1;
                const expectedHref = `${'../'.repeat(depth)}${LEGACY_TAILWIND_HREF}`;
                expect(source, `${relPath} must link to ${expectedHref}`).toContain(
                    `<link rel="stylesheet" href="${expectedHref}">`
                );
                migratedFiles.push(relPath);
            }
        }

        const migratedRootFiles = migratedFiles.filter((relPath) => !relPath.includes('/'));
        expect(migratedRootFiles.length).toBeGreaterThanOrEqual(70);
        expect(migratedFiles.length).toBeGreaterThanOrEqual(76);

        const helpGenerator = fs.readFileSync(
            path.join(repoRoot, 'scripts/build-help-workflow-html-loop.mjs'),
            'utf8'
        );
        expect(helpGenerator).not.toContain('cdn.tailwindcss.com');
        expect(helpGenerator).not.toMatch(/\btailwind\.config\s*=/);
        expect(helpGenerator).toContain(LEGACY_TAILWIND_HREF);
    });

    it('includes consolidated legacy theme tokens, dynamic safelist classes, and v3 compatibility rules', () => {
        const cssPath = path.join(repoRoot, LEGACY_TAILWIND_OUTPUT_RELATIVE_PATH);
        const css = fs.readFileSync(cssPath, 'utf8');

        expect(css.length).toBeGreaterThan(20_000);

        // Consolidated Legacy theme tokens
        for (const token of [
            '--color-primary-50:#eef2ff',
            '--color-primary-600:#4f46e5',
            '--color-primary-900:#312e81',
            '--color-ink:#0b132b',
            '--color-slate:#1c2541',
            '--color-teal:#5bc0be',
            '--color-coral:#ff6b6b',
            '--color-gold:#ffd93d',
            '--color-sand:#f7f5ed',
            '--color-accent:#f59e0b',
            '.bg-primary-600',
            '.bg-primary-50',
            '.bg-ink',
            '.bg-slate{',
            '.text-slate-500',
            '.bg-teal{',
            '.border-teal\\/20',
            '.bg-coral',
            '.text-gold',
            '.bg-sand',
            '.bg-accent',
            '.font-display',
            '.font-body',
            '.shadow-glass'
        ]) {
            expect(css, `Expected generated CSS to contain ${token}`).toContain(token);
        }

        // Dynamic safelist classes (e.g. game-plan.html playing-time utilization status)
        for (const className of LEGACY_TAILWIND_SAFELIST) {
            const escaped = `.${className.replaceAll(':', '\\:')}`;
            expect(css, `Expected generated CSS to contain safelisted class ${className}`).toContain(escaped);
        }

        // Tailwind v3 compatibility rules
        expect(css).toContain('border-color:var(--color-gray-200');
        expect(css).toContain('cursor:pointer');
        expect(css).toContain('.bg-black.bg-opacity-50');
        expect(css).toContain('.bg-gray-600.bg-opacity-50');
        expect(css).toContain('.bg-white.bg-opacity-80');

        // Cascade invariant: `.hidden` must override unprefixed display utilities
        // while staying before responsive overrides like `.md:flex`.
        const hiddenIdx = css.indexOf('.hidden{display:none}');
        const flexIdx = css.indexOf('.flex{display:flex}');
        const inlineFlexIdx = css.indexOf('.inline-flex{display:inline-flex}');
        const inlineBlockIdx = css.indexOf('.inline-block{display:inline-block}');
        const tableIdx = css.indexOf('.table{display:table}');
        const mdFlexIdx = css.indexOf('.md\\:flex');

        expect(hiddenIdx).toBeGreaterThan(flexIdx);
        expect(hiddenIdx).toBeGreaterThan(inlineFlexIdx);
        expect(hiddenIdx).toBeGreaterThan(inlineBlockIdx);
        expect(hiddenIdx).toBeGreaterThan(tableIdx);
        expect(mdFlexIdx).toBeGreaterThan(hiddenIdx);
    });

    it('keeps css/tailwind.generated.css fresh and identical to build:legacy-css output', async () => {
        const freshness = await checkLegacyTailwindCss({ rootDir: repoRoot });
        expect(freshness.ok, 'Run `npm run build:legacy-css` to update css/tailwind.generated.css').toBe(true);
    }, 30_000);

    it('includes css/tailwind.generated.css in the staged Pages bundle with tightened CSP', () => {
        const destinationDir = path.join(makeTempDir(), 'site');
        const appDistDir = path.join(makeTempDir(), 'app-dist');
        fs.mkdirSync(appDistDir, { recursive: true });
        fs.writeFileSync(
            path.join(appDistDir, 'index.html'),
            '<!doctype html><html><head></head><body><div id="root"></div></body></html>'
        );

        const result = stagePagesBundle(destinationDir, { rootDir: repoRoot, appDistDir });
        expect(fs.existsSync(result.legacyTailwindCssPath)).toBe(true);
        expect(fs.statSync(result.legacyTailwindCssPath).size).toBeGreaterThan(20_000);

        for (const page of ['index.html', 'teams.html', 'dashboard.html', 'live-game.html', 'widget-scoreboard.html']) {
            const stagedHtml = fs.readFileSync(path.join(destinationDir, page), 'utf8');
            expect(stagedHtml).toContain(LEGACY_TAILWIND_HREF);
            expect(stagedHtml).not.toContain('cdn.tailwindcss.com');
        }
    });
});
