// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { captureAppTelemetryEvent, ensureTelemetryPipeline } from './telemetry';

vi.mock('@legacy/firebase-app-check-rest.js?v=2', () => ({
  getPrimaryAppCheckHeaders: vi.fn((headers: HeadersInit) => Promise.resolve(headers)),
}));

it('keeps the React bridge on the real first-party singleton across opt-out and opt-in', async () => {
  const endpoint = 'https://example.test/collections';
  const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response('{}'));
  vi.stubGlobal('fetch', fetchMock);
  const captureWindow = window as typeof window & { ALLPLAYS_TELEMETRY_ENDPOINT?: string };
  captureWindow.ALLPLAYS_TELEMETRY_ENDPOINT = endpoint;
  window.history.replaceState({}, '', '/?telemetry=1');
  try {
    const api = await ensureTelemetryPipeline() as Awaited<ReturnType<typeof ensureTelemetryPipeline>> & {
      optOut(): void;
      optIn(): void;
    };
    expect(api).toBe(window.AllPlaysTelemetry);
    await api.flush?.();
    fetchMock.mockClear();
    captureAppTelemetryEvent('workflow_before');
    await Promise.resolve();
    api.optOut();
    api.optIn();
    captureAppTelemetryEvent('workflow_after', { teamId: 'synthetic-team' });
    await Promise.resolve();
    await api.flush?.();

    const [, options] = fetchMock.mock.calls[fetchMock.mock.calls.length - 1] ?? [];
    const body = JSON.parse(String(options?.body));
    expect(body.events.map((event: { name: string }) => event.name)).toContain('workflow_after');
    expect(body.events.map((event: { name: string }) => event.name)).not.toContain('workflow_before');
    expect(body.events.find((event: { name: string }) => event.name === 'workflow_after').properties.teamId).toBe('[id]');
    expect(JSON.stringify(body)).not.toContain(localStorage.getItem('allplays.analytics.revision'));
    expect(window).not.toHaveProperty('AllPlaysAnalytics');
  } finally {
    delete captureWindow.ALLPLAYS_TELEMETRY_ENDPOINT;
    localStorage.clear();
    vi.unstubAllGlobals();
  }
});
