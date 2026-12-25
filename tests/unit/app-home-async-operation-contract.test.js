import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const homeSource = readFileSync(new URL('../../apps/app/src/pages/Home.tsx', import.meta.url), 'utf8');
const homeServiceSource = readFileSync(new URL('../../apps/app/src/lib/homeService.ts', import.meta.url), 'utf8');
const scheduleServiceSource = readFileSync(new URL('../../apps/app/src/lib/scheduleService.ts', import.meta.url), 'utf8');
const legacyDbSource = readFileSync(new URL('../../js/db.js', import.meta.url), 'utf8');

function getRefreshHomeSource() {
    const start = homeSource.indexOf('  const refreshHome = async');
    const end = homeSource.indexOf('\n\n  useEffect(() => {', start);
    if (start === -1 || end === -1) {
        throw new Error('Unable to extract Home refreshHome source.');
    }
    return homeSource.slice(start, end);
}

function getLegacyParentFeeLoaderSource() {
    const start = legacyDbSource.indexOf('export async function listParentTeamFeeRecipients');
    const end = legacyDbSource.indexOf('\n\nexport async function getTeamFeeBatch', start);
    if (start === -1 || end === -1) {
        throw new Error('Unable to extract legacy parent fee loader source.');
    }
    return legacyDbSource.slice(start, end);
}

