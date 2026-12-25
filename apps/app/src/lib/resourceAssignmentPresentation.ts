import type {
  ResourceAssignmentAuthorizationState,
  ResourceAssignmentFirestoreRecord,
  ResourceAssignmentHandoffState,
  ResourceAssignmentItemSignalRecord,
  ResourceAssignmentStatus
} from './firestore/types';
import type { PacketTask } from './resourcePacketsService';

export type ResourceAssignmentStatusPresentation = {
  state: ResourceAssignmentStatus;
  label: string;
  detail: string;
  authorization: ResourceAssignmentAuthorizationState;
  handoff: ResourceAssignmentHandoffState;
  openedCount: number;
  practicedCount: number;
  totalCount: number;
  legacyComplete: boolean;
  verifiedPlayback: false;
};

export function assignmentProgress(task: Pick<PacketTask, 'items' | 'signals'>) {
  const opened = task.items.filter((item) => task.signals[item.resourceId]?.opened?.value === true).length;
  return { opened, total: task.items.length, complete: task.items.length > 0 && opened === task.items.length };
}

type AssignmentOptions = Pick<ResourceAssignmentFirestoreRecord, 'authorizationState' | 'handoffState' | 'withdrawn'>;

function assignmentAuthorization(options?: AssignmentOptions): ResourceAssignmentAuthorizationState {
  return options?.withdrawn ? 'revoked' : (options?.authorizationState ?? 'authorized');
}

// Current access takes precedence over activity, but does not erase legacy progress.
function restrictedStatus(authorization: Exclude<ResourceAssignmentAuthorizationState, 'authorized'>) {
  return {
    state: authorization,
    label: authorization === 'revoked' ? 'Access revoked' : 'Not authorized',
    detail: 'This assignment is unavailable to this player.',
    authorization,
    verifiedPlayback: false as const
  };
}

export function describeAssignmentItemStatus(
  signal: ResourceAssignmentItemSignalRecord | undefined,
  options?: AssignmentOptions
): Omit<ResourceAssignmentStatusPresentation, 'openedCount' | 'practicedCount' | 'totalCount'> {
  const authorization = assignmentAuthorization(options);
  const opened = signal?.opened?.value === true;
  const practiced = signal?.practiced?.value === true;
  const handoff = signal?.handoff?.state ?? options?.handoffState ?? 'pending';

  if (authorization !== 'authorized') {
    return { ...restrictedStatus(authorization), handoff, legacyComplete: opened };
  }
  if (practiced) {
    return {
      state: 'practiced_self_reported',
      label: 'Self-reported practiced',
      detail: 'Self-reported practice recorded; playback is not measured.',
      authorization,
      handoff,
      legacyComplete: opened,
      verifiedPlayback: false
    };
  }
  if (opened) {
    return {
      state: 'opened',
      label: 'Link opened',
      detail: 'Assigned link was opened; playback is not measured.',
      authorization,
      handoff,
      legacyComplete: true,
      verifiedPlayback: false
    };
  }
  if (handoff === 'handed_off') {
    return {
      state: 'handed_off',
      label: 'Handed off',
      detail: 'Link handoff initiated outside the app; playback is not measured.',
      authorization,
      handoff,
      legacyComplete: false,
      verifiedPlayback: false
    };
  }
  return {
    state: 'authorized',
    label: 'Authorized',
    detail: 'Authorized for this player; link not yet opened.',
    authorization,
    handoff,
    legacyComplete: false,
    verifiedPlayback: false
  };
}

export function describeAssignmentStatus(
  task: Pick<ResourceAssignmentFirestoreRecord, 'items' | 'signals'> & AssignmentOptions
): ResourceAssignmentStatusPresentation {
  const items = Array.isArray(task.items) ? task.items : [];
  const signals = task.signals || {};
  const totalCount = items.length;
  const openedCount = items.filter((item) => signals[item.resourceId]?.opened?.value === true).length;
  const practicedCount = items.filter((item) => signals[item.resourceId]?.practiced?.value === true).length;
  const hasItemHandoff = items.some((item) => signals[item.resourceId]?.handoff?.state === 'handed_off');
  const legacyComplete = totalCount > 0 && openedCount === totalCount;
  const authorization = assignmentAuthorization(task);
  const handoff = task.handoffState ?? (hasItemHandoff ? 'handed_off' : 'pending');

  if (authorization !== 'authorized') {
    return { ...restrictedStatus(authorization), handoff, openedCount, practicedCount, totalCount, legacyComplete };
  }

  if (practicedCount > 0) {
    return {
      state: 'practiced_self_reported',
      label: 'Self-reported practiced',
      detail: `${practicedCount} of ${totalCount} items marked practiced by family or player; playback is not measured.`,
      authorization,
      handoff,
      openedCount,
      practicedCount,
      totalCount,
      legacyComplete,
      verifiedPlayback: false
    };
  }

  if (legacyComplete) {
    return {
      state: 'legacy_open_complete',
      label: 'All links opened',
      detail: `${openedCount} of ${totalCount} assigned links opened (legacy open-to-complete record); playback is not measured.`,
      authorization,
      handoff,
      openedCount,
      practicedCount,
      totalCount,
      legacyComplete: true,
      verifiedPlayback: false
    };
  }

  if (openedCount > 0) {
    return {
      state: 'opened',
      label: 'Link opened',
      detail: `${openedCount} of ${totalCount} assigned links opened; playback is not measured.`,
      authorization,
      handoff,
      openedCount,
      practicedCount,
      totalCount,
      legacyComplete: false,
      verifiedPlayback: false
    };
  }

  if (handoff === 'handed_off') {
    return {
      state: 'handed_off',
      label: 'Handed off',
      detail: 'Link handoff initiated outside the app; playback is not measured.',
      authorization,
      handoff,
      openedCount,
      practicedCount,
      totalCount,
      legacyComplete: false,
      verifiedPlayback: false
    };
  }

  return {
    state: 'authorized',
    label: 'Authorized',
    detail: 'Assigned and authorized for this player; not yet opened.',
    authorization,
    handoff,
    openedCount,
    practicedCount,
    totalCount,
    legacyComplete: false,
    verifiedPlayback: false
  };
}

export function videoPreview(url: string) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:') return null;
    const host = parsed.hostname.toLowerCase();
    const id =
      host === 'youtu.be'
        ? parsed.pathname.slice(1)
        : ['youtube.com', 'www.youtube.com', 'm.youtube.com'].includes(host)
          ? parsed.searchParams.get('v') || parsed.pathname.match(/^\/(?:shorts|embed)\/([^/]+)$/)?.[1]
          : '';
    return { host, thumbnail: id && /^[a-zA-Z0-9_-]{11}$/.test(id) ? `https://i.ytimg.com/vi/${id}/hqdefault.jpg` : null };
  } catch {
    return null;
  }
}

export function assignmentPath(teamId: string, assignmentId: string, playerId?: string) {
  const query = new URLSearchParams({ assignmentId, ...(playerId ? {} : { teamId }) });
  return `${playerId ? `/players/${encodeURIComponent(teamId)}/${encodeURIComponent(playerId)}/resources` : '/practice-resources'}?${query}`;
}

export function assignmentAiPath(teamId: string, prompt: string) {
  return `/ai?${new URLSearchParams({ newChat: '1', teamId, prompt })}`;
}
