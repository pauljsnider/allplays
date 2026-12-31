import { useLayoutEffect, useRef } from 'react';
import type { projectVolleyballView } from '../lib/adapters/liveVolleyballView';

type Props = {
  view: ReturnType<typeof projectVolleyballView>;
  unavailable: boolean;
  lost: boolean;
  reload: () => void;
  back: () => void;
};

const control = 'secondary-button !min-h-11 max-w-full px-3 focus-visible:outline focus-visible:outline-2';

export function LivePlaysPanel({ view, unavailable, lost, reload, back }: Props) {
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => { heading.current?.focus(); }, []);
  const seconds = view?.elapsed === undefined ? null : Math.floor(view.elapsed / 1000);
  const elapsed = seconds === null ? null : `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
  return (
    <section className="app-card space-y-3 p-4 [overflow-wrap:anywhere]" aria-labelledby="standard-live-plays">
      <h2 id="standard-live-plays" ref={heading} tabIndex={-1} className="text-lg font-black">Live plays</h2>
      {/* Keep Back in place when Reload disappears or the evidence changes height. */}
      <div className="flex flex-wrap gap-2">
        <button type="button" className={control} onClick={back}>Back to stats</button>
        {unavailable || lost ? <button type="button" className={control} onClick={() => { heading.current?.focus({ preventScroll: true }); reload(); }}>Reload</button> : null}
      </div>
      <div role="status" aria-live="polite">
        {view ? (
          <>
            <p>Home {view.home}{view.yourTeam === 'Home' ? ' · Your team' : ''}</p>
            <p>Away {view.away}{view.yourTeam === 'Away' ? ' · Your team' : ''}</p>
            <p>{view.set} · Serving: {view.serve}</p>
          </>
        ) : unavailable || lost ? 'Live situation unavailable.' : 'Loading live situation…'}
      </div>
      {elapsed !== null ? <p>Elapsed: <span className="tabular-nums">{elapsed}</span></p> : null}
      {view ? (
        <div>
          <h3 className="font-bold">Recent plays</h3>
          {view.plays.length ? <ol className="list-decimal ps-5">
            {view.plays.map(({ id, label }) => <li key={id}>{label}</li>)}
          </ol> : <p>No plays yet.</p>}
        </div>
      ) : null}
    </section>
  );
}
