import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const rootAgents = readFileSync(new URL('../../AGENTS.md', import.meta.url), 'utf8');
const sensitiveMigrationSkill = readFileSync(
    new URL('../../.agents/skills/allplays-sensitive-state-migration/SKILL.md', import.meta.url),
    'utf8'
);
const imageUploadsSkill = readFileSync(
    new URL('../../.agents/skills/allplays-image-uploads/SKILL.md', import.meta.url),
    'utf8'
);
const legacyDbSource = readFileSync(new URL('../../js/db.js', import.meta.url), 'utf8');
const pathAwareUploadConsumers = [
    '../../player.html',
    '../../edit-roster.html',
    '../../apps/app/src/lib/statsheetImportService.ts',
    '../../apps/app/src/lib/playerService.ts',
    '../../apps/app/src/lib/teamDetailService.ts',
    '../../apps/app/src/lib/nativeStorageUpload.ts'
].map((path) => readFileSync(new URL(path, import.meta.url), 'utf8'));
const pathAwareUploadMocks = [
    '../smoke/team-fallback-regressions.spec.js',
    '../smoke/track-statsheet-apply.spec.js',
    '../smoke/edit-roster-xss-escaping.spec.js',
    '../smoke/player-game-context.spec.js',
    '../smoke/edit-roster-bulk-ai-reset.spec.js',
    '../smoke/profile-legacy-notifications.spec.js',
    '../smoke/admin-invite-redemption.spec.js'
].map((path) => readFileSync(new URL(path, import.meta.url), 'utf8'));

describe('agent regression guidance', () => {
    it('requires verification beyond focused tests and mocks', () => {
        const skill = readFileSync(new URL('../../.agents/skills/allplays-verify-change/SKILL.md', import.meta.url), 'utf8');
        expect(skill).toContain('Wait for the exact destination route or a destination-only marker before checking text shared with the outgoing page. Keep both denial and destination assertions.');
        expect(skill).toContain('through adapters to the final saved data');
        expect(skill).toContain('trace the real writer and seed required related records');
        expect(skill).toContain('Publish to A, save a draft for B without publishing, then republish');
        expect(skill).toContain('Before and after republishing, check draft, live and historical results separately with and without recipient filters');
        expect(skill).toContain('Keep the assertions and test missing records separately');
        expect(skill).toContain('check supported legacy formats before treating an omission as invalid');
        expect(skill).toContain('a fully populated valid list saves at the limit and fails with one extra item');
        expect(skill).toContain('Use the emulator when rules enforce the limit');
        expect(skill).toContain("each new regression's name in the normal suite output");
    });

    it('binds sensitive-state migrations to every reader sanitizer container', () => {
        expect(rootAgents).toContain('`allplays-sensitive-state-migration`');
        expect(sensitiveMigrationSkill).toContain("reader's sanitizer/private-field constants");
        expect(sensitiveMigrationSkill).toContain('each flat alias, nested-object alias, and array-entry alias as the only historical private state');
        expect(sensitiveMigrationSkill).toContain('prove detection, private copy, and scrub each run');
    });

    it('requires local file validation before a durable upload owner is created', () => {
        expect(rootAgents).toContain('`allplays-image-uploads`');
        expect(imageUploadsSkill).toContain('MIME type, nonzero size, byte limit, and required metadata');
        expect(imageUploadsSkill).toContain('before creating that durable owner');
        expect(imageUploadsSkill).toContain('validation-before-owner and write-before-upload call-order tests');
    });

    it('requires a repository-wide image upload inventory without mandatory secondary auth', () => {
        expect(imageUploadsSkill).toContain('search all file inputs, native camera acquisition, direct `uploadBytes`/resumable calls, and `imageStorage` imports');
        expect(imageUploadsSkill).toContain('including certificate assets and signatures');
        expect(imageUploadsSkill).toContain('signer images stored in shared team defaults as team-owned objects');
        expect(imageUploadsSkill).toContain('allow every authorized team admin to replace and delete them');
        expect(imageUploadsSkill).toContain('no production upload may hard-require its anonymous auth');
        expect(imageUploadsSkill).toContain('Every upload helper must return both the display URL and exact cleanup path');
        expect(imageUploadsSkill).toContain('every adapter, native wrapper, normalizer, saved-output serializer, persisted nested object, and test mock must preserve that pair');
        expect(imageUploadsSkill).toContain('never narrow it back to a URL string, strip the path from a certificate/batch snapshot');
        expect(imageUploadsSkill).toContain('Deploy the old/new-compatible server-only inventory producer first, deploy the revalidating superset cleanup worker before any migration invalidates previously accepted bindings, backfill every authoritative active legacy reference, and only then deploy a writer that emits new tombstones');
        expect(imageUploadsSkill).toContain('cleanup authorization requires a nonempty canonical object key, and equality between two missing keys is never proof');
        expect(imageUploadsSkill).toContain('Current Storage metadata cannot reconstruct a generation omitted by an old path-only tombstone');
        expect(imageUploadsSkill).toContain('compare the complete normalized writable payload—not only signers—before reporting success');
        expect(imageUploadsSkill).toContain('must use `crypto.randomUUID` or `crypto.getRandomValues`; never fall back to `Math.random`');
        expect(imageUploadsSkill).toContain('Every durable upload attempt token and certificate upload nonce must use `crypto.randomUUID` or `crypto.getRandomValues`');
        expect(imageUploadsSkill).toContain('Make the worker hydrate and safely process every old and new tombstone schema it can observe');
        expect(imageUploadsSkill).toContain('A failed read of the previous cleanup path is `unknown`');
        expect(imageUploadsSkill).toContain('Reconcile a removal after an ambiguous write even though it has no new upload path');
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
