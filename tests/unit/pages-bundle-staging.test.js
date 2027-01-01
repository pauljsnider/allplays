import { releaseVersion } from '../helpers/browser-release.js';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
    DIAMOND_SCOREBOOK_UI_META_NAME,
    injectPagesSecurityMeta,
    isAppCheckEnforcementReady,
    isDiamondScorebookUiRolloutEnabled,
    readPagesSecurityMetaPolicies,
    resolveStagedFirebaseRuntimeConfig,
    stagePagesBundle,
    toPagesMetaCsp,
    writeAppCheckRuntimeConfig
} from '../../scripts/stage-pages-bundle.mjs';
import { writeFirebaseHostingConfig } from '../../scripts/write-firebase-hosting-config.mjs';

const tempDirs = [];
const originalSiteKey = process.env.ALLPLAYS_APP_CHECK_RECAPTCHA_ENTERPRISE_SITE_KEY;
const originalEnforcementReady = process.env.ALLPLAYS_APP_CHECK_ENFORCEMENT_READY;
const originalDiamondScorebookUiEnabled = process.env.ALLPLAYS_DIAMOND_SCOREBOOK_UI_ENABLED;
const originalFirebaseRuntimeTarget = process.env.ALLPLAYS_FIREBASE_RUNTIME_TARGET;

function makeTempDir() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'allplays-pages-bundle-'));
    tempDirs.push(dir);
    return dir;
}

function writeFile(filePath, contents = '') {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, contents);
}

function writeValidMobileAssociations(rootDir) {
    writeFile(
        path.join(rootDir, '.well-known', 'apple-app-site-association'),
        JSON.stringify({
            applinks: {
                apps: [],
                details: [{
                    appIDs: ['4CSFFZLL37.ai.allplays.lite'],
                    components: [{ '/': '/app' }, { '/': '/app/*' }]
                }]
            }
        })
    );
    writeFile(
        path.join(rootDir, '.well-known', 'assetlinks.json'),
        JSON.stringify([{
            relation: ['delegate_permission/common.handle_all_urls'],
            target: {
                namespace: 'android_app',
                package_name: 'ai.allplays.lite',
                sha256_cert_fingerprints: [
                    '5A:C2:50:E0:78:32:24:D7:96:12:63:9C:73:AF:93:C7:59:C3:98:86:46:4C:CD:63:FB:5F:29:53:39:D6:C4:94'
                ]
            }
        }])
    );
}

function sha256(contents) {
    return createHash('sha256').update(contents).digest('hex');
}

function makePagesSecurityFirebaseConfig() {
    return {
        hosting: {
            headers: [
                {
                    source: '**',
                    headers: [
                        {
                            key: 'Content-Security-Policy',
                            value: "default-src 'self'; script-src 'self'; frame-ancestors 'self'; upgrade-insecure-requests"
                        },
                        {
                            key: 'Referrer-Policy',
                            value: 'strict-origin-when-cross-origin'
                        }
                    ]
                },
                {
                    source: '/js/analytics-frame.html',
                    headers: [{
                        key: 'Content-Security-Policy',
                        value: "default-src 'none'; frame-ancestors 'self'; upgrade-insecure-requests"
                    }]
                },
                {
                    source: '/widget-scoreboard.html',
                    headers: [
                        {
                            key: 'Content-Security-Policy',
                            value: "default-src 'self'; script-src 'self' https://www.gstatic.com; frame-ancestors *; upgrade-insecure-requests"
                        }
                    ]
                }
            ]
        }
    };
}

beforeEach(() => {
    delete process.env.ALLPLAYS_APP_CHECK_RECAPTCHA_ENTERPRISE_SITE_KEY;
    delete process.env.ALLPLAYS_APP_CHECK_ENFORCEMENT_READY;
    delete process.env.ALLPLAYS_DIAMOND_SCOREBOOK_UI_ENABLED;
    delete process.env.ALLPLAYS_FIREBASE_RUNTIME_TARGET;
});

afterEach(() => {
    while (tempDirs.length) {
        fs.rmSync(tempDirs.pop(), { recursive: true, force: true });
    }
    if (originalSiteKey === undefined) delete process.env.ALLPLAYS_APP_CHECK_RECAPTCHA_ENTERPRISE_SITE_KEY;
    else process.env.ALLPLAYS_APP_CHECK_RECAPTCHA_ENTERPRISE_SITE_KEY = originalSiteKey;
    if (originalEnforcementReady === undefined) delete process.env.ALLPLAYS_APP_CHECK_ENFORCEMENT_READY;
    else process.env.ALLPLAYS_APP_CHECK_ENFORCEMENT_READY = originalEnforcementReady;
    if (originalDiamondScorebookUiEnabled === undefined) delete process.env.ALLPLAYS_DIAMOND_SCOREBOOK_UI_ENABLED;
    else process.env.ALLPLAYS_DIAMOND_SCOREBOOK_UI_ENABLED = originalDiamondScorebookUiEnabled;
    if (originalFirebaseRuntimeTarget === undefined) delete process.env.ALLPLAYS_FIREBASE_RUNTIME_TARGET;
    else process.env.ALLPLAYS_FIREBASE_RUNTIME_TARGET = originalFirebaseRuntimeTarget;
});

