import { useEffect, useState } from 'react';
import { Play, Share2 } from 'lucide-react';
import type { HighlightPreview } from '../lib/adapters/legacyPlayerReplay';

export function VideoGallery({ clips, emptyMessage }: { clips?: HighlightPreview[]; emptyMessage: string }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <section aria-label="Videos">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="text-lg font-black text-gray-950">Videos</h2>
        {clips && clips.length > 5 && (
          <button
            type="button"
            className="text-primary-700 min-h-10 shrink-0 text-sm font-bold"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? 'Show fewer' : `Show all ${clips.length}`}
          </button>
        )}
      </div>
      {!clips ? (
        <p role="status" className="text-sm text-gray-600">
          Loading highlights…
        </p>
      ) : !clips.length ? (
        <p className="text-sm text-gray-600">{emptyMessage}</p>
      ) : (
        <div className="grid min-w-0 grid-cols-1 gap-3 lg:grid-cols-2">
          <HighlightCard key={clips[0].key} clip={clips[0]} featured />
          {clips.length > 1 && (
            <div className={expanded ? 'grid gap-3' : 'flex snap-x gap-3 overflow-x-auto pb-1 lg:grid lg:pb-0'}>
              {clips.slice(1, expanded ? clips.length : 5).map((clip) => (
                <div key={clip.key} className={expanded ? '' : 'w-[85%] shrink-0 snap-start lg:w-full'}>
                  <HighlightCard clip={clip} featured={false} />
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

function HighlightCard({ clip, featured }: { clip: HighlightPreview; featured: boolean }) {
  const [notice, setNotice] = useState('');
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(''), 3000);
    return () => clearTimeout(timer);
  }, [notice]);
  const label = `${clip.role} ${clip.gameLabel}`;
  return (
    <article className="relative min-w-0 self-start overflow-hidden rounded-xl border border-gray-200 bg-white">
      <a
        className={`focus-visible:ring-primary-600 focus-visible:ring-2 focus-visible:ring-inset ${featured ? 'block' : 'flex items-stretch'}`}
        href={clip.play}
        aria-label={`Play ${label} ${clip.clock} ${clip.gameDate}`}
      >
        <div
          className={`relative grid shrink-0 place-items-center overflow-hidden bg-slate-800 ${featured ? 'aspect-video max-h-64 w-full' : 'w-1/3'}`}
        >
          {clip.poster && (
            <img
              className="absolute inset-0 h-full w-full object-cover opacity-80"
              src={clip.poster}
              referrerPolicy="no-referrer"
              loading="lazy"
              alt=""
              onError={(event) => {
                event.currentTarget.hidden = true;
              }}
            />
          )}
          <span
            className={`relative grid place-items-center rounded-full bg-white text-gray-950 shadow ${featured ? 'h-12 w-12' : 'h-8 w-8'}`}
          >
            <Play className="ml-0.5 h-4 w-4 fill-current" aria-hidden="true" />
          </span>
        </div>
        <div className="min-w-0 px-3 pt-2.5 pb-12">
          <div className="text-sm font-black break-words text-gray-950">{label}</div>
          <div className="mt-1 text-xs font-medium text-gray-600">{[clip.gameDate, clip.clock].filter(Boolean).join(' · ')}</div>
        </div>
      </a>
      <div className={`absolute bottom-0 flex items-center gap-2 px-3 ${featured ? 'left-0' : 'left-1/3'}`}>
        <button
          type="button"
          className="text-primary-700 flex min-h-11 items-center gap-1.5 text-sm font-bold"
          onClick={async () => {
            const { sharePlayerClip } = await import('../lib/adapters/legacyPlayerReplay');
            setNotice(await sharePlayerClip(clip.share));
          }}
        >
          <Share2 className="h-4 w-4" aria-hidden="true" /> <span aria-live="polite">{notice || 'Share clip'}</span>
        </button>
      </div>
    </article>
  );
}
