import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const capacitorMocks = vi.hoisted(() => ({
  isNativePlatform: vi.fn(() => false),
  isPluginAvailable: vi.fn(() => false)
}));
const filesystemMocks = vi.hoisted(() => ({ writeFile: vi.fn() }));
const shareMocks = vi.hoisted(() => ({ canShare: vi.fn(), share: vi.fn() }));

vi.mock('@capacitor/core', () => ({ Capacitor: capacitorMocks }));
vi.mock('@capacitor/filesystem', () => ({
  Directory: { Cache: 'CACHE' },
  Encoding: { UTF8: 'utf8' },
  Filesystem: filesystemMocks
}));
vi.mock('@capacitor/share', () => ({ Share: shareMocks }));
vi.mock('@capacitor/app-launcher', () => ({ AppLauncher: { openUrl: vi.fn() } }));
vi.mock('@capacitor/browser', () => ({ Browser: { open: vi.fn() } }));

import { copyPublicText, exportCsvFile, sharePublicUrl } from './publicActions';

describe('public CSV export', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    capacitorMocks.isNativePlatform.mockReturnValue(false);
    capacitorMocks.isPluginAvailable.mockReturnValue(false);
  });

  it('downloads CSV on web with a sanitized filename', async () => {
    const click = vi.fn();
    const remove = vi.fn();
    const originalCreateElement = document.createElement.bind(document);
    const createdLinks: HTMLAnchorElement[] = [];
    vi.spyOn(document, 'createElement').mockImplementation((tagName: string) => {
      if (tagName === 'a') {
        const createdLink = originalCreateElement('a');
        createdLink.click = click;
        createdLink.remove = remove;
        createdLinks.push(createdLink);
        return createdLink;
      }
      return originalCreateElement(tagName);
    });
    const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:stats');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);

    await expect(exportCsvFile('Fall 2026 / Stats', '"h"\r\n"0"\r\n')).resolves.toBe('downloaded');

    expect(createObjectURL).toHaveBeenCalledWith(expect.objectContaining({ type: 'text/csv;charset=utf-8' }));
    expect(createdLinks[0]?.download).toBe('Fall-2026-Stats.csv');
    expect(click).toHaveBeenCalledOnce();
    expect(remove).toHaveBeenCalledOnce();
  });

  it('writes and shares the exact CSV on native', async () => {
    capacitorMocks.isNativePlatform.mockReturnValue(true);
    capacitorMocks.isPluginAvailable.mockReturnValue(true);
    shareMocks.canShare.mockResolvedValue({ value: true });
    filesystemMocks.writeFile.mockResolvedValue({ uri: 'cache://stats.csv' });

    await expect(exportCsvFile('diamond.csv', '"h","h__coverage"\r\n"","not_collected"\r\n')).resolves.toBe('shared');

    expect(filesystemMocks.writeFile).toHaveBeenCalledWith(
      expect.objectContaining({
        path: expect.stringMatching(/^stats-exports\/\d+-diamond\.csv$/),
        data: '"h","h__coverage"\r\n"","not_collected"\r\n',
        directory: 'CACHE',
        encoding: 'utf8',
        recursive: true
      })
    );
    expect(shareMocks.share).toHaveBeenCalledWith(expect.objectContaining({ files: ['cache://stats.csv'] }));
  });

  it('rejects empty CSV and unavailable native sharing', async () => {
    await expect(exportCsvFile('stats.csv', '   ')).rejects.toThrow(/empty/i);

    capacitorMocks.isNativePlatform.mockReturnValue(true);
    capacitorMocks.isPluginAvailable.mockReturnValue(true);
    shareMocks.canShare.mockResolvedValue({ value: false });
    await expect(exportCsvFile('stats.csv', '"h"\r\n')).rejects.toThrow(/not available/i);
    expect(filesystemMocks.writeFile).not.toHaveBeenCalled();
  });
});