describe('pages bundle staging', () => {
    it('uses a non-production Firebase identity only for the explicit preview smoke target', () => {
        expect(resolveStagedFirebaseRuntimeConfig('preview-smoke').projectId)
            .toBe('allplays-preview-smoke');
        expect(resolveStagedFirebaseRuntimeConfig(undefined).projectId)
            .toBe('game-flow-c6311');
        expect(resolveStagedFirebaseRuntimeConfig('unexpected').projectId)
            .toBe('game-flow-c6311');
    });

    it('keeps raw static hosting fail-open without a configured App Check key', () => {
        const repoRoot = path.resolve(import.meta.dirname, '../..');
        const runtimeConfigPath = path.join(
            repoRoot,
            '.well-known',
            'allplays-runtime-config.json'
        );
        const runtimeConfig = JSON.parse(fs.readFileSync(runtimeConfigPath, 'utf8'));

        expect(runtimeConfig).toMatchObject({
            appCheck: {
                enabled: false,
                isTokenAutoRefreshEnabled: true
            }
        });
        expect(runtimeConfig.appCheck).not.toHaveProperty('recaptchaEnterpriseSiteKey');
        expect(runtimeConfig.appCheck).not.toHaveProperty('debugToken');
    });

    it('does not track generated dependency directories', () => {
        const trackedFiles = execFileSync('git', [
            'ls-files',
            '--',
            'node_modules',
            'apps/app/node_modules'
        ], {
            cwd: path.resolve(import.meta.dirname, '../..'),
            encoding: 'utf8'
        }).trim();

        expect(trackedFiles).toBe('');
    });

    it('stages the legacy root and React app without publishing source or config files', () => {
        const rootDir = makeTempDir();
        const destinationDir = path.join(makeTempDir(), 'site');

        writeFile(path.join(rootDir, 'index.html'), '<!doctype html><html><head><meta charset="UTF-8"><script src="/js/site.js"></script></head><body><h1>ALL PLAYS</h1></body></html>');
        writeFile(path.join(rootDir, 'widget-scoreboard.html'), '<!doctype html><html><head></head><body>Score</body></html>');
        writeFile(path.join(rootDir, 'css', 'site.css'), 'body {}');
        writeFile(path.join(rootDir, 'js', 'site.js'), 'export const ok = true;');
        writeFile(path.join(rootDir, 'CNAME'), 'allplays.ai');
        writeFile(path.join(rootDir, 'testing-guide.html'), '<!doctype html><html><head></head><body>Product testing guide</body></html>');
        writeFile(path.join(rootDir, 'test-manual.html'), '<!doctype html><html><head></head><body>Internal harness</body></html>');
        writeFile(path.join(rootDir, 'test-helper.js'), 'console.log("internal test");');
        writeFile(path.join(rootDir, 'test-results.png'), 'internal screenshot');
        writeFile(path.join(rootDir, 'github_run_log.txt'), 'internal CI log');
        writeFile(path.join(rootDir, 'playwright.smoke.config.js'), 'export default {};');
        writeFile(path.join(rootDir, 'vite.config.js'), 'export default {};');
        writeFile(path.join(rootDir, 'vitest.config.ts'), 'export default {};');
        writeFile(
            path.join(rootDir, '.well-known', 'assetlinks.json'),
            '[{"target":{"sha256_cert_fingerprints":["REPLACE_WITH_RELEASE_CERT_SHA256_FINGERPRINT"]}}]'
        );
        writeFile(
            path.join(rootDir, '.well-known', 'apple-app-site-association'),
            '{"appIDs":["REPLACE_WITH_APPLE_TEAM_ID.ai.allplays.lite"]}'
        );
        writeFile(path.join(rootDir, 'package.json'), '{}');
        writeFile(path.join(rootDir, 'firebase.json'), JSON.stringify(makePagesSecurityFirebaseConfig()));
        writeFile(path.join(rootDir, '.firebaserc'), '{}');
        writeFile(path.join(rootDir, 'README.md'), '# private docs');
        writeFile(path.join(rootDir, 'apps', 'app', 'src', 'main.tsx'), 'source');
        writeFile(path.join(rootDir, 'apps', 'app', 'dist', 'index.html'), '<!doctype html><html><head></head><body><div id="root"></div></body></html>');
        writeFile(path.join(rootDir, 'apps', 'app', 'dist', 'assets', 'index.js'), 'console.log("app");');
        const hashedAssetHtml = '<!doctype html><html><head></head><body>Hashed help asset</body></html>';
        writeFile(path.join(rootDir, 'apps', 'app', 'dist', 'assets', 'help-AbC123.html'), hashedAssetHtml);
        writeFile(path.join(rootDir, 'tests', 'unit', 'example.test.js'), 'test');
        writeFile(path.join(rootDir, 'tests', 'manual', 'local-adapter.js'), 'local only');
        writeFile(path.join(rootDir, '.amazonq', 'rules', 'demo.md'), 'private');
        writeFile(path.join(rootDir, '.agents', 'memory', 'local.md'), 'private');
        writeFile(path.join(rootDir, '.agents', 'skills', 'demo', 'SKILL.md'), '---\nname: demo\ndescription: Demo.\n---\n');
        writeFile(path.join(rootDir, '.claude', 'skills', 'demo', 'SKILL.md'), '---\nname: demo\ndescription: Demo.\n---\n');

        const result = stagePagesBundle(destinationDir, { rootDir });

        expect(fs.existsSync(path.join(destinationDir, '.amazonq'))).toBe(false);
        expect(fs.existsSync(path.join(destinationDir, '.agents'))).toBe(false);
        expect(fs.existsSync(path.join(destinationDir, '.claude'))).toBe(false);

        expect(fs.existsSync(result.rootIndexPath)).toBe(true);
        expect(fs.existsSync(result.appIndexPath)).toBe(true);
        expect(fs.existsSync(path.join(destinationDir, 'css', 'site.css'))).toBe(true);
        expect(fs.existsSync(path.join(destinationDir, 'js', 'site.js'))).toBe(true);
        expect(fs.existsSync(path.join(destinationDir, 'CNAME'))).toBe(true);
        expect(fs.existsSync(path.join(destinationDir, 'testing-guide.html'))).toBe(true);
        expect(fs.existsSync(path.join(destinationDir, 'test-manual.html'))).toBe(false);
        expect(fs.existsSync(path.join(destinationDir, 'test-helper.js'))).toBe(false);
        expect(fs.existsSync(path.join(destinationDir, 'test-results.png'))).toBe(false);
        expect(fs.existsSync(path.join(destinationDir, 'github_run_log.txt'))).toBe(false);
        expect(fs.existsSync(path.join(destinationDir, 'playwright.smoke.config.js'))).toBe(false);
        expect(fs.existsSync(path.join(destinationDir, 'vite.config.js'))).toBe(false);
        expect(fs.existsSync(path.join(destinationDir, 'vitest.config.ts'))).toBe(false);
        expect(fs.existsSync(path.join(destinationDir, '.well-known', 'assetlinks.json'))).toBe(false);
        expect(fs.existsSync(path.join(destinationDir, '.well-known', 'apple-app-site-association'))).toBe(false);
        expect(fs.existsSync(path.join(destinationDir, 'app', 'assets', 'index.js'))).toBe(true);
        const stagedHashedAssetPath = path.join(destinationDir, 'app', 'assets', 'help-AbC123.html');
        const stagedHashedAssetHtml = fs.readFileSync(stagedHashedAssetPath, 'utf8');
        expect(stagedHashedAssetHtml).toBe(hashedAssetHtml);
        expect(sha256(stagedHashedAssetHtml)).toBe(sha256(hashedAssetHtml));
        expect(stagedHashedAssetHtml).not.toContain('Content-Security-Policy');
        expect(fs.existsSync(path.join(destinationDir, '.nojekyll'))).toBe(true);
        expect(result.securityMeta.htmlFileCount).toBe(4);

        const rootHtml = fs.readFileSync(result.rootIndexPath, 'utf8');
        const appHtml = fs.readFileSync(result.appIndexPath, 'utf8');
        const widgetHtml = fs.readFileSync(path.join(destinationDir, 'widget-scoreboard.html'), 'utf8');
        for (const html of [rootHtml, appHtml, widgetHtml]) {
            expect(html.match(/http-equiv="Content-Security-Policy"/g)).toHaveLength(1);
            expect(html.match(/name="referrer"/g)).toHaveLength(1);
            expect(html.match(new RegExp(`name="${DIAMOND_SCOREBOOK_UI_META_NAME}"`, 'g')))
                .toHaveLength(1);
            expect(html).toContain(
                `<meta name="${DIAMOND_SCOREBOOK_UI_META_NAME}" content="false">`
            );
            expect(html).toContain('content="strict-origin-when-cross-origin"');
            expect(html).not.toContain('frame-ancestors');
            expect(html).not.toContain("'unsafe-eval'");
        }
        expect(rootHtml).toContain(`content="${result.securityMeta.defaultCsp}"`);
        expect(appHtml).toContain(`content="${result.securityMeta.defaultCsp}"`);
        expect(widgetHtml).toContain(`content="${result.securityMeta.widgetScoreboardCsp}"`);
        expect(rootHtml.indexOf('charset="UTF-8"')).toBeLessThan(
            rootHtml.indexOf('http-equiv="Content-Security-Policy"')
        );
        expect(rootHtml.indexOf('http-equiv="Content-Security-Policy"')).toBeLessThan(
            rootHtml.indexOf('<script')
        );
        expect(widgetHtml).toContain('https://www.gstatic.com');
        expect(widgetHtml).not.toContain(`content="${result.securityMeta.defaultCsp}"`);

        expect(fs.existsSync(path.join(destinationDir, 'package.json'))).toBe(false);
        expect(fs.existsSync(path.join(destinationDir, 'firebase.json'))).toBe(false);
        expect(fs.existsSync(path.join(destinationDir, '.firebaserc'))).toBe(false);
        expect(fs.existsSync(path.join(destinationDir, 'README.md'))).toBe(false);
        expect(fs.existsSync(path.join(destinationDir, 'apps', 'app', 'src', 'main.tsx'))).toBe(false);
        expect(fs.existsSync(path.join(destinationDir, 'tests', 'unit', 'example.test.js'))).toBe(false);
        expect(fs.existsSync(path.join(destinationDir, 'tests', 'manual', 'local-adapter.js'))).toBe(false);
    });

    it('publishes only verified mobile associations behind the explicit production opt-in', () => {
        const rootDir = makeTempDir();
        const destinationDir = path.join(makeTempDir(), 'site');

        writeFile(path.join(rootDir, 'index.html'), '<!doctype html><html><head></head><body>Root</body></html>');
        writeFile(path.join(rootDir, 'widget-scoreboard.html'), '<!doctype html><html><head></head><body>Score</body></html>');
        writeFile(path.join(rootDir, 'apps', 'app', 'dist', 'index.html'), '<!doctype html><html><head></head><body>App</body></html>');
        writeFile(path.join(rootDir, 'firebase.json'), JSON.stringify(makePagesSecurityFirebaseConfig()));
        writeValidMobileAssociations(rootDir);

        const result = stagePagesBundle(destinationDir, {
            rootDir,
            publishMobileAssociations: true
        });

        expect(result.mobileAssociationPaths).toHaveLength(2);
        expect(JSON.parse(fs.readFileSync(
            path.join(destinationDir, '.well-known', 'apple-app-site-association'),
            'utf8'
        )).applinks.details[0].appIDs).toEqual(['4CSFFZLL37.ai.allplays.lite']);
        expect(JSON.parse(fs.readFileSync(
            path.join(destinationDir, '.well-known', 'apple-app-site-association'),
            'utf8'
        )).applinks.details[0].components.map((component) => component['/'])).toEqual([
            '/app',
            '/app/*'
        ]);
        expect(JSON.parse(fs.readFileSync(
            path.join(destinationDir, '.well-known', 'assetlinks.json'),
            'utf8'
        ))[0].target.sha256_cert_fingerprints).toEqual([
            '5A:C2:50:E0:78:32:24:D7:96:12:63:9C:73:AF:93:C7:59:C3:98:86:46:4C:CD:63:FB:5F:29:53:39:D6:C4:94'
        ]);
    });

    it('fails closed instead of publishing a stale mobile signing identity', () => {
        const rootDir = makeTempDir();
        const destinationDir = path.join(makeTempDir(), 'site');

        writeFile(path.join(rootDir, 'index.html'), '<!doctype html><html><head></head><body>Root</body></html>');
        writeFile(path.join(rootDir, 'apps', 'app', 'dist', 'index.html'), '<!doctype html><html><head></head><body>App</body></html>');
        writeFile(path.join(rootDir, 'firebase.json'), JSON.stringify(makePagesSecurityFirebaseConfig()));
        writeValidMobileAssociations(rootDir);
        writeFile(
            path.join(rootDir, '.well-known', 'assetlinks.json'),
            '[{"relation":["delegate_permission/common.handle_all_urls"],"target":{"namespace":"android_app","package_name":"ai.allplays.lite","sha256_cert_fingerprints":["67:51:02:58:4E:AA:DF:85:24:EE:76:AB:4F:E4:69:99:2A:95:4A:AF:BB:5F:0D:AF:4C:F1:CE:18:60:FE:D8:50"]}}]'
        );

        expect(() => stagePagesBundle(destinationDir, {
            rootDir,
            publishMobileAssociations: true
        })).toThrow(/verified Google Play signing certificate/);
    });

    it('stages every public-boundary db consumer with the fresh module key', () => {
        const repoRoot = path.resolve(import.meta.dirname, '../..');
        const destinationDir = path.join(makeTempDir(), 'site');
        const appDistDir = path.join(makeTempDir(), 'app-dist');
        writeFile(
            path.join(appDistDir, 'index.html'),
            '<!doctype html><html><head></head><body><div id="root"></div></body></html>'
        );

        stagePagesBundle(destinationDir, { rootDir: repoRoot, appDistDir });

        const stagedSources = [];
        function collectSources(directory) {
            for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
                const entryPath = path.join(directory, entry.name);
                if (entry.isDirectory()) {
                    collectSources(entryPath);
                } else if (entry.name.endsWith('.html') || entry.name.endsWith('.js')) {
                    stagedSources.push(fs.readFileSync(entryPath, 'utf8'));
                }
            }
        }
        collectSources(destinationDir);

        const dbModuleKeys = stagedSources
            .flatMap((source) => [...source.matchAll(/(?:\.\/|\.\.\/)?db\.js\?v=(\d+)/g)])
            .map((match) => match[1]);

        expect(dbModuleKeys).toHaveLength(41);
        expect(new Set(dbModuleKeys)).toEqual(new Set([releaseVersion('js/db.js')]));
        expect(fs.readFileSync(path.join(destinationDir, 'js', 'tracker-launch-web.js'), 'utf8')).toContain(
            `from './db.js?v=${releaseVersion('js/db.js')}'`
        );
        expect(fs.readFileSync(path.join(destinationDir, 'js', 'team-fees-admin.js'), 'utf8')).toContain(
            `import('./db.js?v=${releaseVersion('js/db.js')}')`
        );
        expect(fs.readFileSync(path.join(destinationDir, 'team.html'), 'utf8')).toContain(
            'getPublicTeamCalendarEvents, getConfigs'
        );
        expect(fs.readFileSync(path.join(destinationDir, 'js', 'db.js'), 'utf8')).toMatch(
            /export async function getPublicTeamCalendarEvents\b/
        );
    });

    it('keeps local test harnesses out of production links and smoke routing', () => {
        const repoRoot = path.resolve(import.meta.dirname, '../..');
        const productHtml = fs.readdirSync(repoRoot)
            .filter((file) => file.endsWith('.html') && !/^test-.*\.html$/i.test(file))
            .map((file) => fs.readFileSync(path.join(repoRoot, file), 'utf8'));
        const productionSources = [
            ...productHtml,
            fs.readFileSync(path.join(repoRoot, 'apps/app/src/data/capabilities.ts'), 'utf8'),
            fs.readFileSync(path.join(repoRoot, 'apps/app/src/lib/helpKnowledgeIndex.ts'), 'utf8'),
            fs.readFileSync(path.join(repoRoot, 'tests/smoke/page-registry.js'), 'utf8')
        ];

        for (const source of productionSources) {
            expect(source).not.toMatch(/\btest-[a-z0-9-]+\.html\b/i);
        }
    });

    it('writes a Firebase config that points hosting at the staged bundle', () => {
        const rootDir = makeTempDir();
        const publicDir = path.join(makeTempDir(), 'site');
        const outputFile = path.join(rootDir, '.firebase-generated.json');

        writeFile(path.join(rootDir, 'firebase.json'), JSON.stringify({
            hosting: {
                public: '.',
                rewrites: [{ source: '**', destination: '/index.html' }]
            },
            firestore: {
                rules: 'firestore.rules'
            },
            storage: {
                rules: 'storage.rules'
            }
        }));

        const resolvedOutputFile = writeFirebaseHostingConfig(publicDir, outputFile, { rootDir });
        const config = JSON.parse(fs.readFileSync(resolvedOutputFile, 'utf8'));

        expect(config.hosting.site).toBe('game-flow-c6311');
        expect(config.hosting.public).toBe(path.resolve(publicDir));
        expect(config.hosting.rewrites).toEqual([{ source: '**', destination: '/index.html' }]);
        expect(config.firestore.rules).toBe('firestore.rules');
        expect(config.storage.rules).toBe('storage.rules');
    });

    it('preserves the candidate-host route and artifact parity contract', () => {
        const repoRoot = path.resolve(import.meta.dirname, '../..');
        const rootDir = makeTempDir();
        const destinationDir = path.join(makeTempDir(), 'site');
        const outputFile = path.join(makeTempDir(), '.firebase-generated.json');

        writeFile(path.join(rootDir, 'firebase.json'), fs.readFileSync(
            path.join(repoRoot, 'firebase.json'),
            'utf8'
        ));
        writeFile(
            path.join(rootDir, 'index.html'),
            '<!doctype html><html><head></head><body>Legacy root</body></html>'
        );
        writeFile(
            path.join(rootDir, 'dashboard.html'),
            '<!doctype html><html><head></head><body>Legacy route</body></html>'
        );
        writeFile(path.join(rootDir, 'css', 'site.css'), 'body {}');
        writeFile(path.join(rootDir, 'img', 'logo.svg'), '<svg></svg>');
        writeFile(
            path.join(rootDir, 'widget-scoreboard.html'),
            '<!doctype html><html><head></head><body>Scoreboard</body></html>'
        );
        writeFile(
            path.join(rootDir, 'apps', 'app', 'dist', 'index.html'),
            '<!doctype html><html><head></head><body><div id="root"></div></body></html>'
        );
        writeFile(
            path.join(rootDir, 'apps', 'app', 'dist', 'assets', 'index-AbC123.js'),
            'console.log("app");'
        );
        process.env.ALLPLAYS_APP_CHECK_RECAPTCHA_ENTERPRISE_SITE_KEY =
            'candidate-host-public-site-key';

        stagePagesBundle(destinationDir, { rootDir });
        const resolvedOutputFile = writeFirebaseHostingConfig(
            destinationDir,
            outputFile,
            { rootDir }
        );
        const config = JSON.parse(fs.readFileSync(resolvedOutputFile, 'utf8'));

        for (const relativePath of [
            'index.html',
            'dashboard.html',
            'css/site.css',
            'img/logo.svg',
            'widget-scoreboard.html',
            'app/index.html',
            'app/assets/index-AbC123.js',
            '.well-known/allplays-runtime-config.json'
        ]) {
            expect(fs.existsSync(path.join(destinationDir, relativePath))).toBe(true);
        }
        expect(JSON.parse(fs.readFileSync(
            path.join(destinationDir, '.well-known', 'allplays-runtime-config.json'),
            'utf8'
        ))).toMatchObject({
            appCheck: {
                enabled: false,
                isTokenAutoRefreshEnabled: true
            }
        });

        expect(config.hosting.public).toBe(path.resolve(destinationDir));
        expect(config.hosting.ignore).not.toContain('**/.*');
        expect(config.hosting.rewrites).toEqual([
            {
                source: '/watch',
                function: 'liveGameSharePreview'
            },
            {
                source: '/report',
                function: 'gameReportSharePreview'
            },
            {
                source: '/player-card',
                function: 'playerSharePreview'
            },
            {
                source: '!/app/assets/**',
                destination: '/index.html'
            }
        ]);
        const appFallbackRewrite = config.hosting.rewrites.find(
            rewrite => typeof rewrite.destination === 'string'
        );
        expect(fs.existsSync(
            path.join(destinationDir, appFallbackRewrite.destination)
        )).toBe(true);
    });

    it('does not let the generated Hosting config ignore staged App Check config', () => {
        const rootDir = makeTempDir();
        const publicDir = path.join(makeTempDir(), 'site');
        const outputFile = path.join(rootDir, '.firebase-generated.json');

        writeFile(path.join(rootDir, 'firebase.json'), JSON.stringify({
            hosting: {
                public: '.',
                ignore: ['firebase.json', '**/.*', '**/node_modules/**']
            }
        }));
        writeFile(
            path.join(publicDir, '.well-known', 'allplays-runtime-config.json'),
            JSON.stringify({ appCheck: { enabled: true } })
        );

        const resolvedOutputFile = writeFirebaseHostingConfig(publicDir, outputFile, { rootDir });
        const config = JSON.parse(fs.readFileSync(resolvedOutputFile, 'utf8'));

        expect(config.hosting.ignore).not.toContain('**/.*');
        expect(config.hosting.ignore).toContain('firebase.json');
        expect(config.hosting.ignore).toContain('**/node_modules/**');
    });

    it('refuses a Firebase Hosting directory that still contains local development artifacts', () => {
        const rootDir = makeTempDir();
        const publicDir = path.join(makeTempDir(), 'site');
        const outputFile = path.join(rootDir, '.firebase-generated.json');

        writeFile(path.join(rootDir, 'firebase.json'), JSON.stringify({ hosting: { public: '.' } }));
        writeFile(path.join(publicDir, 'test-manual.html'), '<h1>Local only</h1>');

        expect(() => writeFirebaseHostingConfig(publicDir, outputFile, { rootDir }))
            .toThrow(/Firebase Hosting public directory must not publish development artifacts: test-manual\.html/);
    });

    it('pauses App Check when a site key exists but the rollout-ready gate is false', () => {
        const destinationDir = makeTempDir();

        const outputPath = writeAppCheckRuntimeConfig(destinationDir, 'public-enterprise-site-key_123');
        const config = JSON.parse(fs.readFileSync(outputPath, 'utf8'));

        expect(outputPath).toBe(path.join(destinationDir, '.well-known', 'allplays-runtime-config.json'));
        expect(config).toMatchObject({
            diamondScorebookUiEnabled: false,
            appCheck: {
                enabled: false,
                isTokenAutoRefreshEnabled: true
            }
        });
        expect(config.appCheck).not.toHaveProperty('recaptchaEnterpriseSiteKey');
        expect(config.appCheck).not.toHaveProperty('debugToken');
    });

    it('recognizes only explicit rollout-ready values', () => {
        expect(isAppCheckEnforcementReady(true)).toBe(true);
        expect(isAppCheckEnforcementReady(' TRUE ')).toBe(true);
        expect(isAppCheckEnforcementReady('1')).toBe(true);
        expect(isAppCheckEnforcementReady(false)).toBe(false);
        expect(isAppCheckEnforcementReady('false')).toBe(false);
        expect(isAppCheckEnforcementReady('yes')).toBe(false);
        expect(isAppCheckEnforcementReady(undefined)).toBe(false);
    });

    it('recognizes only a literal true for the staged Diamond UI rollout', () => {
        expect(isDiamondScorebookUiRolloutEnabled(true)).toBe(true);
        expect(isDiamondScorebookUiRolloutEnabled('true')).toBe(true);
        expect(isDiamondScorebookUiRolloutEnabled(' TRUE ')).toBe(false);
        expect(isDiamondScorebookUiRolloutEnabled('1')).toBe(false);
        expect(isDiamondScorebookUiRolloutEnabled(false)).toBe(false);
        expect(isDiamondScorebookUiRolloutEnabled(undefined)).toBe(false);
    });

    it('writes an explicit Diamond UI boolean without changing App Check state', () => {
        const destinationDir = makeTempDir();

        const outputPath = writeAppCheckRuntimeConfig(
            destinationDir,
            'unused-public-site-key_123',
            { diamondScorebookUiEnabled: 'true' }
        );
        const config = JSON.parse(fs.readFileSync(outputPath, 'utf8'));

        expect(config.diamondScorebookUiEnabled).toBe(true);
        expect(config.appCheck).toEqual({
            enabled: false,
            isTokenAutoRefreshEnabled: true
        });
    });

    it('enables App Check only when the rollout-ready gate has a valid site key', () => {
        const destinationDir = makeTempDir();

        const outputPath = writeAppCheckRuntimeConfig(
            destinationDir,
            'public-enterprise-site-key_123',
            { enforcementReady: true }
        );
        const config = JSON.parse(fs.readFileSync(outputPath, 'utf8'));

        expect(config).toMatchObject({
            appCheck: {
                enabled: true,
                recaptchaEnterpriseSiteKey: 'public-enterprise-site-key_123',
                isTokenAutoRefreshEnabled: true
            }
        });
        expect(config.appCheck).not.toHaveProperty('debugToken');
    });

    it('fails staging on a missing or invalid site key only after the rollout-ready gate', () => {
        const destinationDir = makeTempDir();

        expect(() => writeAppCheckRuntimeConfig(destinationDir, undefined, {
            enforcementReady: true
        })).toThrow(/enforcement-ready staging requires a valid/);
        expect(() => writeAppCheckRuntimeConfig(destinationDir, 'not a valid key', {
            enforcementReady: true
        })).toThrow(/enforcement-ready staging requires a valid/);
    });

    it('overwrites stale enabled App Check config while the rollout-ready gate is false', () => {
        const destinationDir = makeTempDir();
        const runtimeConfigPath = path.join(
            destinationDir,
            '.well-known',
            'allplays-runtime-config.json'
        );
        writeFile(runtimeConfigPath, JSON.stringify({
            appCheck: {
                enabled: true,
                recaptchaEnterpriseSiteKey: 'stale-public-site-key_123',
                debugToken: 'must-not-survive'
            }
        }));

        const outputPath = writeAppCheckRuntimeConfig(
            destinationDir,
            'current-public-site-key_456'
        );

        expect(outputPath).toBe(runtimeConfigPath);
        expect(JSON.parse(fs.readFileSync(runtimeConfigPath, 'utf8'))).toMatchObject({
            appCheck: {
                enabled: false,
                isTokenAutoRefreshEnabled: true
            }
        });
    });

    it('enforces the rollout-ready key gate during full bundle staging', () => {
        const rootDir = makeTempDir();
        const destinationDir = path.join(makeTempDir(), 'site');
        writeFile(path.join(rootDir, 'index.html'), '<h1>ALL PLAYS</h1>');
        writeFile(path.join(rootDir, 'apps', 'app', 'dist', 'index.html'), '<div id="root"></div>');
        process.env.ALLPLAYS_APP_CHECK_ENFORCEMENT_READY = 'true';

        expect(() => stagePagesBundle(destinationDir, { rootDir }))
            .toThrow(/enforcement-ready staging requires a valid/);
    });

    it('stages the Diamond UI dark by default and enables only from its explicit environment gate', () => {
        const rootDir = makeTempDir();
        const destinationDir = path.join(makeTempDir(), 'site');
        writeFile(path.join(rootDir, 'index.html'), '<!doctype html><html><head></head><body>Root</body></html>');
        writeFile(path.join(rootDir, 'firebase.json'), JSON.stringify(makePagesSecurityFirebaseConfig()));
        writeFile(path.join(rootDir, 'apps', 'app', 'dist', 'index.html'), '<!doctype html><html><head></head><body><div id="root"></div></body></html>');

        stagePagesBundle(destinationDir, { rootDir });
        const runtimeConfigPath = path.join(
            destinationDir,
            '.well-known',
            'allplays-runtime-config.json'
        );
        expect(JSON.parse(fs.readFileSync(runtimeConfigPath, 'utf8')).diamondScorebookUiEnabled)
            .toBe(false);
        expect(fs.readFileSync(path.join(destinationDir, 'index.html'), 'utf8')).toContain(
            `<meta name="${DIAMOND_SCOREBOOK_UI_META_NAME}" content="false">`
        );

        process.env.ALLPLAYS_DIAMOND_SCOREBOOK_UI_ENABLED = 'true';
        stagePagesBundle(destinationDir, { rootDir });
        expect(JSON.parse(fs.readFileSync(runtimeConfigPath, 'utf8')).diamondScorebookUiEnabled)
            .toBe(true);
        expect(fs.readFileSync(path.join(destinationDir, 'index.html'), 'utf8')).toContain(
            `<meta name="${DIAMOND_SCOREBOOK_UI_META_NAME}" content="true">`
        );
    });

    it('derives Pages meta policies from Firebase Hosting without unsupported directives', () => {
        const repoRoot = path.resolve(import.meta.dirname, '../..');
        const firebaseConfig = JSON.parse(
            fs.readFileSync(path.join(repoRoot, 'firebase.json'), 'utf8')
        );
        const policies = readPagesSecurityMetaPolicies(repoRoot);
        const globalRule = firebaseConfig.hosting.headers.find((rule) => rule.source === '**');
        const widgetRule = firebaseConfig.hosting.headers.find(
            (rule) => rule.source === '/widget-scoreboard.html'
        );
        const frameRule = firebaseConfig.hosting.headers.find(
            (rule) => rule.source === '/js/analytics-frame.html'
        );
        const headerValue = (rule, key) => rule.headers.find((header) => header.key === key).value;

        expect(policies.defaultCsp).toBe(
            toPagesMetaCsp(headerValue(globalRule, 'Content-Security-Policy'))
        );
        expect(policies.widgetScoreboardCsp).toBe(
            toPagesMetaCsp(headerValue(widgetRule, 'Content-Security-Policy'))
        );
        expect(policies.analyticsFrameCsp).toBe(
            toPagesMetaCsp(headerValue(frameRule, 'Content-Security-Policy'))
        );
        expect(policies.referrerPolicy).toBe(headerValue(globalRule, 'Referrer-Policy'));
        expect(policies.defaultCsp).not.toMatch(/frame-ancestors/i);
        expect(policies.widgetScoreboardCsp).not.toMatch(/frame-ancestors/i);
        expect(policies.defaultCsp).not.toContain("'unsafe-eval'");
        expect(policies.widgetScoreboardCsp).not.toContain("'unsafe-eval'");
    });

    it('fails closed when staged HTML cannot receive exactly one early security meta pair', () => {
        const rootDir = makeTempDir();
        const destinationDir = makeTempDir();
        writeFile(
            path.join(rootDir, 'firebase.json'),
            JSON.stringify(makePagesSecurityFirebaseConfig())
        );
        writeFile(path.join(destinationDir, 'missing-head.html'), '<main>No head</main>');

        expect(() => injectPagesSecurityMeta(destinationDir, { rootDir }))
            .toThrow(/missing a head element/);

        fs.rmSync(path.join(destinationDir, 'missing-head.html'));
        writeFile(
            path.join(destinationDir, 'duplicate.html'),
            '<html><head><meta name="referrer" content="unsafe-url"></head></html>'
        );
        expect(() => injectPagesSecurityMeta(destinationDir, { rootDir }))
            .toThrow(/already contains a referrer meta tag/);

        fs.rmSync(path.join(destinationDir, 'duplicate.html'));
        writeFile(
            path.join(destinationDir, 'duplicate-launch.html'),
            `<html><head><meta name="${DIAMOND_SCOREBOOK_UI_META_NAME}" content="true"></head></html>`
        );
        expect(() => injectPagesSecurityMeta(destinationDir, { rootDir }))
            .toThrow(/already contains a Diamond launch meta tag/);
    });

    it('rejects unsafe-eval if it drifts into the centralized Hosting policy', () => {
        expect(() => toPagesMetaCsp("default-src 'self'; script-src 'self' 'unsafe-eval'"))
            .toThrow(/must not allow unsafe-eval/);
    });

    it('wires every production-equivalent staging path to the rollout-ready gate', () => {
        const repoRoot = path.resolve(import.meta.dirname, '../..');
        const readWorkflow = (name) => fs.readFileSync(
            path.join(repoRoot, '.github', 'workflows', name),
            'utf8'
        );
        const productionWorkflow = readWorkflow('deploy-prod.yml');
        const pagesWorkflow = readWorkflow('app-github-pages.yml');
        const candidateWorkflow = readWorkflow('deploy-candidate-host.yml');
        const previewArtifactWorkflow = readWorkflow('deploy-preview.yml');
        const previewSmokeWorkflow = readWorkflow('preview-smoke.yml');

        for (const workflow of [
            productionWorkflow,
            pagesWorkflow,
            candidateWorkflow,
            previewArtifactWorkflow,
            previewSmokeWorkflow
        ]) {
            expect(workflow).toContain('ALLPLAYS_APP_CHECK_ENFORCEMENT_READY: ${{ vars.APP_CHECK_ENFORCEMENT_READY }}');
        }
        expect(productionWorkflow).toContain('vars.APP_CHECK_RECAPTCHA_ENTERPRISE_SITE_KEY');
        expect(pagesWorkflow).toContain('vars.APP_CHECK_RECAPTCHA_ENTERPRISE_SITE_KEY');
        expect(candidateWorkflow).toContain('vars.APP_CHECK_RECAPTCHA_ENTERPRISE_SITE_KEY');
        expect(previewArtifactWorkflow).toContain('vars.APP_CHECK_PREVIEW_RECAPTCHA_ENTERPRISE_SITE_KEY');
        expect(previewArtifactWorkflow).not.toContain('APP_CHECK_PREVIEW_RECAPTCHA_ENTERPRISE_SITE_KEY ||');
        expect(previewSmokeWorkflow).toContain('vars.APP_CHECK_RECAPTCHA_ENTERPRISE_SITE_KEY');
    });

    it('keeps Pages publication inside the exact-SHA production release train', () => {
        const repoRoot = path.resolve(import.meta.dirname, '../..');
        const pagesWorkflow = fs.readFileSync(
            path.join(repoRoot, '.github', 'workflows', 'app-github-pages.yml'),
            'utf8'
        );
        const productionWorkflow = fs.readFileSync(
            path.join(repoRoot, '.github', 'workflows', 'deploy-prod.yml'),
            'utf8'
        );
        const deployJob = productionWorkflow.slice(productionWorkflow.indexOf('\n  deploy-pages:'));
        const downloadIndex = deployJob.indexOf('- name: Download exact-SHA production handoff');
        const verifyIndex = deployJob.indexOf('- name: Validate Pages handoff identity');
        const pagesUploadIndex = deployJob.indexOf('- name: Upload exact-SHA Pages artifact');
        const pagesDeployIndex = deployJob.indexOf('- name: Deploy exact-SHA Pages artifact');

        expect(pagesWorkflow).toContain('include-hidden-files: true');
        expect(pagesWorkflow).not.toContain('\n  push:');
        expect(pagesWorkflow).not.toContain('\n  deploy:');
        expect(deployJob).toContain("vars.RELEASE_GITHUB_PAGES_DEPLOY_ENABLED == 'true'");
        expect(deployJob).toContain('grep -Fxq "$GITHUB_SHA" "$bundle/head-sha"');
        expect(deployJob).toContain('EXPECTED_APP_CHECK_ENFORCEMENT_READY: ${{ vars.APP_CHECK_ENFORCEMENT_READY }}');
        expect(deployJob).toContain('EXPECTED_APP_CHECK_SITE_KEY: ${{ vars.APP_CHECK_RECAPTCHA_ENTERPRISE_SITE_KEY }}');
        expect(deployJob).toContain('test -f "$bundle/site/.nojekyll"');
        expect(deployJob).toContain('case "${EXPECTED_APP_CHECK_ENFORCEMENT_READY,,}" in');
        expect(deployJob).toContain('.appCheck.enabled == false');
        expect(deployJob).toContain('has("recaptchaEnterpriseSiteKey") | not');
        expect(deployJob).toContain('has("debugToken") | not');
        expect(downloadIndex).toBeGreaterThan(-1);
        expect(verifyIndex).toBeGreaterThan(downloadIndex);
        expect(pagesUploadIndex).toBeGreaterThan(verifyIndex);
        expect(pagesDeployIndex).toBeGreaterThan(pagesUploadIndex);
    });

    it('runs preview browser smoke against the exact staged Pages artifact', () => {
        const repoRoot = path.resolve(import.meta.dirname, '../..');
        const previewWorkflow = fs.readFileSync(
            path.join(repoRoot, '.github', 'workflows', 'preview-smoke.yml'),
            'utf8'
        );
        const stageIndex = previewWorkflow.indexOf('- name: Stage exact GitHub Pages artifact');
        const serverIndex = previewWorkflow.indexOf('- name: Start staged Pages artifact server');
        const smokeIndex = previewWorkflow.indexOf('- name: Run static-hosting smoke');

        expect(stageIndex).toBeGreaterThan(-1);
        expect(serverIndex).toBeGreaterThan(stageIndex);
        expect(smokeIndex).toBeGreaterThan(serverIndex);
        expect(previewWorkflow).toContain('python3 -m http.server 4173 --directory "$RUNNER_TEMP/allplays-pages"');
        expect(previewWorkflow).toContain("SMOKE_PAGES_STAGED_ARTIFACT: 'true'");
        expect(previewWorkflow).toContain('SMOKE_APP_BOOT_URL: http://127.0.0.1:4173/app/');
        expect(previewWorkflow).toContain('SMOKE_EXPECTED_APP_CHECK_ENFORCEMENT_READY: ${{ vars.APP_CHECK_ENFORCEMENT_READY }}');
    });

    it('adds immutable headers only for concrete staged app asset files', () => {
        const rootDir = makeTempDir();
        const publicDir = path.join(makeTempDir(), 'site');
        const outputFile = path.join(rootDir, '.firebase-generated.json');

        writeFile(path.join(rootDir, 'firebase.json'), JSON.stringify({
            hosting: {
                public: '.',
                headers: [
                    {
                        source: '**/*.@(js|css)',
                        headers: [{ key: 'Cache-Control', value: 'max-age=3600' }]
                    }
                ],
                rewrites: [{ source: '!/app/assets/**', destination: '/index.html' }]
            }
        }));
        writeFile(path.join(publicDir, 'app', 'assets', 'index-BUk4z7Xq.js'), 'console.log("app");');
        writeFile(path.join(publicDir, 'app', 'assets', 'style-C1ab2c3d.css'), 'body {}');

        const resolvedOutputFile = writeFirebaseHostingConfig(publicDir, outputFile, { rootDir });
        const config = JSON.parse(fs.readFileSync(resolvedOutputFile, 'utf8'));
        const immutableSources = config.hosting.headers
            .filter((rule) => rule.headers?.some((header) => header.value === 'public, max-age=31536000, immutable'))
            .map((rule) => rule.source);

        expect(immutableSources).toEqual([
            '/app/assets/index-BUk4z7Xq.js',
            '/app/assets/style-C1ab2c3d.css'
        ]);
        expect(immutableSources).not.toContain('/app/assets/**');
        expect(immutableSources).not.toContain('/app/assets/missing.js');
    });
});
