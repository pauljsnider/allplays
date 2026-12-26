import { beforeEach, describe, expect, it, vi } from 'vitest';

const dbMocks = vi.hoisted(() => ({
    createTeamFeeBatch: vi.fn(),
    getPlayers: vi.fn(),
    getTeam: vi.fn(),
    listTeamFeeBatches: vi.fn(),
    listTeamFeeRecipients: vi.fn(),
    updateTeamFeeRecipient: vi.fn()
}));

vi.mock('../../js/db.js', () => dbMocks);
vi.mock('../../js/team-access.js', () => ({
    hasFullTeamAccess: (user: any, team: any) => Boolean(user?.isAdmin || user?.uid === team?.ownerId)
}));

import {
    createTeamFeeBatchForApp,
    buildBalanceAdjustmentUpdate,
    buildTeamFeeInstallmentDraft,
    buildOfflineTeamFeeRefundUpdate,
    buildTeamFeeInstallmentSchedule,
    buildManualPaymentUpdate,
    buildTeamFeeFamilyPaymentUrl,
    loadTeamFeeManagementModel,
    recordOfflineTeamFeePayment,
    recordOfflineTeamFeeRefund,
    recordTeamFeeBalanceAdjustment
} from '../../apps/app/src/lib/teamFeesService.ts';

