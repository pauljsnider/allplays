import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
    assertNoUnpublishableRootDevelopmentArtifacts,
    isUnpublishableRootDevelopmentArtifact
} from './public-site-artifact-policy.mjs';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const defaultRootDir = path.resolve(scriptDir, '..');

const excludedDirectories = new Set([
    '.agents',
    '.amazonq',
    '.claude',
    '.firebase',
    '.git',
    '.github',
    '.playwright-mcp',
    '.ralph',
    '.zenflow',
    '_migration',
    '_project-docs',
    '_temp',
    'android',
    'apps',
    'docs',
    'functions',
    'ios',
    'node_modules',
    'scripts',
    'spec',
    'src',
    'test-results',
    'tests'
]);

const excludedFiles = new Set([
    'capacitor.config.json',
    'firebase.json',
    'firestore.indexes.json',
    'firestore.rules',
    'package-lock.json',
    'package.json',
    'storage.rules'
]);
const excludedPublicClaimPaths = new Set([
    '.well-known/apple-app-site-association',
    '.well-known/assetlinks.json'
]);
const appleAssociationRelativePath = '.well-known/apple-app-site-association';
const androidAssociationRelativePath = '.well-known/assetlinks.json';
const expectedAppleApplicationId = '4CSFFZLL37.ai.allplays.lite';
const expectedAndroidPackageName = 'ai.allplays.lite';
const expectedPlaySigningFingerprint = '5A:C2:50:E0:78:32:24:D7:96:12:63:9C:73:AF:93:C7:59:C3:98:86:46:4C:CD:63:FB:5F:29:53:39:D6:C4:94';

const appCheckRuntimeConfigRelativePath = path.join('.well-known', 'allplays-runtime-config.json');
export const DIAMOND_SCOREBOOK_UI_META_NAME = 'allplays-diamond-scorebook-ui-enabled';
const primaryFirebaseRuntimeConfig = {
    apiKey: 'AIzaSyDoixIoKJuUVWdmImwjYRTthjKOv2mU0Jc',
    authDomain: 'game-flow-c6311.firebaseapp.com',
    projectId: 'game-flow-c6311',
    storageBucket: 'game-flow-c6311.firebasestorage.app',
    messagingSenderId: '982493478258',
    appId: '1:982493478258:web:1f942c420cef6c40e8b1eb',
    measurementId: 'G-VTLSFV4PHW'
};
const previewSmokeFirebaseRuntimeConfig = {
    apiKey: 'preview-smoke-key',
    authDomain: 'allplays-preview-smoke.firebaseapp.com',
    projectId: 'allplays-preview-smoke',
    messagingSenderId: '123456789',
    appId: '1:123456789:web:previewsmoke'
};

export function resolveStagedFirebaseRuntimeConfig(target) {
    return target === 'preview-smoke'
        ? previewSmokeFirebaseRuntimeConfig
        : primaryFirebaseRuntimeConfig;
}
const pagesMetaUnsupportedDirectives = new Set(['frame-ancestors']);
const analyticsFrameRelativePath = 'js/analytics-frame.html';
const widgetScoreboardRelativePath = 'widget-scoreboard.html';

function normalizePublicSiteKey(value) {
    if (typeof value !== 'string') return '';
    const normalized = value.trim();
    return /^[A-Za-z0-9_-]{10,200}$/.test(normalized) ? normalized : '';
}

export function isAppCheckEnforcementReady(value) {
    if (value === true) return true;
    return typeof value === 'string' && ['true', '1'].includes(value.trim().toLowerCase());
}

export function isDiamondScorebookUiRolloutEnabled(value) {
    return value === true || value === 'true';
}

export function isMobileAssociationPublishingEnabled(value) {
    if (value === true) return true;
    return typeof value === 'string' && ['true', '1'].includes(value.trim().toLowerCase());
}

