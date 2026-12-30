import { AppLauncher } from '@capacitor/app-launcher';
import { Browser } from '@capacitor/browser';
import { Capacitor } from '@capacitor/core';
import { Directory, Encoding, Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';

export type SharePublicUrlInput = {
  title: string;
  text: string;
  url?: string;
  clipboardText?: string;
};

export type SharePublicUrlResult = 'shared' | 'copied' | 'failed' | 'cancelled';

export type CopyPublicTextResult = 'copied' | 'failed';

type PublicActionOptions = { isCurrent?: () => boolean };

export type ExportCalendarIcsResult = 'shared' | 'downloaded';

export type ExportCertificatePngResult = 'shared' | 'downloaded';

export type ExportCsvResult = 'shared' | 'downloaded';

function isNativePluginAvailable(pluginName: string) {
  return Capacitor.isNativePlatform() && Boolean((Capacitor as any).isPluginAvailable?.(pluginName));
}

function appendUrlToShareText(text: string, url: string) {
  const trimmedText = String(text || '').trim();
  const trimmedUrl = String(url || '').trim();
  if (!trimmedUrl) return trimmedText;
  if (trimmedText.includes(trimmedUrl)) return trimmedText;
  return trimmedText ? `${trimmedText}\n${trimmedUrl}` : trimmedUrl;
}

export async function openPublicUrl(url: string) {
  if (!url) return;
  const candidate = String(url).trim();
  const hasControlCharacter = [...candidate].some((character) => {
    const code = character.charCodeAt(0);
    return code <= 31 || code === 127;
  });
  if (!candidate || hasControlCharacter) {
    throw new Error('Unsupported URL scheme.');
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(candidate);
  } catch {
    throw new Error('Unsupported URL scheme.');
  }

  const scheme = parsedUrl.protocol.slice(0, -1).toLowerCase();
  const isWebUrl = scheme === 'http' || scheme === 'https';
  if (isWebUrl && (!parsedUrl.hostname || parsedUrl.username || parsedUrl.password)) {
    throw new Error('Unsupported URL scheme.');
  }
  const normalizedUrl = parsedUrl.href;
  if (isWebUrl && isNativePluginAvailable('Browser')) {
    await Browser.open({ url: normalizedUrl });
    return;
  }
  if (scheme === 'webcal' && Capacitor.isNativePlatform()) {
    if (!parsedUrl.hostname) {
      throw new Error('Unsupported URL scheme.');
    }
    if (!isNativePluginAvailable('AppLauncher')) {
      throw new Error('No application is available to open this URL.');
    }
    const result = await AppLauncher.openUrl({ url: normalizedUrl });
    if (!result.completed) {
      throw new Error('No application is available to open this URL.');
    }
    return;
  }
  if (!isWebUrl) {
    throw new Error('Unsupported URL scheme.');
  }

  // Opening with noopener can return null even when a tab opened. Reserve a
  // blank tab first so only a blocked popup triggers same-tab navigation.
  const tab = window.open('about:blank', '_blank');
  if (!tab) {
    window.location.href = normalizedUrl;
    return;
  }

  try {
    tab.opener = null;
    if (tab.opener !== null) {
      throw new Error('Unable to isolate the new tab.');
    }

    const link = tab.document.createElement('a');
    link.target = '_self';
    link.rel = 'noopener noreferrer';
    link.referrerPolicy = 'no-referrer';
    link.href = normalizedUrl;
    tab.document.body.appendChild(link);
    link.click();
  } catch (error) {
    tab.close();
    throw error;
  }
}

export async function copyPublicText(text: string, options?: PublicActionOptions): Promise<CopyPublicTextResult> {
  const value = String(text || '');
  if (!value) return 'failed';

  try {
    if (navigator.clipboard?.writeText) {
      if (options?.isCurrent?.() === false) return 'failed';
      await navigator.clipboard.writeText(value);
      return 'copied';
    }
  } catch {
    // Fall back to the textarea path below for WebViews or blocked clipboard APIs.
  }

  if (options?.isCurrent?.() === false) return 'failed';
  let textarea: HTMLTextAreaElement | undefined;
  try {
    textarea = document.createElement('textarea');
    textarea.value = value;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.left = '-9999px';
    textarea.style.top = '0';
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    if (options?.isCurrent?.() === false) return 'failed';
    const copied = document.execCommand?.('copy') === true;
    return copied ? 'copied' : 'failed';
  } catch {
    return 'failed';
  } finally {
    textarea?.remove();
  }
}

export async function sharePublicUrl(input: SharePublicUrlInput, options?: PublicActionOptions): Promise<SharePublicUrlResult> {
  if (!input.url && !input.text) return 'failed';
  const shareText = input.clipboardText || appendUrlToShareText(input.text, input.url || '');

  if (isNativePluginAvailable('Share')) {
    try {
      if (options?.isCurrent?.() === false) return 'cancelled';
      await Share.share({
        title: input.title,
        text: shareText,
        ...(input.url ? { url: input.url } : {}),
        dialogTitle: input.title
      });
      return 'shared';
    } catch (error: any) {
      if (error?.name === 'AbortError') return 'cancelled';
      return 'failed';
    }
  }

  if (navigator.share) {
    try {
      if (options?.isCurrent?.() === false) return 'cancelled';
      await navigator.share({
        title: input.title,
        text: shareText,
        ...(input.url ? { url: input.url } : {})
      });
      return 'shared';
    } catch (error: any) {
      if (error?.name === 'AbortError') return 'cancelled';
      // Fall through to the robust copy fallback for non-cancellation browser share errors.
    }
  }

  if (options?.isCurrent?.() === false) return 'cancelled';
  return copyPublicText(shareText, options);
}

export async function exportCalendarIcsFile(filename: string, icsText: string): Promise<ExportCalendarIcsResult> {
  const safeFilename = sanitizeFileName(filename || 'all-plays-schedule.ics', 'ics', 'all-plays-schedule');
  const calendarText = String(icsText || '');
  if (!calendarText.trim()) throw new Error('Calendar export is empty.');

  if (isNativePluginAvailable('Filesystem') && isNativePluginAvailable('Share')) {
    const canShare = await Share.canShare?.();
    if (canShare && canShare.value === false) {
      throw new Error('Sharing is not available on this device. Try the Apple or Google calendar links instead.');
    }

    const writeResult = await Filesystem.writeFile({
      path: `calendar-exports/${Date.now()}-${safeFilename}`,
      data: calendarText,
      directory: Directory.Cache,
      encoding: Encoding.UTF8,
      recursive: true
    });

    await Share.share({
      title: 'ALL PLAYS calendar export',
      text: 'Share this .ics file with Calendar, Files, Gmail, or another app.',
      files: [writeResult.uri],
      dialogTitle: 'Export calendar'
    });

    return 'shared';
  }

  downloadBlobFile(safeFilename, calendarText, 'text/calendar;charset=utf-8');
  return 'downloaded';
}

export async function exportCertificatePngFile(filename: string, pngBlob: Blob): Promise<ExportCertificatePngResult> {
  const safeFilename = sanitizeFileName(filename || 'all-plays-certificate.png', 'png', 'all-plays-certificate');
  if (!pngBlob || pngBlob.size <= 0) throw new Error('Certificate export is empty.');

  if (isNativePluginAvailable('Filesystem') && isNativePluginAvailable('Share')) {
    const canShare = await Share.canShare?.();
    if (canShare && canShare.value === false) {
      throw new Error('Sharing is not available on this device. Try exporting from the website instead.');
    }

    const writeResult = await Filesystem.writeFile({
      path: `certificate-exports/${Date.now()}-${safeFilename}`,
      data: await blobToBase64(pngBlob),
      directory: Directory.Cache,
      recursive: true
    });

    await Share.share({
      title: 'ALL PLAYS certificate export',
      text: 'Share this certificate image with Files, AirPrint, or another app.',
      files: [writeResult.uri],
      dialogTitle: 'Export certificate'
    });

    return 'shared';
  }

  downloadBlobFile(safeFilename, pngBlob, 'image/png');
  return 'downloaded';
}

export async function exportCsvFile(filename: string, csvText: string): Promise<ExportCsvResult> {
  const safeFilename = sanitizeFileName(filename || 'all-plays-stats.csv', 'csv', 'all-plays-stats');
  const contents = String(csvText || '');
  if (!contents.trim()) throw new Error('CSV export is empty.');

  if (isNativePluginAvailable('Filesystem') && isNativePluginAvailable('Share')) {
    const canShare = await Share.canShare?.();
    if (canShare && canShare.value === false) {
      throw new Error('Sharing is not available on this device. Try exporting from the website instead.');
    }

    const writeResult = await Filesystem.writeFile({
      path: `stats-exports/${Date.now()}-${safeFilename}`,
      data: contents,
      directory: Directory.Cache,
      encoding: Encoding.UTF8,
      recursive: true
    });

    await Share.share({
      title: 'ALL PLAYS stats export',
      text: 'Share this coverage-aware stats CSV with Files, Numbers, Excel, or another app.',
      files: [writeResult.uri],
      dialogTitle: 'Export stats'
    });

    return 'shared';
  }

  downloadBlobFile(safeFilename, contents, 'text/csv;charset=utf-8');
  return 'downloaded';
}

function downloadBlobFile(filename: string, fileBody: Blob | string, contentType: string) {
  const blob = fileBody instanceof Blob ? fileBody : new Blob([fileBody], { type: contentType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 500);
}

async function blobToBase64(blob: Blob): Promise<string> {
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('Unable to read certificate export.'));
    reader.readAsDataURL(blob);
  });
  return dataUrl.split(',')[1] || '';
}

function sanitizeFileName(value: string, extension: string, fallbackBase: string) {
  const clean = String(value || `${fallbackBase}.${extension}`)
    .trim()
    .replace(/[^a-z0-9._-]+/gi, '-')
    .replace(/^-+|-+$/g, '');
  const suffix = `.${extension.toLowerCase()}`;
  return clean.toLowerCase().endsWith(suffix) ? clean : `${clean || fallbackBase}.${extension}`;
}
