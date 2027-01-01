import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const drillsHtml = readFileSync(path.resolve(process.cwd(), 'drills.html'), 'utf8');

describe('drills planning access control', () => {
    it('allows read-only users to stay on drills planning after passing access checks', () => {
        expect(drillsHtml).toContain("if (!access.hasAccess) { location.href = access.exitUrl; return; }");
        expect(drillsHtml).not.toContain("if (state.accessLevel !== 'full') { location.href = access.exitUrl; return; }");
    });

    it('guards team planning save paths behind full access', () => {
        expect(drillsHtml).toContain("if (!requireFullPlanningAccess('Saving practice plans')) return;");
        expect(drillsHtml).toContain("if (!requireFullPlanningAccess('Saving home packets')) return;");
        expect(drillsHtml).toContain("if (!requireFullPlanningAccess('Home packets')) return;");
    });

    it('persists the session-date reminder timestamp when saving legacy home packets', () => {
        const start = drillsHtml.indexOf('function buildHomePacketPayload(');
        const end = drillsHtml.indexOf('function confirmHomePacketSave(', start);
        const buildPayload = new Function('document', 'state', 'normalizeHomePacketBlocks',
            `${drillsHtml.slice(start, end)} return buildHomePacketPayload;`)(
            { getElementById: () => ({ value: '2026-09-01' }) },
            { homePacketBlocks: [{ duration: 5 }] },
            blocks => blocks
        );
        const draftDate = new Date('2026-09-02');
        expect(buildPayload(draftDate).homePacketReminderDueAt).toBe(draftDate);
        expect(buildPayload().homePacketReminderDueAt).toEqual(new Date('2026-09-01'));
        expect(drillsHtml).toContain('Object.assign(data, buildHomePacketPayload(data.date));');
        expect(drillsHtml).toContain('const payload = buildHomePacketPayload();');
    });

    it('hides admin-only controls for read-only users', () => {
        expect(drillsHtml).toContain("document.getElementById('btn-new-drill').classList.add('hidden');");
        expect(drillsHtml).toContain("document.getElementById('session-meta-bar').classList.add('hidden');");
    });

    it('passes the active team id into drill diagram uploads', () => {
        expect(drillsHtml).toContain("uploadDrillDiagram(state.teamId, drillId, file, { returnUpload: true })");
        expect(drillsHtml).not.toContain("uploadDrillDiagram(state.currentTeamId, drillId, file)");
    });

    it('reuses a newly created drill on retry and cleans up unreferenced diagram uploads', () => {
        expect(drillsHtml).toContain("document.getElementById('form-drill-id').value = drillId;");
        expect(drillsHtml).toContain('newlyUploadedDiagrams.push({ path: upload.path, storage: upload.storage });');
        expect(drillsHtml).toContain('if (!uploadedDiagramsPersisted)');
        expect(drillsHtml).toContain('await deleteUploadedMediaObjects(newlyUploadedDiagrams).catch(() => undefined);');
    });
});
