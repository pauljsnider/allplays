import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const primaryRestCallers = [
    '../../apps/app/src/lib/accountDeletionService.ts',
    '../../apps/app/src/lib/authService.ts',
    '../../apps/app/src/lib/chatService.ts',
    '../../apps/app/src/lib/nativeCallable.ts',
    '../../apps/app/src/lib/nativeCoachesOnlyGameNotes.ts',
    '../../apps/app/src/lib/nativeFirestoreMutation.ts',
    '../../apps/app/src/lib/nativeStorageUpload.ts',
    '../../apps/app/src/lib/notificationInboxService.ts',
    '../../apps/app/src/lib/parentPacketTransport.ts',
    '../../apps/app/src/lib/profileService.ts',
    '../../apps/app/src/lib/scheduleService.ts',
    '../../apps/app/src/lib/socialService.ts',
    '../../apps/app/src/lib/teamDetailService.ts',
    '../../js/classic-practice-attendance.js',
    '../../js/dashboard-team-load.js',
    '../../js/db.js',
    '../../js/schedule-notifications.js',
    '../../js/telemetry.js',
    '../../js/utils.js'
];
const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const functionsSource = readFileSync(new URL('../../functions/index.js', import.meta.url), 'utf8');

function listSourceFiles(directory) {
    return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
        const entryPath = path.join(directory, entry.name);
        if (entry.isDirectory()) {
            if (entry.name === 'vendor') return [];
            return listSourceFiles(entryPath);
        }
        return /\.(js|ts|tsx)$/.test(entry.name) && !/\.test\.[^.]+$/.test(entry.name)
            ? [entryPath]
            : [];
    });
}

describe('raw Firebase REST App Check coverage', () => {
    it('keeps an exhaustive inventory of direct Firebase REST fetch callers', () => {
        const markers = /identitytoolkit\.googleapis\.com|securetoken\.googleapis\.com|firestore\.googleapis\.com|firebasestorage\.googleapis\.com|cloudfunctions\.net/;
        const inventoriedCallers = [
            ...listSourceFiles(path.join(repoRoot, 'js')),
            ...listSourceFiles(path.join(repoRoot, 'apps', 'app', 'src'))
        ]
            .filter((filePath) => {
                const source = readFileSync(filePath, 'utf8');
                return source.includes('fetch(') && markers.test(source);
            })
            .map((filePath) => path.relative(repoRoot, filePath).split(path.sep).join('/'))
            .sort();

        expect(inventoriedCallers).toEqual([
            'apps/app/src/lib/accountDeletionService.ts',
            'apps/app/src/lib/adapters/checkedPracticeWire.ts',
            'apps/app/src/lib/authService.ts',
            'apps/app/src/lib/chatService.ts',
            'apps/app/src/lib/nativeCoachesOnlyGameNotes.ts',
            'apps/app/src/lib/nativeFirestoreMutation.ts',
            'apps/app/src/lib/nativeStorageUpload.ts',
            'apps/app/src/lib/notificationInboxService.ts',
            'apps/app/src/lib/parentPacketTransport.ts',
            'apps/app/src/lib/profileService.ts',
            'apps/app/src/lib/scheduleService.ts',
            'apps/app/src/lib/socialService.ts',
            'apps/app/src/lib/teamDetailService.ts',
            'js/classic-practice-attendance.js',
            'js/dashboard-team-load.js',
            'js/db.js',
            'js/schedule-notifications.js',
            'js/telemetry.js',
            'js/utils.js'
        ]);
    });

    it.each(primaryRestCallers)('attaches through the primary-project URL guard in %s', (relativePath) => {
        const source = readFileSync(new URL(relativePath, import.meta.url), 'utf8');

        expect(source).toContain('getPrimaryAppCheckHeaders');
        expect(source).toMatch(/getPrimaryAppCheckHeaders\([\s\S]*?(requestUrl|endpoint)/);
    });

    it('uses the checked primary-project headers for attendance reads on the original request lifetime', () => {
        const source = readFileSync(new URL('../../apps/app/src/lib/adapters/checkedPracticeWire.ts', import.meta.url), 'utf8');

        expect(source).toContain("from './legacyFirebaseAppCheck'");
        expect(source).toMatch(/const headers = await step\(\(\) => getGuardedPrimaryAppCheckHeaders\(\{[\s\S]*?\}, target, check\)\)/);
        expect(source).toMatch(/fetch\(target, \{[^}]*headers, signal: op\.signal/);
    });

    it('uses guarded primary headers on the one conditional practice POST without the display signal', () => {
        const source = readFileSync(new URL('../../apps/app/src/lib/adapters/checkedPracticeWire.ts', import.meta.url), 'utf8');
        const commit = source.slice(source.indexOf('async function commit('), source.indexOf('return { exact, all, commit'));
        expect(commit).toContain("const target = url + ':commit'");
        expect(commit).toContain('currentDocument: { updateTime: version }');
        expect(commit).toMatch(/getGuardedPrimaryAppCheckHeaders\(\{[\s\S]*?\}, target, check\)/);
        expect(commit).toMatch(/check\(\);\s*validateToken\(credential\);\s*markDispatched\(\);/);
        expect(commit.match(/fetch\(target, \{/g)).toHaveLength(1);
        expect(commit).toMatch(/fetch\(target, \{ method: 'POST', body, headers, cache: 'no-store', redirect: 'error' \}/);
    });

    it('keeps web profile uploads on the independent image client without using it for native REST', () => {
        const source = readFileSync(
            new URL('../../apps/app/src/lib/profilePhotoService.ts', import.meta.url),
            'utf8'
        );

        expect(source).not.toContain('getPrimaryAppCheckHeaders');
        expect(source).toContain('uploadUserPhoto');
        expect(source).toContain('uploadNativeUserProfilePhoto');
        expect(source).not.toContain('window.localStorage');
        expect(source).not.toContain('refresh_token');
    });

    it('allows App Check through CORS on raw functions that receive attested browser requests', () => {
        const appCheckCorsHeader = "res.set('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Firebase-AppCheck');";

        expect(functionsSource).toContain(appCheckCorsHeader);
        expect(functionsSource).toContain("allowedHeaders = 'Authorization, Content-Type, X-Firebase-AppCheck'");
        expect(functionsSource).toContain("'Content-Type, X-Firebase-AppCheck'");
    });
});
