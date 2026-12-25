import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { loadResourcePacketFamily, loadResourcePacketLinkedPlayers, type PacketTask } from '../../lib/resourcePacketsService';
import { assignmentPath, assignmentProgress } from '../../lib/resourceAssignmentPresentation';

// Never display or cache arbitrary provider messages or unrecognized codes.
const explanations = new Map([
  ['unavailable', 'The service is temporarily unavailable.'],
  ['deadline-exceeded', 'The request timed out.'],
  ['aborted', 'The request was interrupted.'],
  ['unauthenticated', 'Sign in again to continue.'],
  ['permission-denied', 'Check that you are signed in with the correct verified account.'],
  ['resource-exhausted', 'The service reached a limit while loading assignments.'],
  ['not-found', 'The requested resource could not be found.'],
  ['failed-precondition', 'Assignments are not available right now.'],
  ['invalid-argument', 'The request was not valid.'],
  ['already-exists', 'The requested resource already exists.'],
  ['internal', 'The service could not complete the request.']
]);

function assignmentErrorCode(error: unknown): string {
  const wrapped = error as { cause?: { code?: unknown }; code?: unknown } | null;
  const raw = wrapped?.cause?.code ?? wrapped?.code;
  const code = typeof raw === 'string' ? raw.replace(/^functions\//, '') : '';
  return explanations.has(code) ? code : 'unknown';
}

// Suppress automatic requests across Home remounts, but never share failures between accounts.
const recentLoadFailures = new Map<string, { code: string; expires: number }>();
function readRecentLoadFailure(uid: string) {
  const entry = recentLoadFailures.get(uid);
  return entry && entry.expires > Date.now() ? entry.code : null;
}

type Props = { uid: string; onCount?: (count: number | null) => void };
export function HomeAssignments(props: Props) {
  return <FamilyAssignments key={props.uid} {...props} />;
}
function FamilyAssignments({ uid, onCount }: Props) {
  const [tasks, setTasks] = useState<PacketTask[] | null>(null);
  const [error, setError] = useState(() => readRecentLoadFailure(uid));
  const [retrying, setRetrying] = useState(false);
  useEffect(() => {
    onCount?.(null);
    if (error) return;
    let cancelled = false;
    // One extra read for the whole load, not one per player or page.
    let retried = false;
    async function read<T>(request: () => Promise<T>): Promise<T> {
      try {
        return await request();
      } catch (cause) {
        if (cancelled || retried || !['unavailable', 'deadline-exceeded', 'aborted'].includes(assignmentErrorCode(cause))) throw cause;
        retried = true;
        setRetrying(true);
        await new Promise((resolve) => setTimeout(resolve, 500));
        if (cancelled) throw cause;
        return request();
      }
    }
    void (async () => {
      const { players } = await read(loadResourcePacketLinkedPlayers);
      if (cancelled) return;
      const result: PacketTask[] = [];
      // Bounded concurrency keeps a household refresh from fanning out requests.
      for (const player of players) {
        let cursor: string | undefined;
        let pages = 0;
        do {
          if (cancelled) return;
          if (++pages > 100) throw new Error('Unable to load the complete assignment list.');
          const page = await read(() => loadResourcePacketFamily(player.teamId, player.playerId, cursor));
          if (cancelled) return;
          result.push(...page.tasks);
          cursor = page.cursors.tasks || undefined;
        } while (cursor);
      }
      if (!cancelled) {
        setTasks(result);
        setRetrying(false);
        onCount?.(result.filter((task) => !assignmentProgress(task).complete).length);
      }
    })().catch((caught: unknown) => {
      if (cancelled) return;
      const code = assignmentErrorCode(caught);
      recentLoadFailures.set(uid, { code, expires: Date.now() + 5 * 60 * 1000 });
      setRetrying(false);
      setError(code);
    });
    return () => {
      cancelled = true;
    };
  }, [uid, error, onCount]);
  const outstanding = tasks?.filter((task) => !assignmentProgress(task).complete);
  return (
    <section className="my-4 space-y-3 rounded-2xl border bg-white p-4" aria-label="Family video assignments">
      <div className="flex flex-wrap justify-between gap-3">
        <h2 className="text-lg font-bold">Video assignments{outstanding ? ` (${outstanding.length} to do)` : ''}</h2>
        <Link className="min-h-12 py-3 font-semibold text-emerald-800 underline" to="/practice-resources">
          View all
        </Link>
      </div>
      {error ? (
        <p role="alert">
          Video assignments could not load. ({error}){' '}
          <button
            className="min-h-12 underline"
            onClick={() => {
              recentLoadFailures.delete(uid);
              setError(null);
            }}
          >
            Retry
          </button>
          <span className="mt-1 block text-sm text-gray-600">{explanations.get(error) ?? 'Try again later.'}</span>
        </p>
      ) : !tasks ? (
        <p role="status">{retrying ? 'Retrying video assignments…' : 'Checking assignments…'}</p>
      ) : !outstanding?.length ? (
        <p className="text-gray-600">No videos to open. You’re up to date.</p>
      ) : (
        outstanding.map((task) => (
          <Link
            key={`${task.teamId}:${task.playerId}:${task.assignmentId}`}
            className="block rounded-xl bg-emerald-50 p-4"
            to={assignmentPath(task.teamId, task.assignmentId, task.playerId)}
          >
            <strong>{task.title}</strong>
            <p className="mt-1 text-sm">
              For {task.playerName} · {assignmentProgress(task).opened} of {task.items.length} opened
            </p>
          </Link>
        ))
      )}
    </section>
  );
}