describe('public share and copy attempts', () => {
  const input = { title: 'Details', text: 'Résumé 🥎', url: 'https://example.invalid/report' };
  const expected = { ...input, text: input.text + '\n' + input.url };

  beforeEach(() => {
    vi.resetAllMocks();
    capacitorMocks.isNativePlatform.mockReturnValue(false);
    capacitorMocks.isPluginAvailable.mockReturnValue(false);
    vi.spyOn(globalThis, 'navigator', 'get').mockReturnValue({} as Navigator);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.querySelectorAll('textarea').forEach((node) => node.remove());
  });

  function endpoints(share?: ReturnType<typeof vi.fn>, writeText?: ReturnType<typeof vi.fn>, execCommand?: ReturnType<typeof vi.fn>) {
    vi.mocked(vi.spyOn(globalThis, 'navigator', 'get')).mockReturnValue({
      share, clipboard: writeText ? { writeText } : undefined
    } as unknown as Navigator);
    Object.defineProperty(document, 'execCommand', { configurable: true, value: execCommand });
  }

  afterEach(() => { Reflect.deleteProperty(document, 'execCommand'); });

  it('keeps exact web and native fields, including for the missing-native-plugin path', async () => {
    const web = vi.fn().mockResolvedValue(undefined);
    endpoints(web);
    capacitorMocks.isNativePlatform.mockReturnValue(true);
    await expect(sharePublicUrl(input)).resolves.toBe('shared');
    expect(web.mock.calls).toEqual([[expected]]);
    capacitorMocks.isPluginAvailable.mockReturnValue(true);
    await expect(sharePublicUrl(input, { isCurrent: () => true })).resolves.toBe('shared');
    expect(shareMocks.share.mock.calls).toEqual([[{ ...expected, dialogTitle: input.title }]]);
  });

  it.each([
    ['AbortError', 'cancelled'], ['Share canceled', 'failed'], ['Offline', 'failed']
  ])('does not copy on native rejection %s', async (message, result) => {
    const web = vi.fn();
    const write = vi.fn();
    endpoints(web, write);
    capacitorMocks.isNativePlatform.mockReturnValue(true);
    capacitorMocks.isPluginAvailable.mockReturnValue(true);
    shareMocks.share.mockRejectedValueOnce(message === 'AbortError' ? new DOMException('', message) : new Error(message));
    await expect(sharePublicUrl(input)).resolves.toBe(result);
    expect(web).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });

  it('suppresses retired native/web dispatch and leaves independent callers alone', async () => {
    const web = vi.fn().mockRejectedValue(new Error('offline'));
    const write = vi.fn();
    endpoints(web, write);
    const retired = { isCurrent: () => false };
    capacitorMocks.isNativePlatform.mockReturnValue(true);
    capacitorMocks.isPluginAvailable.mockReturnValue(true);
    await expect(sharePublicUrl(input, retired)).resolves.toBe('cancelled');
    expect(shareMocks.share).not.toHaveBeenCalled();
    capacitorMocks.isPluginAvailable.mockReturnValue(false);
    await expect(sharePublicUrl(input, retired)).resolves.toBe('cancelled');
    expect(web).not.toHaveBeenCalled();
    await expect(copyPublicText(input.text, retired)).resolves.toBe('failed');
    expect(write).not.toHaveBeenCalled();

    await expect(Promise.all([
      sharePublicUrl(expected), sharePublicUrl({ ...input, clipboardText: 'Exact override' }), copyPublicText('Direct')
    ])).resolves.toEqual(['copied', 'copied', 'copied']);
    expect(write.mock.calls.map(([value]) => value)).toEqual(['Direct', expected.text, 'Exact override']);
    await expect(copyPublicText('')).resolves.toBe('failed');
    await expect(sharePublicUrl({ title: '', text: '' })).resolves.toBe('failed');
    expect(write).toHaveBeenCalledTimes(3);
  });

  it('keeps web AbortError quiet and stops before Clipboard after retirement', async () => {
    let current = true;
    const web = vi.fn().mockRejectedValueOnce(new DOMException('', 'AbortError')).mockImplementationOnce(() => {
      current = false;
      throw new Error('offline');
    });
    const write = vi.fn();
    endpoints(web, write);
    await expect(sharePublicUrl(input)).resolves.toBe('cancelled');
    await expect(sharePublicUrl(input, { isCurrent: () => current })).resolves.toBe('cancelled');
    expect(write).not.toHaveBeenCalled();
  });

  it.each(['true', 'false', 'absent', 'throw', 'focus throws', 'select throws', 'retired by focus'])(
    'removes the real fallback textarea when copy is %s and allows retry',
    async (mode) => {
      let current = true;
      const copy = vi.fn(() => {
        const textarea = document.activeElement as HTMLTextAreaElement;
        expect(textarea.tagName).toBe('TEXTAREA');
        expect(textarea.value).toBe(expected.text);
        expect([textarea.selectionStart, textarea.selectionEnd]).toEqual([0, expected.text.length]);
        if (mode === 'throw') throw new Error('copy failed');
        return mode === 'true';
      });
      endpoints(undefined, vi.fn().mockRejectedValue(new Error('denied')), mode === 'absent' ? undefined : copy);
      if (mode === 'focus throws') vi.spyOn(HTMLTextAreaElement.prototype, 'focus').mockImplementationOnce(() => { throw new Error('focus'); });
      if (mode === 'select throws') vi.spyOn(HTMLTextAreaElement.prototype, 'select').mockImplementationOnce(() => { throw new Error('select'); });
      if (mode === 'retired by focus') vi.spyOn(HTMLTextAreaElement.prototype, 'focus').mockImplementationOnce(() => { current = false; });
      await expect(sharePublicUrl(input, { isCurrent: () => current })).resolves.toBe(mode === 'true' ? 'copied' : 'failed');
      expect(copy).toHaveBeenCalledTimes(['true', 'false', 'throw'].includes(mode) ? 1 : 0);
      expect(document.querySelector('textarea')).toBeNull();
      const retry = vi.fn(() => true);
      endpoints(undefined, undefined, retry);
      await expect(sharePublicUrl(input)).resolves.toBe('copied');
      expect(retry).toHaveBeenCalledWith('copy');
      expect(document.querySelector('textarea')).toBeNull();
    }
  );
});
