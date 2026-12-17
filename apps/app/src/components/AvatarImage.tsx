import { useState, type ReactNode } from 'react';
import { createLogger } from '../lib/logger';
import { resolveTrustedAvatarUrl } from '../lib/trustedAvatarUrl';

const logger = createLogger('AvatarImage');
const reportedFailedSrcs = new Set<string>();

type AvatarImageProps = {
  src: string;
  fallback: ReactNode;
  alt?: string;
  className?: string;
  loading?: 'lazy' | 'eager';
  decoding?: 'async' | 'sync' | 'auto';
};

export function AvatarImage({ src, fallback, alt = '', className, loading, decoding }: AvatarImageProps) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const safeSrc = resolveTrustedAvatarUrl(src);

  if (!safeSrc || failedSrc === safeSrc) {
    return <>{fallback}</>;
  }

  const handleError = () => {
    if (!reportedFailedSrcs.has(safeSrc)) {
      reportedFailedSrcs.add(safeSrc);
      logger.warn('Avatar image failed to load; showing fallback', { src: safeSrc });
    }
    setFailedSrc(safeSrc);
  };

  return (
    <img
      src={safeSrc}
      alt={alt}
      className={className}
      loading={loading}
      decoding={decoding}
      referrerPolicy="no-referrer"
      onError={handleError}
    />
  );
}
