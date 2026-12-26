// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { InviteResultCard } from './shared';

vi.mock('@capacitor/core', () => ({
  Capacitor: {
    isNativePlatform: () => false,
    isPluginAvailable: () => false
  }
}));
vi.mock('@capacitor/browser', () => ({ Browser: { open: vi.fn() } }));
vi.mock('@capacitor/app-launcher', () => ({ AppLauncher: { openUrl: vi.fn() } }));
vi.mock('@capacitor/share', () => ({ Share: { share: vi.fn(), canShare: vi.fn() } }));
vi.mock('@capacitor/filesystem', () => ({
  Directory: { Cache: 'CACHE' },
  Encoding: { UTF8: 'utf8' },
  Filesystem: { writeFile: vi.fn() }
}));
vi.mock('lucide-react', () => {
  const Icon = () => null;
  return {
    AlertCircle: Icon,
    CheckCircle2: Icon,
    Copy: Icon,
    Link2: Icon,
    Loader2: Icon,
    RefreshCw: Icon,
    Share2: Icon
  };
});

describe('InviteResultCard real sharePublicUrl fallback (#5141)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(navigator, 'share', { configurable: true, value: undefined });
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: vi.fn().mockRejectedValue(Object.assign(new Error('Write permission denied.'), { name: 'NotAllowedError' }))
      }
    });
    document.execCommand = vi.fn(() => true);
  });

  afterEach(() => cleanup());

  it('reports Invite link copied when Share invite falls back to textarea copy under restricted Clipboard API', async () => {
    const onStatus = vi.fn();

    render(
      <InviteResultCard
        code="TEST1234"
        inviteUrl="https://example.invalid/share-test"
        shareTitle="ALL PLAYS invite"
        shareText="Join ALL PLAYS"
        onStatus={onStatus}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Share invite' }));

    await waitFor(() => expect(onStatus).toHaveBeenCalledWith('Invite link copied.'));
    expect(document.execCommand).toHaveBeenCalledWith('copy');
  });

  it('reports Unable to share invite only when both Clipboard API and textarea copy fail', async () => {
    const onStatus = vi.fn();
    document.execCommand = vi.fn(() => false);

    render(
      <InviteResultCard
        code="TEST1234"
        inviteUrl="https://example.invalid/share-test"
        shareTitle="ALL PLAYS invite"
        shareText="Join ALL PLAYS"
        onStatus={onStatus}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Share invite' }));

    await waitFor(() => expect(onStatus).toHaveBeenCalledWith('Unable to share invite.'));
  });
});
