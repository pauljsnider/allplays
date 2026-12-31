import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { createMockUserToken } from '@firebase/util';
import { collection, getDocsFromServer } from 'firebase/firestore';
import { normalizeStatTrackerConfig } from '../../js/stat-leaderboards.js';
import { PLAYER_STAT_CONFIG_ERROR as configError, validatePlayerStatConfig as validate } from '../../js/player-stat-config-validation.js';
import { getStatConfigPresetById, getStatConfigPresetOptions } from '../../js/stat-config-presets.js';
import { isRetryableReadTransportError, raceFirstSuccessfulRead } from '../../js/hedged-read.js';
import { hasFullTeamAccess } from '../../js/team-access.js';

export const projectId = 'demo-allplays-classic-contract';
export const configPath = 'teams/team-1/statTrackerConfigs';
const path = `/v1/projects/${projectId}/databases/(default)/documents/${configPath}`;
export const createUrl = 'https://firestore.googleapis.com' + path;

export function emulatorPort(address) {
    const port = Number(/^127\.0\.0\.1:([1-9]\d{0,4})$/.exec(address)?.[1]);
    if (!port || port > 65535) throw new Error('Set FIRESTORE_EMULATOR_HOST=127.0.0.1:<port> for this demo-only contract.');
    return port;
}

export async function freshConfigs(db) {
    const snapshot = await getDocsFromServer(collection(db, configPath));
    if (snapshot.metadata?.fromCache !== false || snapshot.metadata?.hasPendingWrites !== false) throw new Error('Expected fresh settings');
    return Object.fromEntries(snapshot.docs.map(item => [item.id, item.data()]));
}

// Local transport only. Do not install a global fetch override or retain request headers.
export function loopback(address, user = { uid: 'owner', emailVerified: true }) {
    const target = `http://127.0.0.1:${emulatorPort(address)}${path}`;
    const token = user && createMockUserToken({ sub: user.uid, email: user.email, email_verified: user.emailVerified }, projectId);
    const calls = [];
    return {
        token, calls,
        async fetch(url, { method = 'GET', headers, body, cache }) {
            const suffix = url.slice(createUrl.length);
            const params = new URL(url).searchParams;
            const masks = params.getAll('updateMask.fieldPaths');
            const fields = body && JSON.parse(body).fields;
            const allowed = method === 'POST' && !suffix ||
                method === 'GET' && cache === 'no-store' && /^\?pageSize=100(&pageToken=[\w%+.-]+)?$/.test(suffix) ||
                method === 'PATCH' && suffix.startsWith('/A%20B?') && params.size === masks.length &&
                    masks.length && JSON.stringify(masks) === JSON.stringify(Object.keys(fields || {}));
            if (!url.startsWith(createUrl) || !allowed) throw new Error('Unexpected destination');
            if (headers?.Authorization !== 'Bearer ' + token) throw new Error('Unexpected identity');
            const call = { fields, masks, method };
            calls.push(call);
            const response = await fetch(target + suffix, {
                method, headers: { Authorization: headers.Authorization, 'Content-Type': 'application/json' },
                body, redirect: 'error', signal: AbortSignal.timeout(4000)
            });
            call.status = response.status;
            return response;
        }
    };
}

export function nativeCreate(bridge, createConfig) {
    return appSettings({ bridge, createConfig }).create;
}

