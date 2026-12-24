import { useState } from 'react';

export function TeamBanner({ src, name }: { src?: string | null; name: string }) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  if (!src || src === failedSrc) return null;

  return (
    <div className="relative h-[clamp(10rem,55vw,18rem)] overflow-hidden bg-gray-900">
      <img
        className="absolute inset-0 h-full w-full scale-110 object-cover opacity-60 blur-xl"
        src={src}
        alt=""
        decoding="async"
        referrerPolicy="no-referrer"
      />
      <img
        className="relative h-full w-full object-contain"
        src={src}
        alt={`${name} team banner`}
        decoding="async"
        referrerPolicy="no-referrer"
        onError={() => setFailedSrc(src)}
      />
    </div>
  );
}