describe('Home async operation contract', () => {
    it('runs primary and secondary Home loads through shared async operations', () => {
        const refreshHomeSource = getRefreshHomeSource();

        expect(homeSource).toContain("import { useAsyncOperation } from '../lib/useAsyncOperation';");
        expect(homeSource).toContain('const { loading, error, clearError, run: runPrimaryLoad } = useAsyncOperation();');
        expect(homeSource).toContain('const { loading: socialLoading, run: runSecondaryLoad } = useAsyncOperation();');
        expect(refreshHomeSource).toContain('const summary = await runPrimaryLoad(');
        expect(refreshHomeSource).toContain('secondaryLoadPromise = runSecondaryLoad(');
        expect(refreshHomeSource).toContain('await secondaryLoadPromise;');
        expect(refreshHomeSource).toContain('return summary;');
        expect(refreshHomeSource).toContain('getErrorMessage: (loadError)');
        expect(refreshHomeSource).toContain('getErrorMessage: (secondaryError)');
        expect(refreshHomeSource).not.toContain('finally {');
        expect(refreshHomeSource).not.toContain('setLoading(');
    });

    it('keeps Home summary, hydration, and refresh failures on the typed async path', () => {
        const refreshHomeSource = getRefreshHomeSource();

        expect(refreshHomeSource).toContain('const hasExistingHome = !preserveCurrentHome && loadedHomeDetailsUserId === user.uid;');
        expect(refreshHomeSource).toContain("const timer = startScreenMountTimer('home', {");
        expect(refreshHomeSource).toContain('const summary = await loadParentHomeSummaryBootstrap(user, {');
        expect(refreshHomeSource).toContain('onPartial: (partial) => {');
        expect(refreshHomeSource).toContain('setPreviewHomeUserId(user.uid);');
        expect(refreshHomeSource).toContain('setHome(summary.home);');
        expect(refreshHomeSource).toContain('const secondaryHome = await loadParentHomeWithSecondaryData(user, {');
        expect(refreshHomeSource).toContain('schedule: summary.schedule');
        expect(refreshHomeSource).toContain('let latestSecondaryHome = summary.home;');
        expect(refreshHomeSource).toMatch(/if \(model\.isPartial\) \{\s*(?:\/\/[^\n]*\n\s*)?if \(secondaryResultReturned\) return;\s*latestSecondaryHome = model;\s*if \(!hasExistingHome\) setHome\(model\);/);
        expect(refreshHomeSource).toContain("getErrorMessage: (loadError) => getHomeLoadErrorMessage(toAppServiceError(loadError, 'Unable to load Home.'), hasExistingHome)");
        expect(refreshHomeSource).toContain("const appError = toAppServiceError(loadError, 'Unable to load Home.');");
        expect(refreshHomeSource).toContain('setFailedHomeDetailsUserId(user.uid);');
        expect(refreshHomeSource).toContain('setHome(emptyHome());');
        expect(refreshHomeSource).toContain('setSocial(emptySocialHome());');
        expect(refreshHomeSource).toContain("getErrorMessage: (secondaryError) => getHomeSecondaryErrorMessage(toAppServiceError(secondaryError, 'Unable to refresh Home details.'))");
        expect(refreshHomeSource).toContain("const appError = toAppServiceError(secondaryError, 'Unable to refresh Home details.');");
        expect(refreshHomeSource).toContain('const socialResult = await loadSocialHome(user, targetHome)');
        expect(refreshHomeSource).toContain('let socialRequest = loadAndApplySocial(summary.home);');
        expect(refreshHomeSource.indexOf('let socialRequest = loadAndApplySocial(summary.home);'))
            .toBeLessThan(refreshHomeSource.indexOf('secondaryLoadPromise = runSecondaryLoad('));
        expect(refreshHomeSource).toContain('const socialHome = await socialForScope(secondaryHome);');
        expect(refreshHomeSource).toContain('const isCurrentHomeLoad = () => (');
        expect(refreshHomeSource).toContain('currentAuthUserIdRef.current === user.uid');
        expect(refreshHomeSource).toContain('if (!isCurrentHomeLoad()) return;');
        expect(refreshHomeSource).toContain('if (summaryResultReturned || hasExistingHome) return;');
        expect(refreshHomeSource).toContain('onRefresh: (refreshedSummary) => {');
        expect(refreshHomeSource).toContain('void refreshHome({ forceSecondary: true, preserveCurrentHome: true });');
        expect(refreshHomeSource).toContain('force: force || forceSecondary');
        expect(refreshHomeSource).toContain('requestId !== latestSocialRequestId');
        expect(refreshHomeSource).toContain('getHomeTeamScope(model) !== latestRequestedSocialScope');
        expect(refreshHomeSource).toContain('setSocial(socialResult.socialHome);');
        expect(refreshHomeSource).toContain("setSocialStatus({ tone: 'error', message: getHomeSecondaryErrorMessage(appError) });");
    });

    it('surfaces typed, retryable Home load copy for network and permission failures', () => {
        expect(homeSource).toContain("import { toAppServiceError, type AppServiceError } from '../lib/appErrors';");
        expect(homeSource).toContain("if (error.type === 'network') return 'Unable to load Home. The request failed or timed out. Try again.';");
        expect(homeSource).toContain("if (error.type === 'permission') return 'You do not have permission to load this Home data.';");
        expect(homeSource).toContain("if (error.type === 'network') return 'Unable to refresh Home. The request failed or timed out. Showing the last loaded Home. Try again.';");
        expect(homeSource).toContain("if (error.type === 'permission') return 'Unable to refresh Home because access was denied. Showing the last loaded Home.';");
        expect(homeSource).toContain('function HomeLoadErrorState({ error, onRetry, retrying }');
        expect(homeSource).toContain('aria-label="Retry loading Home"');
    });

    it('keeps secondary Home hydration partial while classifying service failures', () => {
        expect(homeServiceSource).toContain("throw toAppServiceError(error, 'Unable to load Home chat.');");
        expect(homeServiceSource).toContain("throw toAppServiceError(error, 'Unable to load Home fees.');");
        expect(homeServiceSource).toContain("logger.warn('Schedule hydration failed.', { error: appError });");
        expect(homeServiceSource).toContain("logger.warn('Chat inbox failed.', { error: appError });");
        expect(homeServiceSource).toContain("logger.warn('Fees failed.', { error: appError });");
        expect(homeServiceSource).toContain("const failedSlice = results.find((result) => result.status === 'rejected');");
        expect(homeServiceSource).toContain('throw failedSlice.reason;');
        expect(homeServiceSource).toMatch(/onPartial\?\.\(buildParentHomeModel\(\{\s*\.\.\.partialState,[^}]*\bisPartial:\s*true\s*\}\)\);/);
    });

    it('treats schedule and callable fee loader failures as real secondary failures', () => {
        const parentFeeLoaderSource = getLegacyParentFeeLoaderSource();

        expect(scheduleServiceSource).toContain('const results = await Promise.allSettled([');
        expect(scheduleServiceSource).toContain("if (rsvpsResult.status === 'rejected' && (!includeOptionalDetails || results.every((result) => result.status === 'rejected'))) {");
        expect(scheduleServiceSource).toContain('throw (rsvpsResult as PromiseRejectedResult).reason;');
        expect(parentFeeLoaderSource).toContain("httpsCallable(functions, 'listParentTeamFeeRecipients')");
        expect(parentFeeLoaderSource).toContain('const result = await callable({});');
        expect(parentFeeLoaderSource).toContain("throw new Error('Parent team fees response is invalid.');");
        expect(parentFeeLoaderSource).not.toContain('Promise.allSettled');
    });
});