// The rules job installs root dependencies only. Keep actual editor, typed adapter,
// read pager, service and model code, with transport and roster inputs supplied locally.
export function appSettings({ bridge, createConfig, updateConfig, getConfigs, getDocs, team = { ownerId: 'owner' } }) {
    const lib = file => readFileSync('apps/app/src/lib/' + file + '.ts', 'utf8');
    const adapter = lib('adapters/legacyTeamDetail');
    const wrappers = ['createConfig', 'updateConfig', 'getConfigs'].map(key => {
        const line = adapter.split('\n').find(line => line.startsWith('export const ' + key + ' ='));
        if (!line?.includes("callLegacyDb('" + key + "', args)")) throw Error('Unexpected adapter: ' + key);
        return line;
    });
    const source = readFileSync('apps/app/src/lib/teamDetailService.ts', 'utf8');
    function section(start, end, sourceText = source) {
        const from = sourceText.indexOf(start);
        const to = sourceText.indexOf(end);
        if (from < 0 || from >= to || from !== sourceText.lastIndexOf(start) || to !== sourceText.lastIndexOf(end)) {
            throw new Error('Unexpected service boundary: ' + start);
        }
        return sourceText.slice(from, to);
    }
    const code = stripTypeScriptTypes([
        section('function callLegacyDb(', 'function callLegacyFirebase(', adapter),
        ...wrappers,
        lib('adapters/legacyStatConfig').replace(/^import [^;]+;/gm, ''),
        lib('statTrackerConfigEditor').replace(/^import [^;]+;/gm, ''),
        lib('nativeFirestoreListPager'),
        lib('scheduleTrackerInventory').replace(/^import .*$/gm, ''),
        section('function decodeFirestoreValue(', 'function decodeReplayTimestamp(', lib('firestore/mappers')),
        section('function withTimeout<', 'function cacheTeamDetailBaseSnapshot('),
        section('function getFirestoreBaseUrl(', 'function decodeFirestoreValue('),
        section('function decodeFirestoreDocument(', 'async function nativeRunQuery('),
        section('function cleanString(', 'function normalizeTeamZip('),
        section('async function readWithNativeFallback<', 'async function loadTeamDocument('),
        section('function configDocumentId(', 'async function loadTeamTrackingItems('),
        section('function buildTeamStatTrackerConfigs(', 'function isUpcomingAssignedGame('),
        section('export async function createStatTrackerConfigForApp(', 'export function buildAdminAcceptInviteUrl(')
    ].join('\n').replace(/^export /gm, ''));
    const bindings = {
        legacyDb: { createConfig, updateConfig, getConfigs }, hasFullTeamAccess, configError, validate,
        legacyNormalizeStatTrackerConfig: normalizeStatTrackerConfig,
        legacyGetStatConfigPresetById: getStatConfigPresetById, legacyGetStatConfigPresetOptions: getStatConfigPresetOptions,
        raceFirstSuccessfulRead, isRetryableReadTransportError, restReadHedgeDelayMs: 750,
        fetch: bridge?.fetch ?? (() => { throw Error('Unexpected request'); }),
        db: {}, query: value => value, collection: (_, path) => path,
        getDocs: getDocs ?? (() => { throw Error('SDK unavailable'); }),
        loadTeamDetailBaseSnapshot: async () => ({ team }), configGenerations: new Map(),
        invalidateTeamDetailBaseSnapshotCache() {}, logger: { warn() {} },
        window: { setTimeout, clearTimeout }, primaryDataTimeoutMs: 5000, isNativeAppRuntime: () => Boolean(bridge),
        firebaseAuth: { app: { options: { projectId } } }, getNativeAuthIdToken: async () => bridge.token,
        getPrimaryAppCheckHeaders: headers => headers, shouldDedupNativeRestRequest: () => false
    };
    return new Function(...Object.keys(bindings), code + `
        return {
            create: createStatTrackerConfigForApp, update: updateStatTrackerConfigForApp,
            direct(update, payload) {
                return update ? nativePatchDocument('teams/team-1/statTrackerConfigs/A%20B', payload)
                    : nativeCreateDocument('teams/team-1/statTrackerConfigs', payload);
            },
            draft: createStatTrackerConfigDraft, preset: createStatTrackerConfigDraftFromPreset,
            async read(id) { return buildTeamStatTrackerConfigs(await loadTeamConfigs('team-1', id), []).items; },
            payload(draft) {
                const result = validateStatTrackerConfigDraft(draft);
                if (!result.valid) throw Error(result.errors.join(' '));
                return buildStatTrackerConfigPayload(draft);
            }
        };
    `)(...Object.values(bindings));
}
