import { assertTeamFeeRecipientLimit, createTeamFeeBatch, getPlayers, getTeam, hasFullTeamAccess, listTeamFeeBatches, listTeamFeeRecipients, normalizeTeamFeeRecipientIds, updateTeamFeeRecipient } from './adapters/legacyTeamFees';
import { appendAppRouteParams, buildAppUrl, getPublicAppOrigin } from './appLinks';
import type { AuthUser } from './types';

export type TeamFeeBatchSummary = {
  id: string;
  title: string;
  dueDate: string;
  amountCents: number;
  status: string;
};

export type TeamFeeRecipientSummary = {
  id: string;
  playerName: string;
  parentName: string;
  parentEmail: string;
  status: string;
  collectionMode: string;
  checkoutUrl: string;
  checkoutStatus: string;
  latestAuditId?: string | null;
  amountDueCents: number;
  amountPaidCents: number;
  remainingBalanceCents: number;
  paymentLedger: Array<Record<string, unknown>>;
};

export type TeamFeeManagementModel = {
  team: {
    id: string;
    name: string;
  };
  batches: TeamFeeBatchSummary[];
  selectedBatch: TeamFeeBatchSummary | null;
  recipients: TeamFeeRecipientSummary[];
  rosterPlayers: TeamFeeRosterPlayer[];
  canManageFees: boolean;
};

export type TeamFeeRosterPlayer = {
  id: string;
  name: string;
  number: string;
  parentName: string;
  parentEmail: string;
};

export type TeamFeeInstallmentPlanInput = {
  installmentCount: string | number;
  firstDueDate: string;
  intervalDays?: string | number | null;
};

export type CreateTeamFeeBatchInput = {
  teamId: string;
  title: string;
  amount: string | number;
  dueDate: string;
  installmentPlan?: TeamFeeInstallmentPlanInput | null;
  recipientIds?: string[];
  applyToWholeRoster?: boolean;
  user: AuthUser | null;
};

export type ManualTeamFeePaymentInput = {
  amount: string | number;
  date: string;
  note?: string;
  actorId?: string;
  currentBalanceCents?: string | number | null;
  currentPaidCents?: string | number | null;
};

export type TeamFeeBalanceAdjustmentInput = {
  amount: string | number;
  note?: string;
  actorId?: string;
  currentBalanceCents?: string | number | null;
  currentPaidCents?: string | number | null;
};

export type OfflineTeamFeeRefundInput = {
  refundType?: string;
  amount?: string | number;
  method?: string;
  note?: string;
  actorId?: string;
  currentBalanceCents?: string | number | null;
  currentPaidCents?: string | number | null;
};

export type TeamFeeInstallmentScheduleInput = {
  amount: string | number;
  installmentCount: string | number;
  firstDueDate: string;
  intervalDays?: string | number | null;
};

export type TeamFeeInstallmentPreview = {
  installmentNumber: number;
  amountCents: number;
  dueDate: string;
  label: string;
};

export type TeamFeeInstallmentDraft = {
  dueDate: string;
  amountCents: number;
};

const REFUND_METHOD_LABELS: Record<string, string> = {
  cash: 'Cash',
  check: 'Check'
};

const OFFLINE_TEAM_FEE_INSTRUCTIONS = 'Collect payment outside ALL PLAYS. No online payment is processed.';

export function toFeeCents(value: string | number | null | undefined) {
  const normalized = String(value ?? '').replace(/[$,]/g, '').trim();
  if (!normalized) return null;
  const parsed = Number(normalized);
  if (!Number.isFinite(parsed) || parsed < 0) return null;
  return Math.round(parsed * 100);
}

