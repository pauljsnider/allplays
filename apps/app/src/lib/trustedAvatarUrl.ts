const MAX_AVATAR_URL_LENGTH = 2048;

const FIRST_PARTY_STORAGE_BUCKETS = new Set([
  'game-flow-c6311.firebasestorage.app',
  'game-flow-img.firebasestorage.app'
]);

/**
 * Validates that a profile avatar URL belongs to an approved first-party
 * Firebase Storage bucket, ALL PLAYS origin, or Google identity-photo host.
 * Returns null for arbitrary tracking hosts, attacker buckets, malformed URLs,
 * embedded credentials, custom ports, or non-HTTPS schemes.
 */
function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

export function resolveTrustedAvatarUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_AVATAR_URL_LENGTH) {
    return null;
  }
  if (value.trim() !== value || /[\s<>"'`\\]/.test(value) || hasControlCharacter(value)) {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    return null;
  }
  if (parsed.port && parsed.port !== '443') {
    return null;
  }

  const hostname = parsed.hostname.toLowerCase();
  if (!hostname || hostname.endsWith('.')) return null;

  if (
    hostname === 'allplays.ai'
    || hostname === 'www.allplays.ai'
    || (hostname.endsWith('.googleusercontent.com') && hostname.length > '.googleusercontent.com'.length)
    || FIRST_PARTY_STORAGE_BUCKETS.has(hostname)
  ) {
    return parsed.href;
  }

  for (const bucket of FIRST_PARTY_STORAGE_BUCKETS) {
    if (hostname === 'firebasestorage.googleapis.com' && parsed.pathname.startsWith(`/v0/b/${bucket}/o/`)) {
      return parsed.href;
    }
    if (
      hostname === 'storage.googleapis.com'
      && (parsed.pathname.startsWith(`/${bucket}/`) || parsed.pathname.startsWith(`/download/storage/v1/b/${bucket}/o/`))
    ) {
      return parsed.href;
    }
  }

  return null;
}
