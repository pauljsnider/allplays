import { useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Modal } from '../Modal';
import { formatEventDateLabel, getScheduledEventDeleteKind, getScheduleTitle, type ParentScheduleEvent } from '../../lib/scheduleLogic';
import * as scheduleService from '../../lib/scheduleService';
import type { DeleteScheduledEventResult } from '../../lib/scheduleService';
import type { AuthState } from '../../lib/types';

/**
 * Delete control for a scheduled game or practice (#5314). This is a hard
 * delete — the document is permanently removed — unlike Cancel, which only
 * marks it cancelled and leaves it listed. Recurring practices offer the
 * legacy occurrence-vs-series choice: delete just this date (soft-cancel via
 * exDates) or delete the whole series permanently.
 */
export function EventDeleteControl({ event, auth, onDeleted, buttonClassName }: {
  event: ParentScheduleEvent;
  auth: AuthState;
  onDeleted?: (result: DeleteScheduledEventResult) => void;
  buttonClassName?: string;
}) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const titleId = useId();
  const deleteInFlight = useRef(false);
  const kind = getScheduledEventDeleteKind(event, auth.user);
  if (!kind) return null;

  const isRecurringPractice = kind === 'series';
  const eventLabel = event.type === 'game'
    ? `the game vs ${event.opponent || 'TBD'}`
    : getScheduleTitle(event);
  const dateLabel = formatEventDateLabel(event.date);

  const runDelete = async (scope: DeleteScheduledEventResult['scope']) => {
    if (!auth.user || deleteInFlight.current) return;
    deleteInFlight.current = true;
    setDeleting(true);
    setError(null);
    try {
      let result: DeleteScheduledEventResult;
      if (scope === 'game') {
        result = await scheduleService.deleteScheduledGameForApp(event, auth.user);
      } else if (scope === 'practice') {
        result = await scheduleService.deleteScheduledPracticeForApp(event, auth.user);
      } else if (scope === 'practice-series') {
        result = await scheduleService.deleteScheduledPracticeSeriesForApp(event, auth.user);
      } else {
        result = await scheduleService.removeScheduledPracticeDateForApp(event, auth.user);
      }
      setConfirmOpen(false);
      onDeleted?.(result);
    } catch (deleteError) {
      setError(deleteError instanceof Error ? deleteError.message : 'Unable to delete this event.');
    } finally {
      deleteInFlight.current = false;
      setDeleting(false);
    }
  };

  return (
    <>
      <button
        type="button"
        className={buttonClassName || 'secondary-button !border-rose-200 !text-rose-700 hover:!bg-rose-50'}
        disabled={deleting}
        onClick={() => { setError(null); setConfirmOpen(true); }}
      >
        {deleting ? 'Deleting…' : event.type === 'game' ? 'Delete game' : 'Delete practice'}
      </button>
      {confirmOpen ? createPortal(
        <Modal onClose={() => { if (!deleteInFlight.current) setConfirmOpen(false); }} ariaLabelledBy={titleId}>
          <section className="app-card w-full max-w-md p-5">
            <h2 id={titleId} className="text-xl font-black text-gray-950">
              {event.type === 'game' ? 'Delete this game?' : 'Delete this practice?'}
            </h2>
            <p className="mt-2 text-sm font-semibold leading-6 text-gray-600">
              {event.type === 'game'
                ? `This permanently deletes ${eventLabel} on ${dateLabel}. It will be removed from the ${event.teamName} schedule, not just marked cancelled.${event.sharedScheduleOpponentTeamId ? ' The linked game on the other team may also be removed.' : ''}`
                : isRecurringPractice
                  ? `For ${event.teamName}: remove only ${eventLabel} on ${dateLabel}, or permanently delete the entire series, including past dates and overrides.`
                  : `This permanently deletes ${eventLabel} on ${dateLabel}. It will be removed from the ${event.teamName} schedule.`}
            </p>
            {error ? <div role="alert" className="mt-3 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-sm font-bold text-rose-700">{error}</div> : null}
            <div className="mt-5 grid gap-2">
              <button type="button" className="ghost-button justify-center" disabled={deleting} onClick={() => setConfirmOpen(false)}>
                Keep it
              </button>
              {event.type === 'game' ? (
                <button type="button" className="min-h-11 rounded-full bg-rose-600 px-4 text-sm font-black text-white transition hover:bg-rose-700 disabled:opacity-60" disabled={deleting} onClick={() => void runDelete('game')}>
                  {deleting ? 'Deleting…' : 'Delete game permanently'}
                </button>
              ) : isRecurringPractice ? (
                <>
                  {!event.isCancelled ? <button type="button" className="min-h-11 rounded-full bg-rose-600 px-4 text-sm font-black text-white transition hover:bg-rose-700 disabled:opacity-60" disabled={deleting} onClick={() => void runDelete('practice-occurrence')}>
                    {deleting ? 'Deleting…' : 'Delete only this date'}
                  </button> : null}
                  <button type="button" className="min-h-11 rounded-full bg-rose-600 px-4 text-sm font-black text-white transition hover:bg-rose-700 disabled:opacity-60" disabled={deleting} onClick={() => void runDelete('practice-series')}>
                    {deleting ? 'Deleting…' : 'Delete entire series permanently'}
                  </button>
                </>
              ) : (
                <button type="button" className="min-h-11 rounded-full bg-rose-600 px-4 text-sm font-black text-white transition hover:bg-rose-700 disabled:opacity-60" disabled={deleting} onClick={() => void runDelete('practice')}>
                  {deleting ? 'Deleting…' : 'Delete practice permanently'}
                </button>
              )}
            </div>
          </section>
        </Modal>, document.body
      ) : null}
    </>
  );
}
