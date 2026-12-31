import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { toAppServiceError } from '../../lib/appErrors';
import {
  cancelParentScheduleRideRequest,
  createParentScheduleRideOffer,
  loadParentScheduleRideOffers,
  requestParentScheduleRideSpot,
  setParentScheduleRideOfferStatus,
  summarizeParentScheduleRideOffers,
  updateParentScheduleRideRequestStatus,
  type RideOfferInput,
  type RideRequestChildInput
} from '../../lib/scheduleService';
import {
  canRequestScheduleRide,
  findScheduleRideRequestForChild,
  type ParentScheduleEvent,
  type RideOfferDirection,
  type RideRequestStatus,
  type ScheduleRideOffer
} from '../../lib/scheduleLogic';
import { useAsyncOperation } from '../../lib/useAsyncOperation';
import { useScheduleEventDetailContext } from '../../pages/schedule/ScheduleEventDetailContext';

type RideChildChoice = {
  childId: string;
  childName: string;
};

export function getRideChildChoices(events: ParentScheduleEvent[]): RideChildChoice[] {
  const byId = new Map<string, RideChildChoice>();
  events.forEach((event) => {
    if (!event.childId || byId.has(event.childId)) return;
    byId.set(event.childId, {
      childId: event.childId,
      childName: event.childName || 'Player'
    });
  });
  return [...byId.values()];
}

function resolveRideChildIdForOffer(
  offer: ScheduleRideOffer,
  event: ParentScheduleEvent,
  childChoices: RideChildChoice[],
  selectedChildId: string | undefined,
  userId: string
) {
  const validChildIds = new Set(childChoices.map((child) => child.childId));
  if (selectedChildId && validChildIds.has(selectedChildId)) return selectedChildId;
  if (event.childId && validChildIds.has(event.childId)) return event.childId;
  const ownRequest = offer.requests.find((request) => request.parentUserId === userId && request.childId && validChildIds.has(request.childId));
  if (ownRequest?.childId) return ownRequest.childId;
  return childChoices[0]?.childId || '';
}

function getRideOffersErrorMessage(error: unknown, fallbackMessage: string) {
  const mappedError = toAppServiceError(error, fallbackMessage);
  if (mappedError.type === 'network') {
    const explicitMessage = String(mappedError.message || '').trim();
    if (explicitMessage && !/(failed to fetch|load failed|network|offline|timed out|timeout|unreachable|connection)/i.test(explicitMessage)) {
      return explicitMessage;
    }
    return `${fallbackMessage.replace(/\.$/, '')} while offline. Check your connection and try again.`;
  }
  if (mappedError.type === 'permission') return 'You do not have permission to update rideshare for this event.';
  if (mappedError.type === 'not_found') return 'This event is no longer available for rideshare. Refresh the page and try again.';
  if (mappedError.type === 'validation') return mappedError.message;
  return mappedError.message || fallbackMessage;
}