function readJsonFile(filePath, label) {
    try {
        return JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch (error) {
        throw new Error(`${label} must be present and valid JSON: ${error.message}`);
    }
}

export function validateMobileAssociationFiles(rootDir = defaultRootDir) {
    const resolvedRoot = path.resolve(rootDir);
    const applePath = path.join(resolvedRoot, appleAssociationRelativePath);
    const androidPath = path.join(resolvedRoot, androidAssociationRelativePath);
    const apple = readJsonFile(applePath, 'Apple app-site association');
    const android = readJsonFile(androidPath, 'Android Digital Asset Links association');

    const appleDetails = apple?.applinks?.details;
    const appleEntry = Array.isArray(appleDetails) && appleDetails.length === 1
        ? appleDetails[0]
        : null;
    const appleComponentPaths = Array.isArray(appleEntry?.components)
        ? appleEntry.components.map((component) => component?.['/'])
        : [];
    if (
        !Array.isArray(apple?.applinks?.apps)
        || apple.applinks.apps.length !== 0
        || !appleEntry
        || !Array.isArray(appleEntry.appIDs)
        || appleEntry.appIDs.length !== 1
        || appleEntry.appIDs[0] !== expectedAppleApplicationId
        || appleComponentPaths.length !== 2
        || !appleComponentPaths.includes('/app')
        || !appleComponentPaths.includes('/app/*')
    ) {
        throw new Error(
            `Apple app-site association must bind only /app and /app/* links to ${expectedAppleApplicationId}.`
        );
    }

    const androidEntry = Array.isArray(android) && android.length === 1
        ? android[0]
        : null;
    if (
        !androidEntry
        || !Array.isArray(androidEntry.relation)
        || androidEntry.relation.length !== 1
        || androidEntry.relation[0] !== 'delegate_permission/common.handle_all_urls'
        || androidEntry.target?.namespace !== 'android_app'
        || androidEntry.target?.package_name !== expectedAndroidPackageName
        || !Array.isArray(androidEntry.target?.sha256_cert_fingerprints)
        || androidEntry.target.sha256_cert_fingerprints.length !== 1
        || androidEntry.target.sha256_cert_fingerprints[0] !== expectedPlaySigningFingerprint
    ) {
        throw new Error(
            `Android Digital Asset Links association must bind ${expectedAndroidPackageName} to the verified Google Play signing certificate.`
        );
    }

    return {
        applePath,
        androidPath,
        appleApplicationId: expectedAppleApplicationId,
        androidPackageName: expectedAndroidPackageName,
        playSigningFingerprint: expectedPlaySigningFingerprint
    };
}

function stageMobileAssociationFiles(rootDir, destinationDir, publish) {
    if (!isMobileAssociationPublishingEnabled(publish)) return [];

    const validated = validateMobileAssociationFiles(rootDir);
    const stagedPaths = [];
    for (const sourcePath of [validated.applePath, validated.androidPath]) {
        const relativePath = path.relative(rootDir, sourcePath);
        const destinationPath = path.join(destinationDir, relativePath);
        fs.mkdirSync(path.dirname(destinationPath), { recursive: true });
        fs.copyFileSync(sourcePath, destinationPath);
        stagedPaths.push(destinationPath);
    }
    return stagedPaths;
}

function readFirebaseHostingHeader(firebaseConfig, source, key) {
    const rules = firebaseConfig?.hosting?.headers;
    if (!Array.isArray(rules)) {
        throw new Error('firebase.json must define hosting.headers for Pages security meta staging.');
    }

    const matchingRules = rules.filter((rule) => rule?.source === source);
    if (matchingRules.length !== 1) {
        throw new Error(`Expected exactly one Firebase Hosting header rule for ${source}.`);
    }

    const matchingHeaders = matchingRules[0].headers?.filter(
        (header) => typeof header?.key === 'string' && header.key.toLowerCase() === key.toLowerCase()
    ) ?? [];
    if (matchingHeaders.length !== 1 || typeof matchingHeaders[0].value !== 'string') {
        throw new Error(`Expected exactly one ${key} Firebase Hosting header for ${source}.`);
    }

    const value = matchingHeaders[0].value.trim();
    if (!value) {
        throw new Error(`${key} Firebase Hosting header for ${source} cannot be empty.`);
    }
    return value;
}

export function toPagesMetaCsp(headerPolicy) {
    if (typeof headerPolicy !== 'string' || !headerPolicy.trim()) {
        throw new Error('A non-empty Firebase Hosting CSP is required for Pages security meta staging.');
    }

    const directives = headerPolicy
        .split(';')
        .map((directive) => directive.trim())
        .filter(Boolean);
    const metaDirectives = directives.filter((directive) => {
        const [name] = directive.split(/\s+/, 1);
        return !pagesMetaUnsupportedDirectives.has(name.toLowerCase());
    });
    const metaPolicy = metaDirectives.join('; ');

    if (!metaPolicy || metaPolicy.toLowerCase().includes("'unsafe-eval'")) {
        throw new Error('Pages security meta CSP must be non-empty and must not allow unsafe-eval.');
    }
    if (/(?:^|;)\s*frame-ancestors(?:\s|;|$)/i.test(metaPolicy)) {
        throw new Error('Pages security meta CSP cannot contain frame-ancestors.');
    }
    return metaPolicy;
}

export function readPagesSecurityMetaPolicies(rootDir = defaultRootDir) {
    const configPath = path.join(path.resolve(rootDir), 'firebase.json');
    let firebaseConfig;
    try {
        firebaseConfig = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    } catch (error) {
        throw new Error(`Unable to read Firebase Hosting security policy from ${configPath}: ${error.message}`);
    }

    const referrerPolicy = readFirebaseHostingHeader(firebaseConfig, '**', 'Referrer-Policy');
    if (referrerPolicy !== 'strict-origin-when-cross-origin') {
        throw new Error('Pages referrer meta must remain strict-origin-when-cross-origin.');
    }

    return {
        defaultCsp: toPagesMetaCsp(
            readFirebaseHostingHeader(firebaseConfig, '**', 'Content-Security-Policy')
        ),
        widgetScoreboardCsp: toPagesMetaCsp(
            readFirebaseHostingHeader(firebaseConfig, '/widget-scoreboard.html', 'Content-Security-Policy')
        ),
        analyticsFrameCsp: toPagesMetaCsp(
            readFirebaseHostingHeader(firebaseConfig, '/' + analyticsFrameRelativePath, 'Content-Security-Policy')
        ),
        referrerPolicy
    };
}

function escapeHtmlAttribute(value) {
    return value
        .replaceAll('&', '&amp;')
        .replaceAll('"', '&quot;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;');
}

function listHtmlFiles(rootDir, currentDir = rootDir, files = []) {
    for (const entry of fs.readdirSync(currentDir, { withFileTypes: true })) {
        const entryPath = path.join(currentDir, entry.name);
        if (entry.isDirectory()) {
            listHtmlFiles(rootDir, entryPath, files);
        } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.html')) {
            files.push(entryPath);
        }
    }
    return files;
}

