import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const scheduleSource = readFileSync(new URL('../../apps/app/src/pages/Schedule.tsx', import.meta.url), 'utf8');

function getRefreshScheduleSource() {
    const start = scheduleSource.indexOf('  const refreshSchedule = async');
    const end = scheduleSource.indexOf('\n\n  useEffect(() => {', start);
    if (start === -1 || end === -1) {
        throw new Error('Unable to extract Schedule refreshSchedule source.');
    }
    return scheduleSource.slice(start, end);
}

describe('Schedule async operation contract', () => {
    it('loads the primary Schedule read through the shared async operation runner', () => {
        const refreshScheduleSource = getRefreshScheduleSource();

        expect(scheduleSource).toContain("import { useAsyncOperation } from '../lib/useAsyncOperation';");
        expect(scheduleSource).toContain('loading: scheduleReadLoading');
        expect(scheduleSource).toContain('error: scheduleReadError');
        expect(scheduleSource).toContain('clearError: clearScheduleReadError');
        expect(scheduleSource).toContain('run: runScheduleRead');
        expect(scheduleSource).toContain('loading: loadingPastHistory');
        expect(scheduleSource).toContain('run: runPastHistoryRead');
        expect(refreshScheduleSource).toContain('return runScheduleRead(');
        expect(refreshScheduleSource).toContain('() => loadCachedAppData(');
        expect(refreshScheduleSource).toContain('const parentScope = await parentScopePromise;');
        expect(refreshScheduleSource).toContain('return loadParentSchedule(auth.user, {');
        expect(refreshScheduleSource).toContain('...(parentScope && parentScope.isPartial !== true && parentScope.staffTeamsPartial !== true ? { parentScope } : {})');
        expect(refreshScheduleSource).toContain('{ ttlMs: scheduleCacheTtlMs, force }');
        expect(refreshScheduleSource).not.toContain('setLoading(');
    });

    it('maps Schedule load failures into typed retry copy while preserving stale data', () => {
        const refreshScheduleSource = getRefreshScheduleSource();

        expect(scheduleSource).toContain("import { toAppServiceError, type AppServiceError } from '../lib/appErrors';");
        expect(refreshScheduleSource).toContain("getScheduleLoadErrorMessage(toAppServiceError(loadError, 'Unable to load schedule.'), hasExistingSchedule)");
        expect(refreshScheduleSource).toContain("const mappedError = toAppServiceError(loadError, 'Unable to load schedule.');");
        expect(refreshScheduleSource).toContain('if (!hasExistingSchedule) {');
        expect(refreshScheduleSource).toContain("const fallback = mappedError.type === 'network'");
        expect(refreshScheduleSource).toContain('applyScheduleResult(fallback ? reconcileScope(fallback) : { children: [], events: [] });');
        expect(refreshScheduleSource).toContain('setLoadedScheduleUserId(auth.user?.uid || null);');
    });

    it('forces entry and immediate resume refresh while preserving the loading state', () => {
        expect(scheduleSource).toContain('hasStartedInitialScheduleLoadRef.current = true;\n    void refreshSchedule(true, { forceStaffDiscovery: false });');
        expect(scheduleSource).toContain('useRefreshOnResume(() => refreshSchedule(true, { forceStaffDiscovery: false }), { enabled: Boolean(auth.user?.uid), staleAfterMs: 0 });');
        expect(scheduleSource).toContain("recordFirstMeaningfulRender('schedule');");
        expect(scheduleSource).toContain('if (!hasStartedInitialScheduleLoadRef.current || scheduleReadLoading || isInitialScheduleLoad) {');
    });

    it('cancels superseded screen and initial-load timers', () => {
        const refreshScheduleSource = getRefreshScheduleSource();

        expect(refreshScheduleSource).toContain("timer.cancel({ reason: 'superseded' });");
        expect(refreshScheduleSource).toContain("initialLoadTimer?.cancel({ reason: 'superseded' });");
    });
});
