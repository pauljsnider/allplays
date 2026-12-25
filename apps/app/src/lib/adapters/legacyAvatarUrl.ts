import { resolveSafeProfilePhotoWriteUrl } from '@legacy/safe-image-url.js';

export function resolveTrustedAvatarUrl(value: unknown): string | null {
  return resolveSafeProfilePhotoWriteUrl(value) || null;
}