describe('React app team fee offline payment service', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('builds a partial offline payment update with the legacy ledger shape', () => {
        const update = buildManualPaymentUpdate({
            amount: '25.00',
            date: '2026-05-28',
            note: 'Check 1001',
            actorId: 'coach-1',
            currentBalanceCents: 10000,
            currentPaidCents: 5000
        });

        expect(update).toMatchObject({
            status: 'partial',
            amountPaidCents: 7500,
            remainingBalanceCents: 2500,
            paidAt: null,
            manualPayment: {
                amountPaidCents: 2500,
                paidAt: '2026-05-28'
            }
        });
        expect(update.ledgerEntries).toEqual([
            expect.objectContaining({
                type: 'offline_payment',
                amountCents: 2500,
                paymentDate: '2026-05-28'
            })
        ]);
        expect(update.adminBilling).toEqual(expect.objectContaining({
            type: 'offline_payment',
            amountPaidCents: 2500,
            paidAt: '2026-05-28',
            note: 'Check 1001',
            recordedBy: 'coach-1'
        }));
    });

    it('builds a paid update when payment exactly covers the remaining balance', () => {
        const update = buildManualPaymentUpdate({
            amount: '25.00',
            date: '2026-05-28',
            currentBalanceCents: 5000,
            currentPaidCents: 2500
        });

        expect(update.status).toBe('paid');
        expect(update.amountPaidCents).toBe(5000);
        expect(update.remainingBalanceCents).toBe(0);
        expect(update.paidAt).toBe('2026-05-28');
    });

    it('rejects invalid amount and missing payment date', () => {
        expect(() => buildManualPaymentUpdate({ amount: '-0.01', date: '2026-05-28' })).toThrow('greater than $0');
        expect(() => buildManualPaymentUpdate({ amount: '0', date: '2026-05-28' })).toThrow('greater than $0');
        expect(() => buildManualPaymentUpdate({ amount: '-1.00', date: '2026-05-28' })).toThrow('greater than $0');
        expect(() => buildManualPaymentUpdate({ amount: '5.00', date: '' })).toThrow('payment date');
    });

    it('rejects offline payments larger than the remaining balance', () => {
        expect(() => buildManualPaymentUpdate({
            amount: '25.01',
            date: '2026-06-09',
            currentBalanceCents: 2500,
            currentPaidCents: 0
        })).toThrow('cannot exceed the remaining balance');

        expect(() => buildManualPaymentUpdate({
            amount: '10.01',
            date: '2026-06-09',
            currentBalanceCents: 2500,
            currentPaidCents: 1500
        })).toThrow('cannot exceed the remaining balance');
    });

    it('treats positive adjustments as credits that reduce the amount owed', () => {
        const update = buildBalanceAdjustmentUpdate({
            amount: '20.00',
            note: 'Scholarship credit',
            actorId: 'coach-1',
            currentBalanceCents: 15000,
            currentPaidCents: 2500
        });

        expect(update).toMatchObject({
            status: 'partial',
            amountDueCents: 13000,
            remainingBalanceCents: 10500,
            adjustment: {
                amountCents: 2000,
                previousAmountDueCents: 15000,
                amountDueCents: 13000
            }
        });
        expect(update.ledgerEntries).toEqual([
            expect.objectContaining({
                type: 'balance_adjustment',
                amountCents: 2000,
                previousAmountDueCents: 15000,
                amountDueCents: 13000
            })
        ]);
        expect(update.adminBilling).toEqual(expect.objectContaining({
            type: 'balance_adjustment',
            amountCents: 2000,
            previousAmountDueCents: 15000,
            amountDueCents: 13000,
            reason: 'Scholarship credit',
            adjustedBy: 'coach-1'
        }));
    });

    it('treats negative adjustments as charges that increase the amount owed', () => {
        const update = buildBalanceAdjustmentUpdate({
            amount: '-5.00',
            note: 'Late fee',
            actorId: 'coach-1',
            currentBalanceCents: 15000,
            currentPaidCents: 0
        });

        expect(update.status).toBe('unpaid');
        expect(update.amountDueCents).toBe(15500);
        expect(update.remainingBalanceCents).toBe(15500);
        expect(update.adjustment.amountCents).toBe(-500);
    });

    it('rejects zero adjustments and missing reasons', () => {
        expect(() => buildBalanceAdjustmentUpdate({ amount: '0', note: 'No-op' })).toThrow('positive or negative adjustment');
        expect(() => buildBalanceAdjustmentUpdate({ amount: '', note: 'No-op' })).toThrow('positive or negative adjustment');
        expect(() => buildBalanceAdjustmentUpdate({ amount: '5.00', note: '' })).toThrow('adjustment reason');
    });

    it('builds partial offline refunds with the legacy ledger shape', () => {
        const update = buildOfflineTeamFeeRefundUpdate({
            refundType: 'partial',
            amount: '15.00',
            method: 'check',
            note: 'Parent returned duplicate cash payment',
            actorId: 'coach-1',
            currentBalanceCents: 10000,
            currentPaidCents: 8000
        });

        expect(update).toMatchObject({
            status: 'partial',
            amountPaidCents: 6500,
            remainingBalanceCents: 3500,
            paidAt: null,
            refunded: {
                amountCents: 1500,
                refundType: 'partial',
                refundMethod: 'check'
            }
        });
        expect(update.ledgerEntries).toEqual([
            expect.objectContaining({
                type: 'offline_refund',
                amountCents: -1500,
                refundAmountCents: 1500,
                refundType: 'partial',
                refundMethod: 'check',
                methodLabel: 'Check'
            })
        ]);
        expect(update.adminBilling).toEqual(expect.objectContaining({
            type: 'offline_refund',
            refundAmountCents: 1500,
            refundType: 'partial',
            refundMethod: 'check',
            methodLabel: 'Check',
            note: 'Parent returned duplicate cash payment',
            recordedBy: 'coach-1'
        }));
    });

    it('builds full offline refunds back to unpaid', () => {
        const update = buildOfflineTeamFeeRefundUpdate({
            refundType: 'full',
            method: 'cash',
            note: 'Cash refund at practice',
            currentBalanceCents: 10000,
            currentPaidCents: 10000
        });

        expect(update.status).toBe('unpaid');
        expect(update.amountPaidCents).toBe(0);
        expect(update.remainingBalanceCents).toBe(10000);
        expect(update.paidAt).toBeNull();
    });

    it('rejects invalid offline refund input', () => {
        expect(() => buildOfflineTeamFeeRefundUpdate({
            refundType: 'partial',
            amount: '0',
            method: 'cash',
            note: 'Zero refund',
            currentBalanceCents: 10000,
            currentPaidCents: 5000
        })).toThrow('greater than $0');
        expect(() => buildOfflineTeamFeeRefundUpdate({
            refundType: 'partial',
            amount: '60.00',
            method: 'cash',
            note: 'Too much',
            currentBalanceCents: 10000,
            currentPaidCents: 5000
        })).toThrow('cannot exceed');
        expect(() => buildOfflineTeamFeeRefundUpdate({
            refundType: 'full',
            method: '',
            note: 'Missing method',
            currentBalanceCents: 10000,
            currentPaidCents: 5000
        })).toThrow('Select cash or check');
        expect(() => buildOfflineTeamFeeRefundUpdate({
            refundType: 'full',
            method: 'cash',
            note: '',
            currentBalanceCents: 10000,
            currentPaidCents: 5000
        })).toThrow('admin note');
    });

    it('builds rounded installment previews for payment plan setup', () => {
        const preview = buildTeamFeeInstallmentSchedule({
            amount: '100.01',
            installmentCount: 3,
            firstDueDate: '2026-07-15',
            intervalDays: 14
        });

        expect(preview).toEqual({
            totalAmountCents: 10001,
            installmentCount: 3,
            intervalDays: 14,
            installments: [
                { installmentNumber: 1, amountCents: 3334, dueDate: '2026-07-15', label: 'Installment 1 of 3' },
                { installmentNumber: 2, amountCents: 3334, dueDate: '2026-07-29', label: 'Installment 2 of 3' },
                { installmentNumber: 3, amountCents: 3333, dueDate: '2026-08-12', label: 'Installment 3 of 3' }
            ]
        });
    });

    it('serializes installment previews to the legacy fee draft shape', () => {
        const draftInstallments = buildTeamFeeInstallmentDraft({
            amount: '100.01',
            installmentCount: 3,
            firstDueDate: '2026-07-15',
            intervalDays: 14
        });

        expect(draftInstallments).toEqual([
            { dueDate: '2026-07-15', amountCents: 3334 },
            { dueDate: '2026-07-29', amountCents: 3334 },
            { dueDate: '2026-08-12', amountCents: 3333 }
        ]);
        expect(draftInstallments[0]).not.toHaveProperty('label');
    });

    it('defaults null installment spacing to 30 days', () => {
        const preview = buildTeamFeeInstallmentSchedule({
            amount: '90.00',
            installmentCount: 3,
            firstDueDate: '2026-07-15',
            intervalDays: null
        });

        expect(preview.intervalDays).toBe(30);
        expect(preview.installments.map((installment) => installment.dueDate)).toEqual([
            '2026-07-15',
            '2026-08-14',
            '2026-09-13'
        ]);
    });

    it('rejects invalid installment plan inputs', () => {
        expect(() => buildTeamFeeInstallmentSchedule({
            amount: '0',
            installmentCount: 3,
            firstDueDate: '2026-07-15'
        })).toThrow('greater than $0');
        expect(() => buildTeamFeeInstallmentSchedule({
            amount: '100.00',
            installmentCount: 1,
            firstDueDate: '2026-07-15'
        })).toThrow('between 2 and 12');
        expect(() => buildTeamFeeInstallmentSchedule({
            amount: '100.00',
            installmentCount: 3,
            firstDueDate: '2026-02-31'
        })).toThrow('valid first installment due date');
        expect(() => buildTeamFeeInstallmentSchedule({
            amount: '100.00',
            installmentCount: 3,
            firstDueDate: '2026-07-15',
            intervalDays: 0
        })).toThrow('between 1 and 366 days');
    });

    it('keeps installment balance math correct after a partial payment and adjustment', () => {
        const installments = buildTeamFeeInstallmentDraft({
            amount: '100.00',
            installmentCount: 4,
            firstDueDate: '2026-07-01',
            intervalDays: 30
        });

        expect(installments.map((installment) => installment.amountCents)).toEqual([2500, 2500, 2500, 2500]);

        const paymentUpdate = buildManualPaymentUpdate({
            amount: '37.50',
            date: '2026-07-20',
            currentBalanceCents: 10000,
            currentPaidCents: 0
        });
        expect(paymentUpdate).toMatchObject({
            status: 'partial',
            amountPaidCents: 3750,
            remainingBalanceCents: 6250
        });

        const adjustmentUpdate = buildBalanceAdjustmentUpdate({
            amount: '12.50',
            note: 'Scholarship credit',
            currentBalanceCents: 10000,
            currentPaidCents: paymentUpdate.amountPaidCents
        });
        expect(adjustmentUpdate).toMatchObject({
            status: 'partial',
            amountDueCents: 8750,
            remainingBalanceCents: 5000
        });
    });

    it('loads batches and recipients only for fee managers', async () => {
        dbMocks.getTeam.mockResolvedValue({ id: 'team-1', name: 'Bears', ownerId: 'coach-1' });
        dbMocks.listTeamFeeBatches.mockResolvedValue([{ id: 'batch-1', title: 'Dues', amountCents: 10000 }]);
        const paymentLedger = [{ type: 'offline_payment', amountCents: 2500, paymentDate: '2026-07-20' }];
        dbMocks.listTeamFeeRecipients.mockResolvedValue([{ id: 'recipient-1', playerName: 'Pat Star', status: 'partial', amountDueCents: 10000, amountPaidCents: 2500, remainingBalanceCents: 7000, collectionMode: 'online_stripe', checkoutUrl: 'https://pay.example.test/team-fee', checkoutStatus: 'open', paymentLedger }]);
        dbMocks.getPlayers.mockResolvedValue([
            { id: 'player-1', name: 'Pat Star', number: '12', active: true },
            { id: 'player-2', name: 'Inactive Player', active: false }
        ]);

        const model = await loadTeamFeeManagementModel('team-1', undefined, { uid: 'coach-1', email: 'coach@example.com', displayName: 'Coach', roles: [] });

        expect(model.canManageFees).toBe(true);
        expect(model.selectedBatch?.id).toBe('batch-1');
        expect(dbMocks.listTeamFeeRecipients).toHaveBeenCalledWith('team-1', 'batch-1', { hydrateAdminBilling: false });
        expect(model.rosterPlayers).toEqual([{ id: 'player-1', name: 'Pat Star', number: '12', parentName: '', parentEmail: '' }]);
        expect(model.recipients[0]).toMatchObject({
            id: 'recipient-1',
            playerName: 'Pat Star',
            status: 'partial',
            amountDueCents: 10000,
            amountPaidCents: 2500,
            remainingBalanceCents: 7000,
            collectionMode: 'online_stripe',
            checkoutUrl: '',
            checkoutStatus: 'open',
            paymentLedger
        });
    });

    it('builds a family sign-in link without creating a staff-owned provider checkout', () => {
        expect(buildTeamFeeFamilyPaymentUrl({
            teamId: 'team-1',
            batchId: 'batch-1',
            recipientId: 'recipient-1',
            origin: 'https://preview.example/path'
        })).toBe('https://preview.example/app/#/auth?next=%2Fparent-tools%2Ffees%3FteamId%3Dteam-1%26batchId%3Dbatch-1%26recipientId%3Drecipient-1');

        expect(() => buildTeamFeeFamilyPaymentUrl({
            teamId: 'team-1',
            batchId: '',
            recipientId: 'recipient-1'
        })).toThrow('Missing required fields for the family payment link.');
    });

    it('creates a simple fee batch using the legacy document shape', async () => {
        dbMocks.getTeam.mockResolvedValue({ id: 'team-1', name: 'Bears', ownerId: 'coach-1' });
        dbMocks.getPlayers.mockResolvedValue([
            { id: 'player-1', name: 'Pat Star', number: '12', active: true },
            { id: 'player-2', name: 'Chris Doe', number: '7', active: true, parents: [{ name: 'Dana Doe', email: 'Dana@Example.com' }] },
            { id: 'player-3', name: 'Inactive Player', active: false }
        ]);
        dbMocks.createTeamFeeBatch.mockResolvedValue({ id: 'batch-9' });

        const result = await createTeamFeeBatchForApp({
            teamId: 'team-1',
            title: 'Tournament dues',
            amount: '25.00',
            dueDate: '2026-06-15',
            applyToWholeRoster: false,
            recipientIds: ['player-1', 'player-2'],
            user: { uid: 'coach-1', email: 'coach@example.com', displayName: 'Coach', roles: [] }
        });

        expect(result).toEqual({ id: 'batch-9' });
        expect(dbMocks.createTeamFeeBatch).toHaveBeenCalledWith('team-1', expect.objectContaining({
            title: 'Tournament dues',
            amountCents: 2500,
            dueDate: '2026-06-15',
            collectionMode: 'offline_manual',
            offlinePaymentInstructions: 'Collect payment outside ALL PLAYS. No online payment is processed.'
        }), [
            expect.objectContaining({
                playerId: 'player-1',
                playerKey: 'team-1::player-1',
                playerName: 'Pat Star',
                amountCents: 2500,
                dueDate: '2026-06-15',
                status: 'unpaid'
            }),
            expect.objectContaining({
                playerId: 'player-2',
                playerKey: 'team-1::player-2',
                playerName: 'Chris Doe',
                parentName: 'Dana Doe',
                parentEmail: 'dana@example.com',
                amountCents: 2500,
                dueDate: '2026-06-15',
                status: 'unpaid'
            })
        ], expect.objectContaining({ uid: 'coach-1' }));
    });

    it('creates an installment fee batch using the legacy document shape', async () => {
        dbMocks.getTeam.mockResolvedValue({ id: 'team-1', name: 'Bears', ownerId: 'coach-1' });
        dbMocks.getPlayers.mockResolvedValue([
            { id: 'player-1', name: 'Pat Star', number: '12', active: true }
        ]);
        dbMocks.createTeamFeeBatch.mockResolvedValue({ id: 'batch-installments' });

        const result = await createTeamFeeBatchForApp({
            teamId: 'team-1',
            title: 'Season dues',
            amount: '100.01',
            dueDate: '2026-07-15',
            installmentPlan: {
                installmentCount: 3,
                firstDueDate: '2026-07-15',
                intervalDays: 14
            },
            applyToWholeRoster: true,
            user: { uid: 'coach-1', email: 'coach@example.com', displayName: 'Coach', roles: [] }
        });

        const legacyInstallments = [
            { dueDate: '2026-07-15', amountCents: 3334 },
            { dueDate: '2026-07-29', amountCents: 3334 },
            { dueDate: '2026-08-12', amountCents: 3333 }
        ];

        expect(result).toEqual({ id: 'batch-installments' });
        expect(dbMocks.createTeamFeeBatch).toHaveBeenCalledWith('team-1', expect.objectContaining({
            title: 'Season dues',
            amountCents: 10001,
            dueDate: '2026-07-15',
            installments: legacyInstallments,
            collectionMode: 'offline_manual'
        }), [
            expect.objectContaining({
                playerId: 'player-1',
                amountCents: 10001,
                dueDate: '2026-07-15',
                installments: legacyInstallments,
                status: 'unpaid'
            })
        ], expect.objectContaining({ uid: 'coach-1' }));
    });

    it('rejects fee batch recipients that are not active roster players', async () => {
        dbMocks.getTeam.mockResolvedValue({ id: 'team-1', name: 'Bears', ownerId: 'coach-1' });
        dbMocks.getPlayers.mockResolvedValue([
            { id: 'player-1', name: 'Pat Star', active: true },
            { id: 'player-2', name: 'Inactive Player', active: false }
        ]);

        await expect(createTeamFeeBatchForApp({
            teamId: 'team-1',
            title: 'Tournament dues',
            amount: '25.00',
            dueDate: '2026-06-15',
            applyToWholeRoster: false,
            recipientIds: ['player-1', 'missing-player', 'player-2'],
            user: { uid: 'coach-1', email: 'coach@example.com', displayName: 'Coach', roles: [] }
        })).rejects.toThrow('missing-player, player-2');

        expect(dbMocks.createTeamFeeBatch).not.toHaveBeenCalled();
    });

    it('creates a whole-roster fee batch from active players only and uses private-profile parent contacts', async () => {
        dbMocks.getTeam.mockResolvedValue({ id: 'team-1', name: 'Bears', ownerId: 'coach-1' });
        dbMocks.getPlayers.mockResolvedValue([
            {
                id: 'player-1',
                name: 'Pat Star',
                active: true,
                privateProfileParents: [{
                    name: 'Pat Parent',
                    email: 'Pat.Parent@Example.com',
                    userId: 'parent-1'
                }]
            },
            { id: 'player-2', name: 'Chris Doe', active: true },
            { id: 'player-3', name: 'Inactive Player', active: false }
        ]);
        dbMocks.createTeamFeeBatch.mockResolvedValue({ id: 'batch-10' });

        await createTeamFeeBatchForApp({
            teamId: 'team-1',
            title: 'Bus fee',
            amount: '10.00',
            dueDate: '2026-07-01',
            applyToWholeRoster: true,
            user: { uid: 'coach-1', email: 'coach@example.com', displayName: 'Coach', roles: [] }
        });

        expect(dbMocks.createTeamFeeBatch).toHaveBeenCalledWith('team-1', expect.any(Object), [
            expect.objectContaining({ playerId: 'player-1', parentName: 'Pat Parent', parentEmail: 'pat.parent@example.com' }),
            expect.objectContaining({ playerId: 'player-2', parentName: '', parentEmail: '' })
        ], expect.any(Object));
    });

    it('preserves the 499-recipient limit for whole-roster creation after deduplication', async () => {
        dbMocks.getTeam.mockResolvedValue({ id: 'team-1', name: 'Bears', ownerId: 'coach-1' });
        const activePlayers = Array.from({ length: 499 }, (_, index) => ({
            id: `player-${index + 1}`,
            name: `Player ${index + 1}`,
            active: true
        }));
        dbMocks.getPlayers.mockResolvedValue([...activePlayers, { ...activePlayers[0], id: '  player-1  ' }]);
        dbMocks.createTeamFeeBatch.mockResolvedValue({ id: 'batch-limit' });

        await expect(createTeamFeeBatchForApp({
            teamId: 'team-1',
            title: 'Program fee',
            amount: '10.00',
            dueDate: '2026-07-01',
            applyToWholeRoster: true,
            user: { uid: 'coach-1', email: 'coach@example.com', displayName: 'Coach', roles: [] }
        })).resolves.toEqual({ id: 'batch-limit' });

        expect(dbMocks.createTeamFeeBatch.mock.calls[0][2]).toHaveLength(499);
    });

    it('rejects an oversized whole roster before delegating to Firestore creation', async () => {
        dbMocks.getTeam.mockResolvedValue({ id: 'team-1', name: 'Bears', ownerId: 'coach-1' });
        dbMocks.getPlayers.mockResolvedValue(Array.from({ length: 500 }, (_, index) => ({
            id: `player-${index + 1}`,
            name: `Player ${index + 1}`,
            active: true
        })));

        await expect(createTeamFeeBatchForApp({
            teamId: 'team-1',
            title: 'Program fee',
            amount: '10.00',
            dueDate: '2026-07-01',
            applyToWholeRoster: true,
            user: { uid: 'coach-1', email: 'coach@example.com', displayName: 'Coach', roles: [] }
        })).rejects.toThrow('A fee batch can include at most 499 recipients. Split the roster into smaller fee batches and try again.');

        expect(dbMocks.createTeamFeeBatch).not.toHaveBeenCalled();
    });

    it('writes manualPayment and paymentLedger updates to the existing recipient document', async () => {
        dbMocks.getTeam.mockResolvedValue({ id: 'team-1', name: 'Bears', ownerId: 'coach-1' });
        dbMocks.updateTeamFeeRecipient.mockResolvedValue(undefined);

        await recordOfflineTeamFeePayment({
            teamId: 'team-1',
            batchId: 'batch-1',
            recipient: {
                id: 'recipient-1',
                playerName: 'Pat Star',
                parentName: '',
                parentEmail: '',
                status: 'unpaid',
                latestAuditId: 'displayed-audit',
                amountDueCents: 10000,
                amountPaidCents: 0,
                remainingBalanceCents: 10000,
                paymentLedger: []
            },
            amount: '100.00',
            date: '2026-05-28',
            note: 'Cash',
            user: { uid: 'coach-1', email: 'coach@example.com', displayName: 'Coach', roles: [] }
        });

        expect(dbMocks.updateTeamFeeRecipient).toHaveBeenCalledWith('team-1', 'batch-1', 'recipient-1', expect.objectContaining({
            status: 'paid',
            expectedDueCents: 10000,
            expectedPaidCents: 0,
            expectedLatestAuditId: 'displayed-audit',
            amountPaidCents: 10000,
            remainingBalanceCents: 0,
            paidAt: '2026-05-28',
            manualPayment: expect.objectContaining({ amountPaidCents: 10000 }),
            ledgerEntries: [expect.objectContaining({ type: 'offline_payment', amountCents: 10000 })],
            adminBilling: expect.objectContaining({ type: 'offline_payment', note: 'Cash' })
        }));
    });

    it('keeps recipients partial when a new offline payment does not cover the total amount due', async () => {
        dbMocks.getTeam.mockResolvedValue({ id: 'team-1', name: 'Bears', ownerId: 'coach-1' });
        dbMocks.updateTeamFeeRecipient.mockResolvedValue(undefined);

        await recordOfflineTeamFeePayment({
            teamId: 'team-1',
            batchId: 'batch-1',
            recipient: {
                id: 'recipient-1',
                playerName: 'Pat Star',
                parentName: '',
                parentEmail: '',
                status: 'partial',
                amountDueCents: 10000,
                amountPaidCents: 6000,
                remainingBalanceCents: 4000,
                paymentLedger: []
            },
            amount: '10.00',
            date: '2026-05-28',
            note: 'Cash',
            user: { uid: 'coach-1', email: 'coach@example.com', displayName: 'Coach', roles: [] }
        });

        expect(dbMocks.updateTeamFeeRecipient).toHaveBeenCalledWith('team-1', 'batch-1', 'recipient-1', expect.objectContaining({
            status: 'partial',
            amountPaidCents: 7000,
            remainingBalanceCents: 3000,
            paidAt: null,
            manualPayment: expect.objectContaining({ amountPaidCents: 1000 }),
            ledgerEntries: [expect.objectContaining({ type: 'offline_payment', amountCents: 1000 })],
            adminBilling: expect.objectContaining({ type: 'offline_payment', note: 'Cash' })
        }));
    });

    it('writes balance adjustments to the existing recipient document', async () => {
        dbMocks.getTeam.mockResolvedValue({ id: 'team-1', name: 'Bears', ownerId: 'coach-1' });
        dbMocks.updateTeamFeeRecipient.mockResolvedValue(undefined);

        await recordTeamFeeBalanceAdjustment({
            teamId: 'team-1',
            batchId: 'batch-1',
            recipient: {
                id: 'recipient-1',
                playerName: 'Pat Star',
                parentName: '',
                parentEmail: '',
                status: 'paid',
                amountDueCents: 10000,
                amountPaidCents: 10000,
                remainingBalanceCents: 0,
                paymentLedger: []
            },
            amount: '-10.00',
            note: 'Late fee',
            user: { uid: 'coach-1', email: 'coach@example.com', displayName: 'Coach', roles: [] }
        });

        expect(dbMocks.updateTeamFeeRecipient).toHaveBeenCalledWith('team-1', 'batch-1', 'recipient-1', expect.objectContaining({
            status: 'partial',
            amountDueCents: 11000,
            remainingBalanceCents: 1000,
            adjustment: expect.objectContaining({ amountCents: -1000 }),
            ledgerEntries: [expect.objectContaining({ type: 'balance_adjustment', amountCents: -1000 })],
            adminBilling: expect.objectContaining({ type: 'balance_adjustment', reason: 'Late fee' })
        }));
    });

    it('writes offline refunds to the existing recipient document', async () => {
        dbMocks.getTeam.mockResolvedValue({ id: 'team-1', name: 'Bears', ownerId: 'coach-1' });
        dbMocks.updateTeamFeeRecipient.mockResolvedValue(undefined);

        await recordOfflineTeamFeeRefund({
            teamId: 'team-1',
            batchId: 'batch-1',
            recipient: {
                id: 'recipient-1',
                playerName: 'Pat Star',
                parentName: '',
                parentEmail: '',
                status: 'paid',
                amountDueCents: 10000,
                amountPaidCents: 10000,
                remainingBalanceCents: 0,
                paymentLedger: []
            },
            refundType: 'partial',
            amount: '25.00',
            method: 'cash',
            note: 'Refunded at the field',
            user: { uid: 'coach-1', email: 'coach@example.com', displayName: 'Coach', roles: [] }
        });

        expect(dbMocks.updateTeamFeeRecipient).toHaveBeenCalledWith('team-1', 'batch-1', 'recipient-1', expect.objectContaining({
            status: 'partial',
            amountPaidCents: 7500,
            remainingBalanceCents: 2500,
            refunded: expect.objectContaining({ amountCents: 2500, refundMethod: 'cash' }),
            ledgerEntries: [expect.objectContaining({ type: 'offline_refund', amountCents: -2500, refundAmountCents: 2500 })],
            adminBilling: expect.objectContaining({ type: 'offline_refund', note: 'Refunded at the field' })
        }));
    });

    it('blocks non-managers from recording offline payments or adjustments', async () => {
        dbMocks.getTeam.mockResolvedValue({ id: 'team-1', name: 'Bears', ownerId: 'coach-1' });

        const recipient = {
            id: 'recipient-1',
            playerName: 'Pat Star',
            parentName: '',
            parentEmail: '',
            status: 'unpaid',
            amountDueCents: 10000,
            amountPaidCents: 0,
            remainingBalanceCents: 10000,
            paymentLedger: []
        };

        await expect(recordOfflineTeamFeePayment({
            teamId: 'team-1',
            batchId: 'batch-1',
            recipient,
            amount: '10.00',
            date: '2026-05-28',
            user: { uid: 'parent-1', email: 'parent@example.com', displayName: 'Parent', roles: [] }
        })).rejects.toThrow('do not have access');
        await expect(recordTeamFeeBalanceAdjustment({
            teamId: 'team-1',
            batchId: 'batch-1',
            recipient,
            amount: '10.00',
            note: 'Scholarship',
            user: { uid: 'parent-1', email: 'parent@example.com', displayName: 'Parent', roles: [] }
        })).rejects.toThrow('do not have access');
        await expect(recordOfflineTeamFeeRefund({
            teamId: 'team-1',
            batchId: 'batch-1',
            recipient: { ...recipient, status: 'partial', amountPaidCents: 5000, remainingBalanceCents: 5000 },
            refundType: 'full',
            method: 'cash',
            note: 'Requested by parent',
            user: { uid: 'parent-1', email: 'parent@example.com', displayName: 'Parent', roles: [] }
        })).rejects.toThrow('do not have access');
        expect(dbMocks.updateTeamFeeRecipient).not.toHaveBeenCalled();
    });

    it('rejects refund submissions with missing fee context', async () => {
        await expect(recordOfflineTeamFeeRefund({
            teamId: '',
            batchId: 'batch-1',
            recipient: {
                id: 'recipient-1',
                playerName: 'Pat Star',
                parentName: '',
                parentEmail: '',
                status: 'partial',
                amountDueCents: 10000,
                amountPaidCents: 5000,
                remainingBalanceCents: 5000,
                paymentLedger: []
            },
            refundType: 'full',
            method: 'cash',
            note: 'Missing team context',
            user: { uid: 'coach-1', email: 'coach@example.com', displayName: 'Coach', roles: [] }
        })).rejects.toThrow('Missing fee recipient context');
    });
});
