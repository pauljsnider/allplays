// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TeamFees } from './TeamFees';
import type { TeamFeeManagementModel } from '../lib/teamFeesService';
import type { AuthState } from '../lib/types';

const teamFeesServiceMocks = vi.hoisted(() => ({
  buildTeamFeeInstallmentSchedule: vi.fn(({ amount, installmentCount, firstDueDate, intervalDays = 30 }: any) => {
    const totalAmountCents = Math.round(Number(String(amount || '').replace(/[$,]/g, '').trim()) * 100);
    const count = Number.parseInt(String(installmentCount || ''), 10);
    const interval = Number.parseInt(String(intervalDays || 30), 10);
    const baseAmountCents = Math.floor(totalAmountCents / count);
    const remainderCents = totalAmountCents % count;
    const firstDate = new Date(`${firstDueDate}T00:00:00.000Z`);
    const installments = Array.from({ length: count }, (_, index) => {
      const dueDate = new Date(firstDate.getTime());
      dueDate.setUTCDate(dueDate.getUTCDate() + (index * interval));
      return {
        installmentNumber: index + 1,
        amountCents: baseAmountCents + (index < remainderCents ? 1 : 0),
        dueDate: dueDate.toISOString().slice(0, 10),
        label: `Installment ${index + 1} of ${count}`
      };
    });

    return { totalAmountCents, installmentCount: count, intervalDays: interval, installments };
  }),
  buildTeamFeeFamilyPaymentUrl: vi.fn(({ teamId, batchId, recipientId }: any) => `https://allplays.ai/app/#/auth?next=${encodeURIComponent(`/parent-tools/fees?teamId=${teamId}&batchId=${batchId}&recipientId=${recipientId}`)}`),
  createTeamFeeBatchForApp: vi.fn(),
  loadTeamFeeManagementModel: vi.fn(),
  recordOfflineTeamFeePayment: vi.fn(),
  recordTeamFeeBalanceAdjustment: vi.fn(),
  recordOfflineTeamFeeRefund: vi.fn()
}));

const publicActionMocks = vi.hoisted(() => ({
  copyPublicText: vi.fn(),
  sharePublicUrl: vi.fn()
}));

vi.mock('../lib/teamFeesService', () => teamFeesServiceMocks);
vi.mock('../lib/publicActions', () => publicActionMocks);

const auth: AuthState = {
  user: {
    uid: 'coach-1',
    email: 'coach@example.com',
    displayName: 'Coach'
  } as any,
  profile: null,
  loading: false,
  error: null,
  roles: ['coach'],
  isParent: false,
  isCoach: true,
  isAdmin: false,
  isPlatformAdmin: false,
  refresh: vi.fn(),
  signOut: vi.fn()
};

function renderTeamFees(initialEntry = '/teams/team-1/fees/batch-1') {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <Routes>
        <Route path="/teams/:teamId/fees" element={<TeamFees auth={auth} />} />
        <Route path="/teams/:teamId/fees/:batchId" element={<TeamFees auth={auth} />} />
        <Route path="/teams/:teamId" element={<div>Team detail</div>} />
      </Routes>
    </MemoryRouter>
  );
}

function getRecipientCard(name: string) {
  const card = screen.getByText(name).closest('section');
  if (!card) throw new Error(`Recipient card not found for ${name}`);
  return card;
}

function openRecipientDetails(name: string) {
  const card = getRecipientCard(name);
  fireEvent.click(within(card).getByRole('button', { name: 'Open details' }));
  return card;
}

function buildRecipient(index: number, overrides: Record<string, any> = {}) {
  return {
    id: `recipient-${index}`,
    playerName: `Player ${index}`,
    parentName: `Parent ${index}`,
    parentEmail: `parent${index}@example.com`,
    status: 'unpaid',
    collectionMode: 'online_stripe',
    checkoutUrl: '',
    checkoutStatus: '',
    amountDueCents: 10000,
    amountPaidCents: 0,
    remainingBalanceCents: 10000,
    paymentLedger: [],
    ...overrides
  };
}

function buildManagementModel(recipient: Record<string, any>) {
  return {
    team: { id: 'team-1', name: 'Bears' },
    batches: [{ id: 'batch-1', title: 'Spring dues', dueDate: '2026-06-01', amountCents: 10000, status: 'open' }],
    selectedBatch: { id: 'batch-1', title: 'Spring dues', dueDate: '2026-06-01', amountCents: 10000, status: 'open' },
    canManageFees: true,
    rosterPlayers: [],
    recipients: [recipient]
  };
}