function parseInstallmentDate(value: string) {
  const normalized = normalizeString(value);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(normalized)) return null;
  const date = new Date(`${normalized}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString().slice(0, 10) === normalized ? date : null;
}

function addInstallmentDays(date: Date, days: number) {
  const nextDate = new Date(date.getTime());
  nextDate.setUTCDate(nextDate.getUTCDate() + days);
  return nextDate.toISOString().slice(0, 10);
}

export function buildTeamFeeInstallmentSchedule({
  amount,
  installmentCount,
  firstDueDate,
  intervalDays = 30
}: TeamFeeInstallmentScheduleInput) {
  const totalAmountCents = toFeeCents(amount);
  if (totalAmountCents === null || totalAmountCents <= 0) {
    throw new Error('Enter an amount greater than $0 before creating a payment plan.');
  }

  const count = Number.parseInt(String(installmentCount ?? '').trim(), 10);
  if (!Number.isInteger(count) || count < 2 || count > 12) {
    throw new Error('Choose between 2 and 12 installments.');
  }

  const firstDate = parseInstallmentDate(firstDueDate);
  if (!firstDate) throw new Error('Enter a valid first installment due date.');

  const normalizedIntervalDays = intervalDays == null ? '' : String(intervalDays).trim();
  const interval = normalizedIntervalDays ? Number.parseInt(normalizedIntervalDays, 10) : 30;
  if (!Number.isInteger(interval) || interval < 1 || interval > 366) {
    throw new Error('Installment spacing must be between 1 and 366 days.');
  }

  const baseAmountCents = Math.floor(totalAmountCents / count);
  const remainderCents = totalAmountCents % count;
  const installments = Array.from({ length: count }, (_, index): TeamFeeInstallmentPreview => ({
    installmentNumber: index + 1,
    amountCents: baseAmountCents + (index < remainderCents ? 1 : 0),
    dueDate: addInstallmentDays(firstDate, index * interval),
    label: `Installment ${index + 1} of ${count}`
  }));

  return {
    totalAmountCents,
    installmentCount: count,
    intervalDays: interval,
    installments
  };
}

export function buildTeamFeeInstallmentDraft(input: TeamFeeInstallmentScheduleInput): TeamFeeInstallmentDraft[] {
  const schedule = buildTeamFeeInstallmentSchedule(input);
  const installments = schedule.installments.map(({ dueDate, amountCents }) => ({ dueDate, amountCents }));
  assertInstallmentDraftMatchesTotal(installments, schedule.totalAmountCents);
  return installments;
}

function toSignedFeeCents(value: string | number | null | undefined) {
  const normalized = String(value ?? '').replace(/[$,]/g, '').trim();
  if (!normalized) return null;
  const parsed = Number(normalized);
  if (!Number.isFinite(parsed)) return null;
  return Math.round(parsed * 100);
}

function normalizeString(value: unknown) {
  return String(value || '').trim();
}

function normalizeLedgerStatus(balanceCents: number, amountPaidCents: number) {
  if (amountPaidCents >= balanceCents) return 'paid';
  return amountPaidCents > 0 ? 'partial' : 'unpaid';
}

function assertManualPaymentWithinRemainingBalance(paymentAmountCents: number, balanceCents: number, priorPaidCents: number) {
  if (!Number.isFinite(balanceCents)) return;
  const remainingBalanceCents = Math.max(0, balanceCents - priorPaidCents);
  if (paymentAmountCents > remainingBalanceCents) {
    throw new Error('Manual payment amount cannot exceed the remaining balance.');
  }
}

export function buildManualPaymentUpdate({ amount, date, note, actorId, currentBalanceCents, currentPaidCents }: ManualTeamFeePaymentInput) {
  const paymentAmountCents = toFeeCents(amount);
  if (paymentAmountCents === null || paymentAmountCents <= 0) {
    throw new Error('Enter a manual payment amount greater than $0.');
  }
  if (!date) throw new Error('Enter a manual payment date.');

  const currentBalance = Number(currentBalanceCents);
  const balanceCents = Number.isFinite(currentBalance) ? Math.max(0, currentBalance) : Number.MAX_SAFE_INTEGER;
  const priorPaid = Number(currentPaidCents);
  const priorPaidCents = Number.isFinite(priorPaid) ? Math.max(0, priorPaid) : 0;
  assertManualPaymentWithinRemainingBalance(paymentAmountCents, balanceCents, priorPaidCents);
  const amountPaidCents = priorPaidCents + paymentAmountCents;
  const remainingBalanceCents = Math.max(0, balanceCents - amountPaidCents);
  const status = normalizeLedgerStatus(balanceCents, amountPaidCents);
  const noteText = normalizeString(note);
  const ledgerEntry = {
    type: 'offline_payment',
    amountCents: paymentAmountCents,
    paymentDate: date
  };

  return {
    status,
    amountPaidCents,
    remainingBalanceCents,
    paidAt: status === 'paid' ? date : null,
    manualPayment: {
      amountPaidCents: paymentAmountCents,
      paidAt: date
    },
    ledgerEntries: [ledgerEntry],
    adminBilling: {
      type: 'offline_payment',
      amountPaidCents: paymentAmountCents,
      paidAt: date,
      note: noteText,
      recordedBy: actorId || null
    }
  };
}

export function buildBalanceAdjustmentUpdate({ amount, note, actorId, currentBalanceCents, currentPaidCents }: TeamFeeBalanceAdjustmentInput) {
  const adjustmentCents = toSignedFeeCents(amount);
  const reason = normalizeString(note);
  if (adjustmentCents === null || adjustmentCents === 0) {
    throw new Error('Enter a positive or negative adjustment amount.');
  }
  if (!reason) throw new Error('Enter an adjustment reason.');

  const currentBalance = Number(currentBalanceCents);
  const priorBalanceCents = Number.isFinite(currentBalance) ? Math.max(0, currentBalance) : 0;
  const paid = Number(currentPaidCents);
  const amountPaidCents = Number.isFinite(paid) ? Math.max(0, paid) : 0;
  const amountDueCents = Math.max(0, priorBalanceCents - adjustmentCents);
  const remainingBalanceCents = Math.max(0, amountDueCents - amountPaidCents);
  const status = normalizeLedgerStatus(amountDueCents, amountPaidCents);
  const ledgerEntry = {
    type: 'balance_adjustment',
    amountCents: adjustmentCents,
    previousAmountDueCents: priorBalanceCents,
    amountDueCents
  };

  return {
    status,
    amountDueCents,
    remainingBalanceCents,
    adjustment: {
      amountCents: adjustmentCents,
      previousAmountDueCents: priorBalanceCents,
      amountDueCents
    },
    ledgerEntries: [ledgerEntry],
    adminBilling: {
      type: 'balance_adjustment',
      amountCents: adjustmentCents,
      previousAmountDueCents: priorBalanceCents,
      amountDueCents,
      reason,
      adjustedBy: actorId || null
    }
  };
}

export function buildOfflineTeamFeeRefundUpdate({ refundType = 'full', amount, method, note, actorId, currentBalanceCents, currentPaidCents }: OfflineTeamFeeRefundInput) {
  const priorPaid = Number(currentPaidCents);
  const priorPaidCents = Number.isFinite(priorPaid) ? Math.max(0, priorPaid) : 0;
  if (priorPaidCents <= 0) {
    throw new Error('Only recipients with recorded payments can be refunded.');
  }

  const normalizedType = normalizeString(refundType).toLowerCase() === 'partial' ? 'partial' : 'full';
  const refundAmountCents = normalizedType === 'full' ? priorPaidCents : toFeeCents(amount);
  if (refundAmountCents === null || refundAmountCents <= 0) {
    throw new Error('Enter a refund amount greater than $0.');
  }
  if (refundAmountCents > priorPaidCents) {
    throw new Error('Refund amount cannot exceed the recorded paid amount.');
  }

  const refundMethod = normalizeString(method).toLowerCase();
  if (!Object.prototype.hasOwnProperty.call(REFUND_METHOD_LABELS, refundMethod)) {
    throw new Error('Select cash or check as the refund method.');
  }

  const adminNote = normalizeString(note);
  if (!adminNote) throw new Error('Enter an admin note for the refund.');

  const currentBalance = Number(currentBalanceCents);
  const balanceCents = Number.isFinite(currentBalance) ? Math.max(0, currentBalance) : 0;
  const amountPaidCents = Math.max(0, priorPaidCents - refundAmountCents);
  const remainingBalanceCents = Math.max(0, balanceCents - amountPaidCents);
  const status = normalizeLedgerStatus(balanceCents, amountPaidCents);
  const ledgerEntry = {
    type: 'offline_refund',
    amountCents: -refundAmountCents,
    refundAmountCents,
    refundType: normalizedType,
    refundMethod,
    methodLabel: REFUND_METHOD_LABELS[refundMethod]
  };

  return {
    status,
    amountPaidCents,
    remainingBalanceCents,
    ...(status === 'paid' ? {} : { paidAt: null }),
    refunded: {
      amountCents: refundAmountCents,
      refundType: normalizedType,
      refundMethod
    },
    ledgerEntries: [ledgerEntry],
    adminBilling: {
      type: 'offline_refund',
      refundAmountCents,
      refundType: normalizedType,
      refundMethod,
      methodLabel: REFUND_METHOD_LABELS[refundMethod],
      note: adminNote,
      recordedBy: actorId || null
    }
  };
}

export async function loadTeamFeeManagementModel(teamId: string, batchId: string | undefined, user: AuthUser | null, requireServer = false): Promise<TeamFeeManagementModel> {
  if (!teamId) throw new Error('Missing team context.');
  const team = await Promise.resolve(getTeam(teamId));
  if (!team?.id) throw new Error('Team not found.');

  const canManageFees = hasFullTeamAccess(user, team);
  if (!canManageFees) {
    return {
      team: { id: team.id, name: team.name || 'Team' },
      batches: [],
      selectedBatch: null,
      recipients: [],
      rosterPlayers: [],
      canManageFees: false
    };
  }

  const [rawBatches, rawPlayers] = await Promise.all([
    Promise.resolve(listTeamFeeBatches(teamId)),
    Promise.resolve(getPlayers(teamId))
  ]);
  const batches = ((rawBatches || []) as any[]).map(toBatchSummary);
  const selectedBatch = batches.find((batch) => batch.id === batchId) || batches[0] || null;
  if (requireServer && batchId && selectedBatch?.id !== batchId) throw new Error('Unable to confirm the current fee batch.');
  const recipients = selectedBatch
    ? ((await Promise.resolve(listTeamFeeRecipients(teamId, selectedBatch.id, { hydrateAdminBilling: false, ...(requireServer ? { requireServer } : {}) }))) as any[]).map(toRecipientSummary)
    : [];
  const rosterPlayers = ((rawPlayers || []) as any[])
    .filter((player) => player?.active !== false)
    .map(toRosterPlayer)
    .filter((player) => player.id)
    .sort((a, b) => a.name.localeCompare(b.name));

  return {
    team: { id: team.id, name: team.name || 'Team' },
    batches,
    selectedBatch,
    recipients,
    rosterPlayers,
    canManageFees: true
  };
}

export async function createTeamFeeBatchForApp({ teamId, title, amount, dueDate, installmentPlan = null, recipientIds = [], applyToWholeRoster = false, user }: CreateTeamFeeBatchInput) {
  if (!teamId) throw new Error('Missing team context.');
  const team = await Promise.resolve(getTeam(teamId));
  if (!hasFullTeamAccess(user, team)) throw new Error('You do not have access to create team fees.');

  const cleanTitle = normalizeString(title);
  if (!cleanTitle) throw new Error('Enter a fee name.');
  const amountCents = toFeeCents(amount);
  if (amountCents === null || amountCents <= 0) throw new Error('Enter an amount greater than $0.');
  if (!normalizeString(dueDate)) throw new Error('Enter a due date.');

  const seenActivePlayerIds = new Set<string>();
  const activePlayers = ((await Promise.resolve(getPlayers(teamId))) as any[])
    .filter((player) => player?.active !== false)
    .map(toRosterPlayer)
    .map((player) => ({ ...player, id: normalizeTeamFeeRecipientIds([player.id])[0] || '' }))
    .filter((player) => {
      if (!player.id || seenActivePlayerIds.has(player.id)) return false;
      seenActivePlayerIds.add(player.id);
      return true;
    });
  const activePlayersById = new Map(activePlayers.map((player) => [player.id, player]));
  const requestedRecipientIds = Array.from(new Set((recipientIds || []).map(normalizeString).filter(Boolean)));
  const invalidRecipientIds = requestedRecipientIds.filter((recipientId) => !activePlayersById.has(recipientId));
  if (!applyToWholeRoster && invalidRecipientIds.length) {
    throw new Error(`One or more selected recipients are no longer on the active roster: ${invalidRecipientIds.join(', ')}.`);
  }

  const selectedPlayers = applyToWholeRoster
    ? activePlayers
    : requestedRecipientIds.map((recipientId) => activePlayersById.get(recipientId)).filter(Boolean) as TeamFeeRosterPlayer[];

  if (!selectedPlayers.length) throw new Error('Select at least one roster recipient.');
  assertTeamFeeRecipientLimit(selectedPlayers.length);

  const installments = installmentPlan ? buildTeamFeeInstallmentDraft({
    amount,
    installmentCount: installmentPlan.installmentCount,
    firstDueDate: installmentPlan.firstDueDate,
    intervalDays: installmentPlan.intervalDays
  }) : [];

  const draft = {
    title: cleanTitle,
    amountCents,
    dueDate: normalizeString(dueDate),
    notes: '',
    recipientIds: selectedPlayers.map((player) => player.id),
    lineItems: [],
    installments,
    collectionMode: 'offline_manual',
    offlinePaymentInstructions: OFFLINE_TEAM_FEE_INSTRUCTIONS
  };
  const recipients = selectedPlayers.map((player) => ({
    teamId,
    playerId: player.id,
    playerKey: `${teamId}::${player.id}`,
    playerName: player.name,
    playerNumber: player.number,
    parentName: player.parentName,
    parentEmail: player.parentEmail,
    feeTitle: cleanTitle,
    amountCents,
    dueDate: draft.dueDate,
    notes: '',
    status: 'unpaid',
    collectionMode: 'offline_manual',
    offlinePaymentInstructions: OFFLINE_TEAM_FEE_INSTRUCTIONS,
    lineItems: [],
    installments
  }));

  return createTeamFeeBatch(teamId, draft, recipients, user || {});
}

export async function recordOfflineTeamFeePayment({ teamId, batchId, recipient, amount, date, note, user }: {
  teamId: string;
  batchId: string;
  recipient: TeamFeeRecipientSummary;
  amount: string;
  date: string;
  note?: string;
  user: AuthUser | null;
}) {
  if (!teamId || !batchId || !recipient?.id) throw new Error('Missing fee recipient context.');
  const team = await Promise.resolve(getTeam(teamId));
  if (!hasFullTeamAccess(user, team)) throw new Error('You do not have access to record team fee payments.');

  const updates = (() => {
    try {
      return buildManualPaymentUpdate({
        amount,
        date,
        note,
        actorId: user?.uid,
        currentBalanceCents: recipient.amountDueCents,
        currentPaidCents: recipient.amountPaidCents
      });
    } catch (error) {
      if (error instanceof Error) Object.assign(error, { code: 'fee-payment-validation' });
      throw error;
    }
  })();

  await Promise.resolve(updateTeamFeeRecipient(teamId, batchId, recipient.id, {
    ...updates,
    expectedDueCents: recipient.amountDueCents,
    expectedPaidCents: recipient.amountPaidCents,
    expectedLatestAuditId: recipient.latestAuditId ?? null
  }));
  return updates;
}

export async function recordTeamFeeBalanceAdjustment({ teamId, batchId, recipient, amount, note, user }: {
  teamId: string;
  batchId: string;
  recipient: TeamFeeRecipientSummary;
  amount: string;
  note: string;
  user: AuthUser | null;
}) {
  if (!teamId || !batchId || !recipient?.id) throw new Error('Missing fee recipient context.');
  const team = await Promise.resolve(getTeam(teamId));
  if (!hasFullTeamAccess(user, team)) throw new Error('You do not have access to adjust team fee balances.');

  const updates = buildBalanceAdjustmentUpdate({
    amount,
    note,
    actorId: user?.uid,
    currentBalanceCents: recipient.amountDueCents,
    currentPaidCents: recipient.amountPaidCents
  });

  await Promise.resolve(updateTeamFeeRecipient(teamId, batchId, recipient.id, updates));
  return updates;
}

export async function recordOfflineTeamFeeRefund({ teamId, batchId, recipient, refundType, amount, method, note, user }: {
  teamId: string;
  batchId: string;
  recipient: TeamFeeRecipientSummary;
  refundType: string;
  amount?: string;
  method: string;
  note: string;
  user: AuthUser | null;
}) {
  if (!teamId || !batchId || !recipient?.id) throw new Error('Missing fee recipient context.');
  const team = await Promise.resolve(getTeam(teamId));
  if (!hasFullTeamAccess(user, team)) throw new Error('You do not have access to record team fee refunds.');

  const updates = buildOfflineTeamFeeRefundUpdate({
    refundType,
    amount,
    method,
    note,
    actorId: user?.uid,
    currentBalanceCents: recipient.amountDueCents,
    currentPaidCents: recipient.amountPaidCents
  });

  await Promise.resolve(updateTeamFeeRecipient(teamId, batchId, recipient.id, updates));
  return updates;
}

export function buildTeamFeeFamilyPaymentUrl({ teamId, batchId, recipientId, origin = getPublicAppOrigin() }: {
  teamId: string;
  batchId: string;
  recipientId: string;
  origin?: string;
}) {
  if (!teamId || !batchId || !recipientId) {
    throw new Error('Missing required fields for the family payment link.');
  }

  const nextRoute = appendAppRouteParams('/parent-tools/fees', {
    teamId,
    batchId,
    recipientId
  });
  return buildAppUrl('/auth', { next: nextRoute }, origin);
}

function toBatchSummary(batch: any): TeamFeeBatchSummary {
  return {
    id: String(batch?.id || ''),
    title: normalizeString(batch?.title) || 'Team fee',
    dueDate: normalizeString(batch?.dueDate),
    amountCents: Number(batch?.amountCents ?? batch?.amountDueCents ?? 0) || 0,
    status: normalizeString(batch?.status) || 'open'
  };
}

function toRecipientSummary(recipient: any): TeamFeeRecipientSummary {
  const due = Number(recipient?.amountDueCents ?? recipient?.adjustedAmountCents ?? recipient?.amountCents ?? 0);
  const paid = Number(recipient?.amountPaidCents ?? recipient?.paidAmountCents ?? 0);
  const amountDueCents = Number.isFinite(due) ? Math.max(0, due) : 0;
  const amountPaidCents = Number.isFinite(paid) ? Math.max(0, paid) : 0;
  const explicitBalance = Number(recipient?.remainingBalanceCents ?? recipient?.balanceDueCents);
  return {
    id: String(recipient?.id || recipient?.recipientId || recipient?.playerId || ''),
    playerName: normalizeString(recipient?.playerName || recipient?.childName) || 'Recipient',
    parentName: normalizeString(recipient?.parentName),
    parentEmail: normalizeString(recipient?.parentEmail),
    status: normalizeString(recipient?.status) || 'unpaid',
    collectionMode: normalizeString(recipient?.collectionMode || recipient?.paymentMode),
    // Active checkout destinations are caller-bound bearer state. Always ask
    // the callable to resolve the current principal instead of exposing a
    // legacy URL read from the recipient document.
    checkoutUrl: '',
    checkoutStatus: normalizeString(recipient?.checkoutStatus),
    latestAuditId: recipient?.latestAuditId ?? null,
    amountDueCents,
    amountPaidCents,
    remainingBalanceCents: Number.isFinite(explicitBalance) ? Math.max(0, explicitBalance) : Math.max(0, amountDueCents - amountPaidCents),
    paymentLedger: Array.isArray(recipient?.paymentLedger) ? recipient.paymentLedger : []
  };
}

function toRosterPlayer(player: any): TeamFeeRosterPlayer {
  const parentContact = normalizeRosterPlayerParentContact(player);
  return {
    id: String(player?.id || ''),
    name: normalizeString(player?.name || player?.displayName) || 'Roster member',
    number: normalizeString(player?.number),
    parentName: parentContact.parentName,
    parentEmail: parentContact.parentEmail
  };
}

function normalizeRosterPlayerParentContact(player: any) {
  const privateParents = Array.isArray(player?.privateProfileParents) ? player.privateProfileParents : [];
  const publicParents = Array.isArray(player?.parents) ? player.parents : [];
  const parentRecords = privateParents.length > 0 ? privateParents : publicParents;
  const primaryParent = parentRecords.find((parent: any) => normalizeString(parent?.email || parent?.parentEmail || parent?.guardianEmail))
    || parentRecords[0]
    || {};
  const parentName = normalizeString(
    player?.parentName
    || player?.guardianName
    || player?.parent?.name
    || player?.guardian?.name
    || primaryParent.name
    || primaryParent.displayName
    || primaryParent.fullName
    || primaryParent.email
    || primaryParent.parentEmail
    || primaryParent.guardianEmail
  );
  const parentEmail = normalizeString(
    player?.parentEmail
    || player?.guardianEmail
    || player?.parent?.email
    || player?.guardian?.email
    || primaryParent.email
    || primaryParent.parentEmail
    || primaryParent.guardianEmail
  ).toLowerCase();

  return { parentName, parentEmail };
}

function assertInstallmentDraftMatchesTotal(installments: TeamFeeInstallmentDraft[], totalAmountCents: number) {
  let previousDueDate = '';
  const sum = installments.reduce((total, installment) => {
    const dueDate = normalizeString(installment.dueDate);
    if (!parseInstallmentDate(dueDate)) {
      throw new Error('Installment due dates must be valid dates.');
    }
    if (previousDueDate && dueDate <= previousDueDate) {
      throw new Error('Installment due dates must be in order.');
    }
    previousDueDate = dueDate;

    const amountCents = Number(installment.amountCents);
    if (!Number.isInteger(amountCents) || amountCents <= 0) {
      throw new Error('Installment amounts must be positive cents.');
    }
    return total + amountCents;
  }, 0);

  if (sum !== totalAmountCents) {
    throw new Error('Installments must add up to the total fee amount.');
  }
}
