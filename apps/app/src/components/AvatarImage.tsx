import { useState, type ReactNode } from 'react';
import { createLogger } from '../lib/logger';
import { resolveTrustedAvatarUrl } from '../lib/adapters/legacyAvatarUrl';

const logger = createLogger('AvatarImage');
const reportedFailedSrcs = new Set<string>();

type AvatarImageProps = {
  src: string;
  account?: boolean;
  fallback: ReactNode;
  alt?: string;
  className?: string;
  loading?: 'lazy' | 'eager';
  decoding?: 'async' | 'sync' | 'auto';
};

export function AvatarImage({ src, fallback, alt = '', className, loading, decoding, account = false }: AvatarImageProps) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const safeSrc = account ? resolveTrustedAvatarUrl(src) : src;

  if (!safeSrc || failedSrc === safeSrc) {
    return <>{fallback}</>;
  }

  const handleError = () => {
    if (!reportedFailedSrcs.has(safeSrc)) {
      reportedFailedSrcs.add(safeSrc);
      logger.warn('Avatar image failed to load; showing fallback');
    }
    setFailedSrc(safeSrc);
  };

  return (
    <img
      referrerPolicy={account ? 'no-referrer' : undefined}
      src={safeSrc}
      alt={alt}
      className={className}
      loading={loading}
      decoding={decoding}
      onError={handleError}
    />
  );
}