describe('TeamFees recipient queue', () => {
  afterEach(() => {
    delete window.__ALLPLAYS_CONFIG__;
    cleanup();
  });

  beforeEach(() => {
    window.__ALLPLAYS_CONFIG__ = { paymentsEnabled: true };
    vi.clearAllMocks();
    teamFeesServiceMocks.recordOfflineTeamFeePayment.mockReset();
    teamFeesServiceMocks.recordTeamFeeBalanceAdjustment.mockReset();
    teamFeesServiceMocks.recordOfflineTeamFeeRefund.mockReset();
    teamFeesServiceMocks.createTeamFeeBatchForApp.mockReset();
    teamFeesServiceMocks.buildTeamFeeFamilyPaymentUrl.mockReset();
    teamFeesServiceMocks.loadTeamFeeManagementModel.mockReset();
    teamFeesServiceMocks.recordOfflineTeamFeePayment.mockResolvedValue(undefined);
    teamFeesServiceMocks.recordTeamFeeBalanceAdjustment.mockResolvedValue(undefined);
    teamFeesServiceMocks.recordOfflineTeamFeeRefund.mockResolvedValue(undefined);
    teamFeesServiceMocks.createTeamFeeBatchForApp.mockResolvedValue({ id: 'batch-2' });
    teamFeesServiceMocks.buildTeamFeeFamilyPaymentUrl.mockImplementation(({ teamId, batchId, recipientId }: any) => `https://allplays.ai/app/#/auth?next=${encodeURIComponent(`/parent-tools/fees?teamId=${teamId}&batchId=${batchId}&recipientId=${recipientId}`)}`);
    publicActionMocks.copyPublicText.mockResolvedValue('copied');
    publicActionMocks.sharePublicUrl.mockResolvedValue('shared');
    teamFeesServiceMocks.loadTeamFeeManagementModel.mockResolvedValue({
      team: { id: 'team-1', name: 'Bears' },
      batches: [{ id: 'batch-1', title: 'Spring dues', dueDate: '2026-06-01', amountCents: 10000, status: 'open' }],
      selectedBatch: { id: 'batch-1', title: 'Spring dues', dueDate: '2026-06-01', amountCents: 10000, status: 'open' },
      canManageFees: true,
      rosterPlayers: [
        { id: 'unpaid-1', name: 'Unpaid Player', number: '4' },
        { id: 'partial-1', name: 'Partial Player', number: '8' },
        { id: 'paid-1', name: 'Paid Player', number: '12' }
      ],
      recipients: [
        {
          id: 'unpaid-1',
          playerName: 'Unpaid Player',
          parentName: 'Una Parent',
          parentEmail: 'una@example.com',
          status: 'unpaid',
          collectionMode: 'online_stripe',
          checkoutUrl: '',
          checkoutStatus: '',
          amountDueCents: 10000,
          amountPaidCents: 0,
          remainingBalanceCents: 10000,
          paymentLedger: []
        },
        {
          id: 'partial-1',
          playerName: 'Partial Player',
          parentName: 'Part Parent',
          parentEmail: 'part@example.com',
          status: 'partial',
          collectionMode: 'offline_manual',
          checkoutUrl: '',
          checkoutStatus: '',
          amountDueCents: 10000,
          amountPaidCents: 2500,
          remainingBalanceCents: 7500,
          paymentLedger: [{ type: 'offline_payment' }]
        },
        {
          id: 'paid-1',
          playerName: 'Paid Player',
          parentName: 'Pay Parent',
          parentEmail: 'pay@example.com',
          status: 'paid',
          collectionMode: 'online_stripe',
          checkoutUrl: '',
          checkoutStatus: 'paid',
          amountDueCents: 10000,
          amountPaidCents: 10000,
          remainingBalanceCents: 0,
          paymentLedger: [{ type: 'offline_payment' }]
        }
      ]
    });
  });

  it('shows compact unpaid and partial recipient rows without mounting editors by default', async () => {
    renderTeamFees();

    await screen.findByText('Unpaid Player');
    const queue = screen.getByLabelText('Actionable recipient list');
    expect(within(queue).getByText('Unpaid Player')).toBeTruthy();
    expect(within(queue).getByText('Partial Player')).toBeTruthy();
    expect(within(queue).queryByText('Paid Player')).toBeNull();
    expect(within(queue).getAllByRole('button', { name: 'Open details' })).toHaveLength(2);
    expect(within(queue).queryByRole('button', { name: 'Record payment' })).toBeNull();
    expect(within(queue).queryByRole('button', { name: 'Save adjustment' })).toBeNull();
    expect(within(queue).queryByRole('button', { name: 'Record refund' })).toBeNull();
    expect(screen.queryByDisplayValue('100.00')).toBeNull();
    expect(screen.queryByDisplayValue('75.00')).toBeNull();

    const unpaidCard = openRecipientDetails('Unpaid Player');
    expect(within(unpaidCard).getByRole('button', { name: 'Record payment' })).toBeTruthy();
    expect(within(unpaidCard).getByRole('button', { name: 'Save adjustment' })).toBeTruthy();
    expect(within(unpaidCard).getByRole('button', { name: 'Share family payment link' })).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Record payment' })).toHaveLength(1);
  });

  it('renders 100 recipients with correct totals and actions without admin billing data', async () => {
    teamFeesServiceMocks.loadTeamFeeManagementModel.mockResolvedValue({
      team: { id: 'team-1', name: 'Bears' },
      batches: [{ id: 'batch-1', title: 'Spring dues', dueDate: '2026-06-01', amountCents: 10000, status: 'open' }],
      selectedBatch: { id: 'batch-1', title: 'Spring dues', dueDate: '2026-06-01', amountCents: 10000, status: 'open' },
      canManageFees: true,
      rosterPlayers: [],
      recipients: Array.from({ length: 100 }, (_, index) => buildRecipient(index + 1, {
        status: 'partial',
        amountPaidCents: 2500,
        remainingBalanceCents: 7500,
        paymentLedger: [{ type: 'offline_payment', amountCents: 2500 }]
      }))
    });

    renderTeamFees();

    expect(await screen.findByText('Player 1')).toBeTruthy();
    expect(screen.getByText('Player 100')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Open details' })).toHaveLength(100);
    expect(screen.getByText('$10,000.00')).toBeTruthy();
    expect(screen.getByText('$2,500.00')).toBeTruthy();
    expect(screen.getByText('$7,500.00')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Record payment' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save adjustment' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Share family payment link' })).toBeNull();

    const recipientCard = openRecipientDetails('Player 1');
    expect(within(recipientCard).getByRole('button', { name: 'Record payment' })).toBeTruthy();
    expect(within(recipientCard).getByRole('button', { name: 'Save adjustment' })).toBeTruthy();
    expect(within(recipientCard).getByRole('button', { name: 'Record refund' })).toBeTruthy();
    expect(within(recipientCard).getByRole('button', { name: 'Share family payment link' })).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Record payment' })).toHaveLength(1);
  });

  it('unmounts inactive recipient editors while preserving typed drafts', async () => {
    renderTeamFees();

    await screen.findByText('Unpaid Player');
    const unpaidCard = openRecipientDetails('Unpaid Player');
    fireEvent.change(within(unpaidCard).getByDisplayValue('100.00'), { target: { value: '42.25' } });
    fireEvent.change(within(unpaidCard).getByPlaceholderText('25.00 or -10.00'), { target: { value: '5.00' } });

    const partialCard = openRecipientDetails('Partial Player');
    expect(within(partialCard).getByRole('button', { name: 'Record payment' })).toBeTruthy();
    expect(within(unpaidCard).queryByRole('button', { name: 'Record payment' })).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Record payment' })).toHaveLength(1);

    fireEvent.click(within(unpaidCard).getByRole('button', { name: 'Open details' }));
    expect(within(unpaidCard).getByDisplayValue('42.25')).toBeTruthy();
    expect(within(unpaidCard).getByDisplayValue('5.00')).toBeTruthy();
  });

  it('shares a family sign-in link without creating or exposing a staff-owned provider checkout', async () => {
    const poisonedProviderUrl = 'https://checkout.stripe.com/c/pay/staff-owned';
    const familyPaymentUrl = 'https://allplays.ai/app/#/auth?next=%2Fparent-tools%2Ffees%3FteamId%3Dteam-1%26batchId%3Dbatch-1%26recipientId%3Drecipient-1';
    teamFeesServiceMocks.loadTeamFeeManagementModel.mockResolvedValue(buildManagementModel(buildRecipient(1, {
      playerName: 'Pat Star',
      checkoutUrl: poisonedProviderUrl,
      checkoutStatus: 'open'
    })));
    teamFeesServiceMocks.buildTeamFeeFamilyPaymentUrl.mockReturnValue(familyPaymentUrl);

    renderTeamFees();

    await screen.findByText('Pat Star');
    const recipientCard = openRecipientDetails('Pat Star');
    fireEvent.click(within(recipientCard).getByRole('button', { name: 'Share family payment link' }));

    expect(await screen.findByText('Shared payment sign-in link for Pat Star.')).toBeTruthy();
    expect(teamFeesServiceMocks.buildTeamFeeFamilyPaymentUrl).toHaveBeenCalledWith({
      teamId: 'team-1',
      batchId: 'batch-1',
      recipientId: 'recipient-1'
    });
    expect(publicActionMocks.sharePublicUrl).toHaveBeenCalledWith({
      title: 'Pat Star fee payment',
      text: 'Sign in to ALL PLAYS to review and pay this team fee.',
      url: familyPaymentUrl,
      clipboardText: familyPaymentUrl
    });
    expect(publicActionMocks.sharePublicUrl).not.toHaveBeenCalledWith(expect.objectContaining({ url: poisonedProviderUrl }));
  });

  it('copies only the family sign-in link', async () => {
    const familyPaymentUrl = 'https://allplays.ai/app/#/auth?next=%2Fparent-tools%2Ffees%3FteamId%3Dteam-1%26batchId%3Dbatch-1%26recipientId%3Drecipient-1';
    teamFeesServiceMocks.loadTeamFeeManagementModel.mockResolvedValue(buildManagementModel(buildRecipient(1, {
      playerName: 'Pat Star'
    })));
    teamFeesServiceMocks.buildTeamFeeFamilyPaymentUrl.mockReturnValue(familyPaymentUrl);

    renderTeamFees();

    await screen.findByText('Pat Star');
    const recipientCard = openRecipientDetails('Pat Star');
    fireEvent.click(within(recipientCard).getByRole('button', { name: 'Copy family payment link' }));

    expect(await screen.findByText('Copied payment sign-in link for Pat Star.')).toBeTruthy();
    expect(publicActionMocks.copyPublicText).toHaveBeenCalledWith(familyPaymentUrl);
  });

  it('keeps payment-link generation failures recoverable without invoking public actions', async () => {
    teamFeesServiceMocks.loadTeamFeeManagementModel.mockResolvedValue(buildManagementModel(buildRecipient(1, {
      playerName: 'Pat Star'
    })));
    teamFeesServiceMocks.buildTeamFeeFamilyPaymentUrl.mockImplementation(() => {
      throw new Error('Missing required fields for the family payment link.');
    });

    renderTeamFees();

    await screen.findByText('Pat Star');
    const recipientCard = openRecipientDetails('Pat Star');
    fireEvent.click(within(recipientCard).getByRole('button', { name: 'Share family payment link' }));

    expect(await within(recipientCard).findByText('Missing required fields for the family payment link.')).toBeTruthy();
    expect(publicActionMocks.sharePublicUrl).not.toHaveBeenCalled();
    expect(publicActionMocks.copyPublicText).not.toHaveBeenCalled();
    expect(within(recipientCard).getByRole('button', { name: 'Share family payment link' })).not.toBeDisabled();
  });

  it('creates a fee batch from the native form using selected roster recipients', async () => {
    teamFeesServiceMocks.loadTeamFeeManagementModel.mockResolvedValue({
      team: { id: 'team-1', name: 'Bears' },
      batches: [],
      selectedBatch: null,
      canManageFees: true,
      rosterPlayers: [
        { id: 'player-1', name: 'Pat Star', number: '12' },
        { id: 'player-2', name: 'Chris Doe', number: '7' }
      ],
      recipients: []
    });

    renderTeamFees('/teams/team-1/fees');

    fireEvent.change(await screen.findByPlaceholderText('Tournament dues'), { target: { value: 'Bus fee' } });
    fireEvent.change(screen.getByPlaceholderText('25.00'), { target: { value: '15.00' } });
    fireEvent.click(screen.getByRole('checkbox', { name: /Charge the whole roster/ }));
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Pat Star · #12' }));
    fireEvent.click(screen.getByRole('button', { name: 'Create fee batch' }));

    expect(await screen.findByText('Created fee batch Bus fee.')).toBeTruthy();
    expect(teamFeesServiceMocks.createTeamFeeBatchForApp).toHaveBeenCalledWith(expect.objectContaining({
      teamId: 'team-1',
      title: 'Bus fee',
      amount: '15.00',
      applyToWholeRoster: false,
      recipientIds: ['player-1']
    }));
  });

  it('creates a fee batch with a generated installment schedule from the native form', async () => {
    teamFeesServiceMocks.loadTeamFeeManagementModel.mockResolvedValue({
      team: { id: 'team-1', name: 'Bears' },
      batches: [],
      selectedBatch: null,
      canManageFees: true,
      rosterPlayers: [
        { id: 'player-1', name: 'Pat Star', number: '12' }
      ],
      recipients: []
    });

    renderTeamFees('/teams/team-1/fees');

    fireEvent.change(await screen.findByPlaceholderText('Tournament dues'), { target: { value: 'Season dues' } });
    fireEvent.change(screen.getByPlaceholderText('25.00'), { target: { value: '100.01' } });
    fireEvent.change(screen.getByLabelText('Due date'), { target: { value: '2026-07-15' } });
    fireEvent.click(screen.getByRole('checkbox', { name: /Add installment schedule/ }));
    fireEvent.change(screen.getByLabelText('Installments'), { target: { value: '3' } });
    fireEvent.change(screen.getByLabelText('First due date'), { target: { value: '2026-07-15' } });
    fireEvent.change(screen.getByLabelText('Days apart'), { target: { value: '14' } });

    const preview = screen.getByLabelText('Installment schedule preview');
    expect(within(preview).getByText('Installment 1 of 3')).toBeTruthy();
    expect(within(preview).getAllByText('$33.34')).toHaveLength(2);
    expect(within(preview).getByText('$33.33')).toBeTruthy();
    expect(within(preview).getByText('Due 2026-08-12')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Create fee batch' }));

    expect(await screen.findByText('Created fee batch Season dues.')).toBeTruthy();
    expect(teamFeesServiceMocks.createTeamFeeBatchForApp).toHaveBeenCalledWith(expect.objectContaining({
      teamId: 'team-1',
      title: 'Season dues',
      amount: '100.01',
      dueDate: '2026-07-15',
      installmentPlan: {
        installmentCount: '3',
        firstDueDate: '2026-07-15',
        intervalDays: '14'
      },
      applyToWholeRoster: true
    }));
  });

  it('shows an actionable whole-roster limit error without success navigation and remains retryable', async () => {
    teamFeesServiceMocks.loadTeamFeeManagementModel.mockResolvedValue({
      team: { id: 'team-1', name: 'Bears' },
      batches: [],
      selectedBatch: null,
      canManageFees: true,
      rosterPlayers: Array.from({ length: 500 }, (_, index) => ({
        id: `player-${index + 1}`,
        name: `Player ${index + 1}`,
        number: ''
      })),
      recipients: []
    });
    teamFeesServiceMocks.createTeamFeeBatchForApp.mockRejectedValueOnce(
      new Error('A fee batch can include at most 499 recipients. Split the roster into smaller fee batches and try again.')
    );

    renderTeamFees('/teams/team-1/fees');

    const titleInput = await screen.findByPlaceholderText('Tournament dues');
    fireEvent.change(titleInput, { target: { value: 'Large roster fee' } });
    fireEvent.change(screen.getByPlaceholderText('25.00'), { target: { value: '10.00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create fee batch' }));

    expect(await screen.findByText('A fee batch can include at most 499 recipients. Split the roster into smaller fee batches and try again.')).toBeTruthy();
    expect(screen.queryByText(/Created fee batch/)).toBeNull();
    expect(screen.getByPlaceholderText('Tournament dues')).toHaveValue('Large roster fee');
    expect(screen.getByRole('button', { name: 'Create fee batch' })).not.toBeDisabled();

    teamFeesServiceMocks.createTeamFeeBatchForApp.mockResolvedValueOnce({ id: 'batch-retry' });
    fireEvent.click(screen.getByRole('button', { name: 'Create fee batch' }));
    expect(await screen.findByText('Created fee batch Large roster fee.')).toBeTruthy();
  });

  it('keeps paid recipient controls unmounted until the paid section and recipient are opened', async () => {
    renderTeamFees();

    const paidSection = await screen.findByText('Paid recipients (1)');
    const reviewCard = paidSection.closest('details');
    expect(reviewCard).not.toBeNull();
    if (!reviewCard) throw new Error('Paid recipients details not found');

    expect(within(reviewCard).queryByText('Paid Player')).toBeNull();
    expect(within(reviewCard).queryByRole('button', { name: 'Save adjustment' })).toBeNull();
    expect(within(reviewCard).queryByRole('button', { name: 'Record refund' })).toBeNull();

    fireEvent.click(paidSection);
    expect(within(reviewCard).getByText('Paid Player')).toBeTruthy();
    expect(within(reviewCard).queryByRole('button', { name: 'Save adjustment' })).toBeNull();
    expect(within(reviewCard).queryByRole('button', { name: 'Record refund' })).toBeNull();

    fireEvent.click(within(reviewCard).getByRole('button', { name: 'Open details' }));
    expect(within(reviewCard).queryByRole('button', { name: 'Record payment' })).toBeNull();
    expect(within(reviewCard).queryByText('Record offline payment')).toBeNull();
    expect(within(reviewCard).getByRole('button', { name: 'Save adjustment' })).toBeTruthy();
    expect(within(reviewCard).getByRole('button', { name: 'Record refund' })).toBeTruthy();
    expect(within(reviewCard).getByText('Positive credits reduce what is owed. Negative charges increase it.')).toBeTruthy();
  });

  it('submits a recipient refund and refreshes the totals in place', async () => {
    teamFeesServiceMocks.loadTeamFeeManagementModel
      .mockResolvedValueOnce({
        team: { id: 'team-1', name: 'Bears' },
        batches: [{ id: 'batch-1', title: 'Spring dues', dueDate: '2026-06-01', amountCents: 10000, status: 'open' }],
        selectedBatch: { id: 'batch-1', title: 'Spring dues', dueDate: '2026-06-01', amountCents: 10000, status: 'open' },
        canManageFees: true,
        recipients: [{
          id: 'recipient-1',
          playerName: 'Pat Star',
          parentName: 'Pat Parent',
          parentEmail: 'pat@example.com',
          status: 'paid',
          amountDueCents: 10000,
          amountPaidCents: 10000,
          remainingBalanceCents: 0,
          paymentLedger: []
        }]
      })
      .mockResolvedValueOnce({
        team: { id: 'team-1', name: 'Bears' },
        batches: [{ id: 'batch-1', title: 'Spring dues', dueDate: '2026-06-01', amountCents: 10000, status: 'open' }],
        selectedBatch: { id: 'batch-1', title: 'Spring dues', dueDate: '2026-06-01', amountCents: 10000, status: 'open' },
        canManageFees: true,
        recipients: [{
          id: 'recipient-1',
          playerName: 'Pat Star',
          parentName: 'Pat Parent',
          parentEmail: 'pat@example.com',
          status: 'partial',
          amountDueCents: 10000,
          amountPaidCents: 7500,
          remainingBalanceCents: 2500,
          paymentLedger: [{ type: 'offline_refund' }]
        }]
      });

    renderTeamFees();

    await screen.findByText('Paid recipients (1)');
    fireEvent.click(screen.getByText('Paid recipients (1)'));
    const recipientCard = openRecipientDetails('Pat Star');
    fireEvent.click(within(recipientCard).getByRole('button', { name: 'Record refund' }));
    fireEvent.change(screen.getByDisplayValue('Full refund'), { target: { value: 'partial' } });
    fireEvent.change(screen.getByPlaceholderText('100.00'), { target: { value: '25.00' } });
    fireEvent.change(screen.getByDisplayValue('Select method'), { target: { value: 'cash' } });
    fireEvent.change(screen.getByPlaceholderText('Why this was refunded and how it was handled'), { target: { value: 'Refunded at the field' } });
    fireEvent.click(screen.getByRole('button', { name: 'Submit refund' }));

    expect(await screen.findByText('Recorded partial refund for Pat Star.')).toBeTruthy();
    expect(teamFeesServiceMocks.recordOfflineTeamFeeRefund).toHaveBeenCalledWith(expect.objectContaining({
      teamId: 'team-1',
      batchId: 'batch-1',
      refundType: 'partial',
      amount: '25.00',
      method: 'cash',
      note: 'Refunded at the field'
    }));
    expect((await screen.findAllByText('$25.00')).length).toBeGreaterThan(0);
  });

  it('keeps the refund form open and shows validation errors when a refund is invalid', async () => {
    teamFeesServiceMocks.recordOfflineTeamFeeRefund.mockRejectedValue(new Error('Select cash or check as the refund method.'));

    renderTeamFees();

    await screen.findByText('Partial Player');
    const recipientCard = openRecipientDetails('Partial Player');

    fireEvent.click(within(recipientCard).getByRole('button', { name: 'Record refund' }));
    fireEvent.change(within(recipientCard).getByPlaceholderText('Why this was refunded and how it was handled'), { target: { value: 'Need to fix overcollection' } });
    fireEvent.click(within(recipientCard).getByRole('button', { name: 'Submit refund' }));

    expect(await screen.findByText('Select cash or check as the refund method.')).toBeTruthy();
    expect(within(recipientCard).getByRole('button', { name: 'Submit refund' })).toBeTruthy();
  });

  it('submits one recipient adjustment and refreshes the totals in place', async () => {
    teamFeesServiceMocks.loadTeamFeeManagementModel
      .mockResolvedValueOnce({
        team: { id: 'team-1', name: 'Bears' },
        batches: [{ id: 'batch-1', title: 'Spring dues', dueDate: '2026-06-01', amountCents: 10000, status: 'open' }],
        selectedBatch: { id: 'batch-1', title: 'Spring dues', dueDate: '2026-06-01', amountCents: 10000, status: 'open' },
        canManageFees: true,
        recipients: [{
          id: 'recipient-1',
          playerName: 'Pat Star',
          parentName: 'Pat Parent',
          parentEmail: 'pat@example.com',
          status: 'unpaid',
          amountDueCents: 10000,
          amountPaidCents: 0,
          remainingBalanceCents: 10000,
          paymentLedger: []
        }]
      })
      .mockResolvedValueOnce({
        team: { id: 'team-1', name: 'Bears' },
        batches: [{ id: 'batch-1', title: 'Spring dues', dueDate: '2026-06-01', amountCents: 10000, status: 'open' }],
        selectedBatch: { id: 'batch-1', title: 'Spring dues', dueDate: '2026-06-01', amountCents: 10000, status: 'open' },
        canManageFees: true,
        recipients: [{
          id: 'recipient-1',
          playerName: 'Pat Star',
          parentName: 'Pat Parent',
          parentEmail: 'pat@example.com',
          status: 'unpaid',
          amountDueCents: 7500,
          amountPaidCents: 0,
          remainingBalanceCents: 7500,
          paymentLedger: [{ type: 'balance_adjustment', reason: 'Scholarship credit' }]
        }]
      });

    renderTeamFees();

    await screen.findByText('Pat Star');
    const recipientCard = openRecipientDetails('Pat Star');
    fireEvent.change(within(recipientCard).getByPlaceholderText('25.00 or -10.00'), { target: { value: '25.00' } });
    fireEvent.change(within(recipientCard).getByPlaceholderText('Scholarship credit, late fee, correction...'), { target: { value: 'Scholarship credit' } });
    fireEvent.click(within(recipientCard).getByRole('button', { name: 'Save adjustment' }));

    expect(await screen.findByText('Adjusted Pat Star by +$25.00.')).toBeTruthy();
    expect(teamFeesServiceMocks.recordTeamFeeBalanceAdjustment).toHaveBeenCalledWith(expect.objectContaining({
      teamId: 'team-1',
      batchId: 'batch-1',
      amount: '25.00',
      note: 'Scholarship credit'
    }));
    expect((await screen.findAllByText('$75.00')).length).toBeGreaterThan(0);
  });

  it('disables both payment and adjustment controls while a recipient payment is submitting', async () => {
    let resolvePayment: (() => void) | null = null;
    teamFeesServiceMocks.recordOfflineTeamFeePayment.mockImplementation(
      () => new Promise<void>((resolve) => {
        resolvePayment = resolve;
      })
    );

    renderTeamFees();

    await screen.findByText('Unpaid Player');
    const recipientCard = openRecipientDetails('Unpaid Player');

    fireEvent.click(within(recipientCard).getByRole('button', { name: 'Record payment' }));

    expect((await within(recipientCard).findByRole('button', { name: 'Recording...' })).hasAttribute('disabled')).toBe(true);
    expect(within(recipientCard).getByRole('button', { name: 'Save adjustment' }).hasAttribute('disabled')).toBe(true);
    expect(within(recipientCard).getByDisplayValue('100.00').hasAttribute('disabled')).toBe(true);
    expect(within(recipientCard).getByPlaceholderText('25.00 or -10.00').hasAttribute('disabled')).toBe(true);

    await act(async () => {
      resolvePayment?.();
      await Promise.resolve();
    });
  });

  it.each([true, false])('reconciles by read only after a confirmed (%s) or unconfirmed cash save', async (confirmed) => {
    const service = teamFeesServiceMocks;
    const initial: TeamFeeManagementModel = await service.loadTeamFeeManagementModel();
    service.loadTeamFeeManagementModel.mockClear();
    if (confirmed) service.loadTeamFeeManagementModel.mockResolvedValueOnce(initial).mockRejectedValueOnce(new Error('Offline'));
    else service.recordOfflineTeamFeePayment.mockRejectedValueOnce(new Error('Response lost'));

    renderTeamFees();
    await screen.findByText('Partial Player');
    const card = openRecipientDetails('Partial Player');
    const button = within(card).getByRole('button', { name: 'Record payment' });
    const form = button.closest('form')!;
    fireEvent.change(within(card).getByLabelText('Payment amount'), { target: { value: '2.00' } });
    fireEvent.change(within(card).getByLabelText('Payment note'), { target: { value: 'Cash' } });
    fireEvent.submit(form);
    fireEvent.submit(form);

    expect(await screen.findByText(confirmed
      ? 'Payment recorded. Refresh to see the balance.'
      : 'Payment not confirmed. Refresh to check the balance before retrying.')).toBeVisible();
    expect(button).toBeDisabled();
    fireEvent.submit(form);
    expect(service.recordOfflineTeamFeePayment).toHaveBeenCalledTimes(1);

    service.loadTeamFeeManagementModel.mockResolvedValueOnce({
      ...initial,
      recipients: initial.recipients.map((recipient) => recipient.id === 'partial-1'
        ? { ...recipient, amountPaidCents: 2700, remainingBalanceCents: 7300, latestAuditId: 'credit-1' }
        : recipient)
    });
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await screen.findByDisplayValue('73.00');
    expect(within(card).getByLabelText('Payment note')).toHaveValue('');
    expect(service.loadTeamFeeManagementModel).toHaveBeenLastCalledWith('team-1', 'batch-1', expect.anything(), true);
    expect(service.recordOfflineTeamFeePayment).toHaveBeenCalledTimes(1);
  });

  it('shows the access guard instead of rendering adjustment controls for unauthorized users', async () => {
    teamFeesServiceMocks.loadTeamFeeManagementModel.mockResolvedValue({
      team: { id: 'team-1', name: 'Bears' },
      batches: [],
      selectedBatch: null,
      canManageFees: false,
      recipients: []
    });

    renderTeamFees();

    expect(await screen.findByText('Admin access required')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Save adjustment' })).toBeNull();
  });

  it('renders the empty recipient state when a manageable team has no fee recipients', async () => {
    teamFeesServiceMocks.loadTeamFeeManagementModel.mockResolvedValue({
      team: { id: 'team-1', name: 'Bears' },
      batches: [],
      selectedBatch: null,
      canManageFees: true,
      rosterPlayers: [],
      recipients: []
    });

    renderTeamFees('/teams/team-1/fees');

    expect(await screen.findByText('No fee recipients')).toBeTruthy();
    expect(screen.getByText('Create a fee batch above, then record offline payments, refunds, or adjustments here.')).toBeTruthy();
  });

  it('retries a retryable team fee load failure from the shared error state', async () => {
    teamFeesServiceMocks.loadTeamFeeManagementModel
      .mockRejectedValueOnce(new Error('Team fees temporarily unavailable.'))
      .mockResolvedValueOnce({
        team: { id: 'team-1', name: 'Bears' },
        batches: [],
        selectedBatch: null,
        canManageFees: true,
        rosterPlayers: [],
        recipients: []
      });

    renderTeamFees('/teams/team-1/fees');

    expect(await screen.findByText('Team fees temporarily unavailable.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

    expect(await screen.findByRole('heading', { name: 'Manage fee balances' })).toBeTruthy();
    expect(teamFeesServiceMocks.loadTeamFeeManagementModel).toHaveBeenCalledTimes(2);
  });
});
