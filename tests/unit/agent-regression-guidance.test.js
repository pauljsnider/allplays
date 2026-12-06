import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const readRelative = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

const rootGuidance = readRelative('../../AGENTS.md');
const sensitiveMigrationsGuidance = [
    '../../.agents/skills/sensitive-state-migrations/SKILL.md',
    '../../.agents/skills/sensitive-state-migrations/references/backfill-and-scrub-checklist.md'
].map(readRelative).join('\n');
const imageUploadsGuidance = [
    '../../.agents/skills/image-uploads-and-retirement/SKILL.md',
    '../../.agents/skills/image-uploads-and-retirement/references/upload-invariants.md',
    '../../.agents/skills/image-uploads-and-retirement/references/tombstone-retirement.md'
].map(readRelative).join('\n');
const legacyDbSource = readRelative('../../js/db.js');
const pathAwareUploadConsumers = [
    '../../player.html',
    '../../edit-roster.html',
    '../../apps/app/src/lib/statsheetImportService.ts',
    '../../apps/app/src/lib/playerService.ts',
    '../../apps/app/src/lib/teamDetailService.ts',
    '../../apps/app/src/lib/nativeStorageUpload.ts'
].map(readRelative);
const pathAwareUploadMocks = [
    '../smoke/team-fallback-regressions.spec.js',
    '../smoke/track-statsheet-apply.spec.js',
    '../smoke/edit-roster-xss-escaping.spec.js',
    '../smoke/player-game-context.spec.js',
    '../smoke/edit-roster-bulk-ai-reset.spec.js',
    '../smoke/profile-legacy-notifications.spec.js',
    '../smoke/admin-invite-redemption.spec.js'
].map(readRelative);

describe('agent regression guidance', () => {
    it('routes high-risk domains from root AGENTS.md to canonical skills', () => {
        expect(rootGuidance).toContain('`firebase-rules-and-rollouts`');
        expect(rootGuidance).toContain('`image-uploads-and-retirement`');
        expect(rootGuidance).toContain('`provider-backed-mutations`');
        expect(rootGuidance).toContain('`sensitive-state-migrations`');
    });

    it('binds sensitive-state migrations to every reader sanitizer container', () => {
        expect(sensitiveMigrationsGuidance).toContain("reader's sanitizer/private-field constants");
        expect(sensitiveMigrationsGuidance).toContain('each flat alias, nested-object alias, and array-entry alias as the only historical private state');
        expect(sensitiveMigrationsGuidance).toContain('prove detection, private copy, and scrub each run');
    });

    it('requires local file validation before a durable upload owner is created', () => {
        expect(imageUploadsGuidance).toContain('MIME type, nonzero size, byte limit, and required metadata');
        expect(imageUploadsGuidance).toContain('before creating that durable owner');
        expect(imageUploadsGuidance).toContain('validation-before-owner and write-before-upload call-order tests');
    });

    it('requires a repository-wide image upload inventory without mandatory secondary auth', () => {
        expect(imageUploadsGuidance).toContain('search all file inputs, native camera acquisition, direct `uploadBytes`/resumable calls, and `imageStorage` imports');
        expect(imageUploadsGuidance).toContain('including certificate assets and signatures');
        expect(imageUploadsGuidance).toContain('signer images stored in shared team defaults as team-owned objects');
        expect(imageUploadsGuidance).toContain('allow every authorized team admin to replace and delete them');
        expect(imageUploadsGuidance).toContain('no production upload may hard-require its anonymous auth');
        expect(imageUploadsGuidance).toContain('Every upload helper must return both the display URL and exact cleanup path');
        expect(imageUploadsGuidance).toContain('every adapter, native wrapper, normalizer, saved-output serializer, persisted nested object, and test mock must preserve that pair');
        expect(imageUploadsGuidance).toContain('never narrow it back to a URL string, strip the path from a certificate/batch snapshot');
        expect(imageUploadsGuidance).toContain('Deploy the old/new-compatible server-only inventory producer first, deploy the revalidating superset cleanup worker before any migration invalidates previously accepted bindings, backfill every authoritative active legacy reference, and only then deploy a writer that emits new tombstones');
        expect(imageUploadsGuidance).toContain('cleanup authorization requires a nonempty canonical object key, and equality between two missing keys is never proof');
        expect(imageUploadsGuidance).toContain('current Storage metadata cannot reconstruct a generation omitted by an old path-only tombstone');
        expect(imageUploadsGuidance).toContain('compare the complete normalized writable payload—not only signers—before reporting success');
        expect(imageUploadsGuidance).toContain('must use `crypto.randomUUID` or `crypto.getRandomValues`; never fall back to `Math.random`');
        expect(imageUploadsGuidance).toContain('Every durable upload attempt token must come from `crypto.randomUUID` or `crypto.getRandomValues`');
        expect(imageUploadsGuidance).toContain('Make the worker hydrate and safely process every old and new tombstone schema it can observe');
        expect(imageUploadsGuidance).toContain('A failed read of the previous cleanup path is `unknown`');
        expect(imageUploadsGuidance).toContain('Reconcile a removal after an ambiguous write even though it has no new upload path');
        pathAwareUploadConsumers.forEach((source) => {
            expect(source).not.toMatch(/typeof\s+uploaded(?:Photo)?\s*===\s*['"]string['"]/);
        });
        expect(legacyDbSource).not.toContain('formatLegacyImageUploadResult');
        expect(legacyDbSource.match(/return \{ url: downloadURL, path \};/g)).toHaveLength(3);
        pathAwareUploadMocks.forEach((source) => {
            expect(source).toMatch(/upload(?:Team|Player|User)Photo[\s\S]*?return\s+\{\s*url:[\s\S]*?path:/);
        });
    });
});