export function useScheduleRideOffers() {
  const { auth, event, childEvents, updateEvents } = useScheduleEventDetailContext();
  const { user } = auth;
  const sameGame = (row: ParentScheduleEvent) => row.teamId === event.teamId && row.id === event.id;
  const rows = childEvents.filter(sameGame);
  const selected = (row: ParentScheduleEvent) => sameGame(row) && row.childId === event.childId && row.eventKey === event.eventKey
    && row.isTeamAdmin === event.isTeamAdmin && row.isDbGame === event.isDbGame && row.isCancelled === event.isCancelled;
  const owned = Boolean(user?.uid && event.teamId && event.id && rows.some(selected));
  const active = owned && event.isDbGame && !event.isCancelled;
  const childChoices = owned ? getRideChildChoices(rows) : [];
  const key = JSON.stringify([
    user?.uid, event.teamId, event.id, event.eventKey, event.childId, childChoices.map((child) => child.childId).sort(),
    event.isTeamAdmin, auth.isAdmin, auth.isPlatformAdmin, event.isDbGame, event.isCancelled, owned
  ]);
  // A return to the same key gets a distinct activation, even before effects run.
  const owner = useMemo(() => ({ key }), [key]);
  const [mounted, setMounted] = useState<typeof owner | null>(null);
  const current = mounted === owner;
  const [loaded, setLoaded] = useState<ScheduleRideOffer[] | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [seatCapacity, setSeatCapacity] = useState('3');
  const [direction, setDirection] = useState<RideOfferDirection>('to');
  const [note, setNote] = useState('');
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<{ key: string; card?: ScheduleRideOffer } | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const { loading, error: loadError, run: runLoad, invalidate: invalidateLoad, clearError: clearLoadError } = useAsyncOperation();
  const { error: actionError, run: runAction, invalidate: invalidateAction, clearError: clearActionError } = useAsyncOperation();

  const offers = current && loaded ? loaded : [];
  const cardKey = (offer: ScheduleRideOffer) => JSON.stringify([offer.sourceGameId?.trim() || event.id, offer.id]);
  const resolveSelectedChildId = (offer: ScheduleRideOffer) => resolveRideChildIdForOffer(
    offer, event, childChoices, current ? choices[cardKey(offer)] : undefined, user?.uid || ''
  );
  const snapshot = { owner, event, user, rows, selected, sameGame, updateEvents, offers, resolveSelectedChildId, childChoices, active };
  const committed = useRef<typeof snapshot | null>(null);
  const read = useRef<symbol | null>(null);
  const action = useRef<symbol | null>(null);
  useLayoutEffect(() => { committed.current = snapshot; });
  const owns = useCallback(() => committed.current?.owner === owner && committed.current.active, [owner]);

  const refreshOffers = useCallback(async () => {
    const input = committed.current;
    if (!owns() || !input) return;
    const token = Symbol();
    read.current = token;
    const isCurrent = () => owns() && read.current === token;
    await runLoad(() => loadParentScheduleRideOffers(input.event, input.user, input.rows, true, isCurrent), {
      ignoreStale: true,
      rethrow: false,
      getErrorMessage: (error) => getRideOffersErrorMessage(error, 'Unable to load rideshare offers.'),
      onSuccess: (result) => {
        if (!isCurrent()) return;
        setLoaded(result);
        const rideshareSummary = summarizeParentScheduleRideOffers(result);
        const eligible = new Set(input.rows.map((row) => row.childId));
        committed.current?.updateEvents((events) => {
          if (!isCurrent() || !events.some(input.selected)) return events;
          const household = new Set(events.filter(input.sameGame).map((row) => row.childId));
          if (eligible.size !== household.size || [...eligible].some((id) => !household.has(id))) return events;
          return events.map((row) => input.sameGame(row) ? { ...row, rideshareSummary } : row);
        });
      }
    });
  }, [owns, runLoad]);

  function resetDraft() {
    setFormOpen(false);
    setSeatCapacity('3');
    setDirection('to');
    setNote('');
  }

  useLayoutEffect(() => {
    setMounted(owner);
    setLoaded(null);
    resetDraft();
    setChoices({});
    setBusy(null);
    setMessage(null);
    clearLoadError();
    clearActionError();
    void refreshOffers();
    return () => {
      committed.current = null;
      read.current = null;
      action.current = null;
      invalidateLoad();
      invalidateAction();
    };
  }, [owner, refreshOffers, invalidateLoad, invalidateAction, clearLoadError, clearActionError]);

  const runRideAction = async (actionKey: string, save: () => Promise<unknown>, success: string, card?: ScheduleRideOffer) => {
    if (!owns() || action.current || (card && !committed.current?.offers.includes(card))) return;
    const token = Symbol();
    action.current = token;
    const isCurrent = () => owns() && action.current === token;
    setBusy({ key: actionKey, card });
    setMessage(null);
    await runAction(async () => {
      await save();
      if (!isCurrent()) return;
      if (actionKey === 'create-offer') resetDraft();
      await refreshOffers();
    }, {
      ignoreStale: true,
      rethrow: false,
      getErrorMessage: (error) => getRideOffersErrorMessage(error, 'Unable to update rideshare.'),
      onSuccess: () => { if (isCurrent()) setMessage(success); },
      onFinally: () => {
        if (!isCurrent()) return;
        action.current = null;
        setBusy(null);
      }
    });
  };

  const submit = async () => {
    if (!user || !owns()) return;
    const input: RideOfferInput = { seatCapacity: Number.parseInt(seatCapacity, 10) || 0, direction, note };
    await runRideAction('create-offer', () => createParentScheduleRideOffer(event, user, input), 'Ride offer saved.');
  };

  const selectChildForOffer = (offer: ScheduleRideOffer, childId: string) => {
    if (!owns() || !committed.current?.offers.includes(offer) || !childChoices.some((child) => child.childId === childId)) return;
    setChoices((previous) => ({ ...previous, [cardKey(offer)]: childId }));
  };

  const canManageOffer = (offer: ScheduleRideOffer) => Boolean(user?.uid &&
    (offer.driverUserId === user.uid || event.isTeamAdmin === true || auth.isAdmin || auth.isPlatformAdmin));

  const requestSpot = async (offer: ScheduleRideOffer, child: RideRequestChildInput) => {
    const view = committed.current;
    if (!owns() || !user || view?.resolveSelectedChildId(offer) !== child.childId) return;
    const target = view.childChoices.find((choice) => choice.childId === child.childId);
    if (!target || !canRequestScheduleRide(offer, user.uid, target.childId)) return;
    await runRideAction(`request-${offer.id}`, () => requestParentScheduleRideSpot(event, offer, user, target),
      `Ride requested for ${target.childName}.`, offer);
  };

  const cancelRequest = async (offer: ScheduleRideOffer, requestId: string) => {
    const child = committed.current?.resolveSelectedChildId(offer);
    if (!owns() || !user || !child || findScheduleRideRequestForChild(offer, user.uid, child)?.id !== requestId) return;
    await runRideAction(`cancel-${offer.id}-${requestId}`, () => cancelParentScheduleRideRequest(event, offer, requestId),
      'Ride request cancelled.', offer);
  };

  const updateRequestStatus = async (offer: ScheduleRideOffer, requestId: string, status: RideRequestStatus) => {
    if (!canManageOffer(offer) || !offer.requests.some((request) => request.id === requestId)) return;
    await runRideAction(`decision-${offer.id}-${requestId}-${status}`, () => updateParentScheduleRideRequestStatus(event, offer, requestId, status),
      `Ride request ${status}.`, offer);
  };

  const toggleOfferStatus = async (offer: ScheduleRideOffer) => {
    if (!canManageOffer(offer)) return;
    const nextStatus = offer.status === 'open' ? 'closed' : 'open';
    await runRideAction(`offer-status-${offer.id}`, () => setParentScheduleRideOfferStatus(event, offer, nextStatus),
      nextStatus === 'open' ? 'Ride offer reopened.' : 'Ride offer closed.', offer);
  };

  return {
    offers,
    ready: current && loaded !== null && !loading && !busy && !loadError && !actionError,
    loading: active && (!current || loading),
    formOpen: current && formOpen,
    setFormOpen: (value: boolean) => { if (owns()) setFormOpen(value); },
    seatCapacity: current ? seatCapacity : '3',
    setSeatCapacity: (value: string) => { if (owns()) setSeatCapacity(value); },
    direction: current ? direction : 'to',
    setDirection: (value: RideOfferDirection) => { if (owns()) setDirection(value); },
    note: current ? note : '',
    setNote: (value: string) => { if (owns()) setNote(value); },
    childChoices,
    summary: current && loaded ? summarizeParentScheduleRideOffers(loaded) : owned ? event.rideshareSummary : null,
    submitting: current && busy ? busy.key : null,
    busyCard: current ? busy?.card : undefined,
    message: current ? message : null,
    error: current ? actionError || loadError : null,
    loadError: current ? loadError : null,
    retry: async () => {
      if (!owns() || action.current) return;
      clearActionError();
      await refreshOffers();
    },
    submit,
    cardKey,
    selectChildForOffer,
    requestSpot,
    cancelRequest,
    updateRequestStatus,
    toggleOfferStatus,
    canManageOffer,
    resolveSelectedChildId
  };
}