export function injectPagesSecurityMeta(
    destinationDir,
    {
        rootDir = defaultRootDir,
        diamondScorebookUiEnabled = false
    } = {}
) {
    const resolvedDestination = path.resolve(destinationDir);
    const policies = readPagesSecurityMetaPolicies(rootDir);
    const stagedDiamondScorebookUiEnabled = isDiamondScorebookUiRolloutEnabled(
        diamondScorebookUiEnabled
    );
    const htmlFiles = listHtmlFiles(resolvedDestination).filter((htmlPath) => (
        !toRelativePath(resolvedDestination, htmlPath).startsWith('app/assets/')
    ));
    if (htmlFiles.length === 0) {
        throw new Error('No staged HTML files were found for Pages security meta injection.');
    }

    for (const htmlPath of htmlFiles) {
        const relativePath = toRelativePath(resolvedDestination, htmlPath);
        const csp = relativePath === widgetScoreboardRelativePath
            ? policies.widgetScoreboardCsp
            : relativePath === analyticsFrameRelativePath
                ? policies.analyticsFrameCsp
                : policies.defaultCsp;
        const html = fs.readFileSync(htmlPath, 'utf8');

        if (/<meta\b[^>]*http-equiv\s*=\s*["']?content-security-policy\b/i.test(html)) {
            throw new Error(`Staged HTML already contains a CSP meta tag: ${relativePath}`);
        }
        const referrerMetaMatches = [...html.matchAll(
            /<meta\b[^>]*name\s*=\s*["']?referrer["']?[^>]*>/gi
        )];
        if (referrerMetaMatches.length > 1) {
            throw new Error(`Staged HTML already contains multiple referrer meta tags: ${relativePath}`);
        }
        const diamondLaunchMetaMatches = [...html.matchAll(
            new RegExp(`<meta\\b[^>]*name\\s*=\\s*["']?${DIAMOND_SCOREBOOK_UI_META_NAME}["']?[^>]*>`, 'gi')
        )];
        if (diamondLaunchMetaMatches.length > 0) {
            throw new Error(`Staged HTML already contains a Diamond launch meta tag: ${relativePath}`);
        }
        let hasApprovedReferrerMeta = false;
        if (referrerMetaMatches.length === 1) {
            const contentMatch = referrerMetaMatches[0][0].match(
                /\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i
            );
            const existingPolicy = String(contentMatch?.[1] ?? contentMatch?.[2] ?? contentMatch?.[3] ?? '')
                .trim()
                .toLowerCase();
            if (![policies.referrerPolicy, 'no-referrer'].includes(existingPolicy)) {
                throw new Error(
                    `Staged HTML already contains a referrer meta tag that is not an approved policy: ${relativePath}`
                );
            }
            hasApprovedReferrerMeta = true;
        }

        const headMatch = /<head\b[^>]*>/i.exec(html);
        if (!headMatch) {
            throw new Error(`Staged HTML is missing a head element: ${relativePath}`);
        }

        const securityMeta = [
            `<meta http-equiv="Content-Security-Policy" content="${escapeHtmlAttribute(csp)}">`,
            ...(!hasApprovedReferrerMeta
                ? [`<meta name="referrer" content="${escapeHtmlAttribute(policies.referrerPolicy)}">`]
                : []),
            `<meta name="${DIAMOND_SCOREBOOK_UI_META_NAME}" content="${stagedDiamondScorebookUiEnabled ? 'true' : 'false'}">`
        ].join('\n    ');
        const afterHead = headMatch.index + headMatch[0].length;
        const headCloseIndex = html.search(/<\/head\s*>/i);
        if (headCloseIndex < afterHead) {
            throw new Error(`Staged HTML is missing a closing head element: ${relativePath}`);
        }

        const headContent = html.slice(afterHead, headCloseIndex);
        const charsetMatches = [...headContent.matchAll(
            /<meta\b[^>]*charset\s*=\s*["']?[^\s"'/>]+["']?[^>]*>/gi
        )];
        if (charsetMatches.length > 1) {
            throw new Error(`Staged HTML contains multiple charset meta tags: ${relativePath}`);
        }

        let htmlWithoutCharset = html;
        let charsetMeta = '';
        if (charsetMatches.length === 1) {
            const charsetMatch = charsetMatches[0];
            const charsetStart = afterHead + charsetMatch.index;
            const charsetEnd = charsetStart + charsetMatch[0].length;
            charsetMeta = `${charsetMatch[0]}\n    `;
            htmlWithoutCharset = `${html.slice(0, charsetStart)}${html.slice(charsetEnd)}`;
        }

        const securedHtml = `${htmlWithoutCharset.slice(0, afterHead)}\n    ${charsetMeta}${securityMeta}${htmlWithoutCharset.slice(afterHead)}`;
        fs.writeFileSync(htmlPath, securedHtml);
    }

    return {
        htmlFileCount: htmlFiles.length,
        diamondScorebookUiEnabled: stagedDiamondScorebookUiEnabled,
        ...policies
    };
}

export function createAppCheckRuntimeConfig(
    siteKey,
    {
        enforcementReady = false,
        firebaseConfig = primaryFirebaseRuntimeConfig,
        diamondScorebookUiEnabled = false
    } = {}
) {
    const runtimeConfig = {
        firebase: firebaseConfig,
        diamondScorebookUiEnabled: isDiamondScorebookUiRolloutEnabled(
            diamondScorebookUiEnabled
        )
    };

    if (!isAppCheckEnforcementReady(enforcementReady)) {
        return {
            ...runtimeConfig,
            appCheck: {
                enabled: false,
                isTokenAutoRefreshEnabled: true
            }
        };
    }

    const normalizedSiteKey = normalizePublicSiteKey(siteKey);
    if (!normalizedSiteKey) {
        throw new Error(
            'App Check enforcement-ready staging requires a valid ALLPLAYS_APP_CHECK_RECAPTCHA_ENTERPRISE_SITE_KEY.'
        );
    }

    return {
        ...runtimeConfig,
        appCheck: {
            enabled: true,
            recaptchaEnterpriseSiteKey: normalizedSiteKey,
            isTokenAutoRefreshEnabled: true
        }
    };
}

export function writeAppCheckRuntimeConfig(
    destinationDir,
    siteKey,
    {
        enforcementReady = false,
        firebaseConfig = primaryFirebaseRuntimeConfig,
        diamondScorebookUiEnabled = false
    } = {}
) {
    const outputPath = path.join(destinationDir, appCheckRuntimeConfigRelativePath);
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    fs.writeFileSync(
        outputPath,
        `${JSON.stringify(createAppCheckRuntimeConfig(
            siteKey,
            { enforcementReady, firebaseConfig, diamondScorebookUiEnabled }
        ), null, 2)}\n`
    );
    return outputPath;
}

function toRelativePath(rootDir, filePath) {
    return path.relative(rootDir, filePath).split(path.sep).join('/');
}

function shouldExclude(rootDir, sourcePath, entry) {
    const relativePath = toRelativePath(rootDir, sourcePath);
    const parts = relativePath.split('/').filter(Boolean);

    if (entry.name.startsWith('.') && parts[0] !== '.well-known') {
        return true;
    }

    if (parts.some((part) => excludedDirectories.has(part))) {
        return true;
    }

    if (entry.isFile()) {
        return isUnpublishableRootDevelopmentArtifact(relativePath)
            || excludedPublicClaimPaths.has(relativePath)
            || excludedFiles.has(entry.name)
            || entry.name.endsWith('.md');
    }

    return false;
}

function copyPublicRoot(rootDir, destinationDir, currentDir = rootDir) {
    for (const entry of fs.readdirSync(currentDir, { withFileTypes: true })) {
        const sourcePath = path.join(currentDir, entry.name);
        if (shouldExclude(rootDir, sourcePath, entry)) {
            continue;
        }

        const relativePath = path.relative(rootDir, sourcePath);
        const destinationPath = path.join(destinationDir, relativePath);

        if (entry.isDirectory()) {
            fs.mkdirSync(destinationPath, { recursive: true });
            copyPublicRoot(rootDir, destinationDir, sourcePath);
        } else if (entry.isFile()) {
            fs.mkdirSync(path.dirname(destinationPath), { recursive: true });
            fs.copyFileSync(sourcePath, destinationPath);
        } else if (entry.isSymbolicLink()) {
            const linkTarget = fs.readlinkSync(sourcePath);
            fs.mkdirSync(path.dirname(destinationPath), { recursive: true });
            fs.symlinkSync(linkTarget, destinationPath);
        }
    }
}

export function stagePagesBundle(
    destinationDir,
    {
        rootDir = defaultRootDir,
        appDistDir: appDistDirOverride = null,
        publishMobileAssociations = process.env.ALLPLAYS_PUBLISH_MOBILE_ASSOCIATIONS
    } = {}
) {
    if (!destinationDir) {
        throw new Error('Destination directory is required.');
    }

    const resolvedRoot = path.resolve(rootDir);
    const resolvedDestination = path.resolve(destinationDir);
    const appDistDir = appDistDirOverride
        ? path.resolve(appDistDirOverride)
        : path.join(resolvedRoot, 'apps', 'app', 'dist');
    const appDestinationDir = path.join(resolvedDestination, 'app');

    if (!fs.existsSync(appDistDir)) {
        throw new Error('Build output not found at apps/app/dist');
    }

    fs.rmSync(resolvedDestination, { recursive: true, force: true });
    fs.mkdirSync(resolvedDestination, { recursive: true });

    copyPublicRoot(resolvedRoot, resolvedDestination);
    const mobileAssociationPaths = stageMobileAssociationFiles(
        resolvedRoot,
        resolvedDestination,
        publishMobileAssociations
    );

    fs.rmSync(appDestinationDir, { recursive: true, force: true });
    fs.mkdirSync(appDestinationDir, { recursive: true });
    fs.cpSync(appDistDir, appDestinationDir, { recursive: true });
    fs.writeFileSync(path.join(resolvedDestination, '.nojekyll'), '');
    assertNoUnpublishableRootDevelopmentArtifacts(resolvedDestination, 'Staged public site');
    const diamondScorebookUiEnabled = isDiamondScorebookUiRolloutEnabled(
        process.env.ALLPLAYS_DIAMOND_SCOREBOOK_UI_ENABLED
    );
    const appCheckRuntimeConfigPath = writeAppCheckRuntimeConfig(
        resolvedDestination,
        process.env.ALLPLAYS_APP_CHECK_RECAPTCHA_ENTERPRISE_SITE_KEY,
        {
            enforcementReady: isAppCheckEnforcementReady(
                process.env.ALLPLAYS_APP_CHECK_ENFORCEMENT_READY
            ),
            firebaseConfig: resolveStagedFirebaseRuntimeConfig(
                process.env.ALLPLAYS_FIREBASE_RUNTIME_TARGET
            ),
            diamondScorebookUiEnabled
        }
    );
    const securityMeta = injectPagesSecurityMeta(resolvedDestination, {
        rootDir: resolvedRoot,
        diamondScorebookUiEnabled
    });

    const rootIndexPath = path.join(resolvedDestination, 'index.html');
    const appIndexPath = path.join(appDestinationDir, 'index.html');
    if (!fs.existsSync(rootIndexPath)) {
        throw new Error('Staged root index.html was not found.');
    }
    if (!fs.existsSync(appIndexPath)) {
        throw new Error('Staged app index.html was not found.');
    }
    const stagedRootIndexHtml = fs.readFileSync(rootIndexPath, 'utf8');
    const legacyTailwindCssPath = path.join(resolvedDestination, 'css', 'tailwind.generated.css');
    if (stagedRootIndexHtml.includes('css/tailwind.generated.css') && !fs.existsSync(legacyTailwindCssPath)) {
        throw new Error('Staged legacy Tailwind CSS was not found at css/tailwind.generated.css.');
    }

    return {
        destinationDir: resolvedDestination,
        rootIndexPath,
        appIndexPath,
        legacyTailwindCssPath,
        appCheckRuntimeConfigPath,
        mobileAssociationPaths,
        securityMeta
    };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
    const destinationDir = process.argv[2];
    const result = stagePagesBundle(destinationDir);
    console.log(`Staged legacy site root plus React app at /app/: ${result.destinationDir}`);
}
