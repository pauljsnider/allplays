import { normalizeAthleteProfileClipUrl } from '@legacy/athlete-profile-utils.js';

export function safeAthleteClipUrl(value: unknown): string {
  return normalizeAthleteProfileClipUrl(value);
}
