import { useEffect, useRef, useState } from 'react';
import { VideoGallery } from '../../components/VideoGallery';
import { loadTeamScorePreviews } from '../../lib/teamDetailService';
import type { HighlightPreview } from '../../lib/adapters/legacyPlayerReplay';

export default function TeamVideos({ teamId, active }: { teamId: string; active: boolean }) {
  const section = useRef<HTMLElement>(null);
  const [requested, setRequested] = useState(false);
  const [clips, setClips] = useState<HighlightPreview[]>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!active || requested || !section.current) return;
    if (!window.IntersectionObserver) {
      setRequested(true);
      return;
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) setRequested(true);
      },
      { rootMargin: '300px' }
    );
    observer.observe(section.current);
    return () => observer.disconnect();
  }, [active, requested]);

  useEffect(() => {
    if (!requested) return;
    let current = true;
    void loadTeamScorePreviews(teamId, () => current).then(
      (next) => {
        if (current) setClips(next);
      },
      () => {
        if (current) setFailed(true);
      }
    );
    return () => {
      current = false;
    };
  }, [requested, teamId, attempt]);

  if (!active) return null;
  return (
    <section ref={section} className="app-card min-w-0 p-4" aria-label="Team scoring highlights">
      {failed ? (
        <p role="status" className="text-sm text-gray-600">
          Could not load scoring highlights.{' '}
          <button
            type="button"
            className="text-primary-700 font-bold"
            onClick={() => {
              setFailed(false);
              setAttempt((value) => value + 1);
            }}
          >
            Retry
          </button>
        </p>
      ) : (
        <VideoGallery clips={clips} emptyMessage="No playable scoring highlights yet." />
      )}
    </section>
  );
}
