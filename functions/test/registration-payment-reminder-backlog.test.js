const assert = require('node:assert/strict');
const test = require('node:test');
const Module = require('node:module');

const repoIndexPath = require.resolve('../index.js');
const originalModuleLoad = Module._load;

let adminStub = null;
let functionsStub = null;
let StripeStub = null;

function patchedModuleLoad(request, parent, isMain) {
    if (request === 'firebase-admin' && adminStub) {
        return adminStub;
    }
    if (request === 'firebase-functions' && functionsStub) {
        return functionsStub;
    }
    if (request === 'stripe' && StripeStub) {
        return StripeStub;
    }
    return originalModuleLoad(request, parent, isMain);
}

function clone(value) {
    return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function getNested(target, path) {
    return String(path || '').split('.').filter(Boolean)
        .reduce((cursor, key) => (cursor == null ? undefined : cursor[key]), target);
}

function setNested(target, path, value) {
    const parts = String(path || '').split('.').filter(Boolean);
    let cursor = target;
    for (let i = 0; i < parts.length - 1; i++) {
        const key = parts[i];
        if (!cursor[key] || typeof cursor[key] !== 'object' || Array.isArray(cursor[key])) {
            cursor[key] = {};
        }
        cursor = cursor[key];
    }
    cursor[parts[parts.length - 1]] = value;
}

function deleteNested(target, path) {
    const parts = String(path || '').split('.').filter(Boolean);
    let cursor = target;
    for (let i = 0; i < parts.length - 1; i++) {
        cursor = cursor?.[parts[i]];
        if (!cursor || typeof cursor !== 'object') return;
    }
    if (cursor && typeof cursor === 'object') {
        delete cursor[parts[parts.length - 1]];
    }
}

function compareQueryRecord(left, right, orderField) {
    const leftValue = String(getNested(left.data, orderField) || '');
    const rightValue = String(getNested(right.data, orderField) || '');
    if (leftValue !== rightValue) {
        return leftValue < rightValue ? -1 : 1;
    }
    return left.path.localeCompare(right.path);
}

function makeFirestore(seed = {}) {
    const state = new Map(Object.entries(clone(seed)));
    const queryLog = [];
    const fieldValue = {
        serverTimestamp: () => ({ __op: 'serverTimestamp' }),
        delete: () => ({ __op: 'delete' }),
        increment: (amount) => ({ __op: 'increment', amount }),
        arrayUnion: (...items) => ({ __op: 'arrayUnion', items })
    };

    const isOp = (value, kind) => value && typeof value === 'object' && value.__op === kind;

    function applyPatch(baseValue, patchValue, merge) {
        const target = merge ? clone(baseValue || {}) : {};
        Object.entries(patchValue || {}).forEach(([key, value]) => {
            if (isOp(value, 'delete')) {
                deleteNested(target, key);
            } else if (isOp(value, 'serverTimestamp')) {
                setNested(target, key, 'SERVER_TIMESTAMP');
            } else if (isOp(value, 'increment')) {
                const current = Number(getNested(target, key) || 0);
                setNested(target, key, current + value.amount);
            } else if (isOp(value, 'arrayUnion')) {
                const current = getNested(target, key);
                const array = Array.isArray(current) ? [...current] : [];
                value.items.forEach((item) => array.push(clone(item)));
                setNested(target, key, array);
            } else {
                setNested(target, key, clone(value));
            }
        });
        return target;
    }

    function write(path, value, options = {}) {
        const current = state.get(path);
        const next = applyPatch(current, value, options.merge === true);
        state.set(path, next);
    }

    function makeSnapshot(path, ref, data) {
        const snapshotData = clone(data);
        return {
            exists: data !== undefined,
            id: String(path).split('/').pop(),
            ref,
            data: () => clone(snapshotData)
        };
    }

    function doc(path) {
        return {
            path,
            id: String(path).split('/').pop(),
            async get() {
                return makeSnapshot(path, this, state.get(path));
            },
            async set(value, options) {
                write(path, value, options || {});
            },
            async update(value) {
                const current = state.get(path);
                if (current === undefined) {
                    throw new Error(`Missing document for update: ${path}`);
                }
                write(path, value, { merge: true });
            },
            collection(name) {
                return collection(`${path}/${name}`);
            }
        };
    }

    function collection(path) {
        return {
            path,
            doc(id) {
                return doc(`${path}/${id}`);
            }
        };
    }

    function collectionGroup(groupName, filters = [], orderField = '', limitCount = null, cursor = null) {
        return {
            where(field, op, value) {
                return collectionGroup(groupName, [...filters, { field, op, value }], orderField, limitCount, cursor);
            },
            orderBy(field) {
                return collectionGroup(groupName, filters, field, limitCount, cursor);
            },
            limit(count) {
                return collectionGroup(groupName, filters, orderField, Number(count), cursor);
            },
            startAfter(nextCursor) {
                return collectionGroup(groupName, filters, orderField, limitCount, nextCursor);
            },
            async get() {
                queryLog.push({
                    groupName,
                    filters: clone(filters),
                    orderField,
                    limitCount,
                    cursorPath: cursor?.ref?.path || null,
                    cursorValue: cursor ? getNested(cursor.data(), orderField) : null
                });

                const cursorRecord = cursor
                    ? { path: cursor.ref.path, data: cursor.data() }
                    : null;
                let records = Array.from(state.entries())
                    .filter(([path]) => path.split('/').at(-2) === groupName)
                    .map(([path, data]) => ({ path, data }));

                filters.forEach((filter) => {
                    if (filter.op !== '<=') {
                        throw new Error(`Unsupported test query operator: ${filter.op}`);
                    }
                    records = records.filter((record) => {
                        const value = getNested(record.data, filter.field);
                        return value !== undefined && value !== null && String(value) <= String(filter.value || '');
                    });
                });

                if (orderField) {
                    records.sort((left, right) => compareQueryRecord(left, right, orderField));
                }

                if (cursorRecord) {
                    records = records.filter((record) => compareQueryRecord(record, cursorRecord, orderField) > 0);
                }

                const page = records.slice(0, limitCount || records.length);
                return {
                    docs: page.map((record) => makeSnapshot(record.path, doc(record.path), record.data))
                };
            }
        };
    }

    return {
        _state: state,
        _queryLog: queryLog,
        doc,
        collection,
        collectionGroup: (groupName) => collectionGroup(groupName),
        async runTransaction(handler) {
            const transaction = {
                get: (ref) => ref.get(),
                set: (ref, value, options) => ref.set(value, options),
                update: (ref, value) => ref.update(value)
            };
            return handler(transaction);
        },
        snapshot(path) {
            return clone(state.get(path));
        },
        countCollection(pathPrefix) {
            return Array.from(state.keys()).filter((path) => path.startsWith(`${pathPrefix}/`)).length;
        },
        FieldValue: fieldValue
    };
}

function makeFunctionsStub() {
    class HttpsError extends Error {
        constructor(code, message) {
            super(message);
            this.code = code;
        }
    }

    const triggerChain = {
        onCall: (fn) => fn,
        onRequest: (fn) => fn,
        onCreate: (fn) => fn,
        onUpdate: (fn) => fn,
        onWrite: (fn) => fn,
        onDelete: (fn) => fn,
        onRun: (fn) => fn,
        document() {
            return this;
        },
        schedule() {
            return this;
        },
        timeZone() {
            return this;
        },
        user() {
            return this;
        }
    };
    triggerChain.https = triggerChain;
    triggerChain.auth = triggerChain;
    triggerChain.firestore = triggerChain;
    triggerChain.pubsub = triggerChain;

    return {
        config: () => ({ stripe: { secret_key: 'sk_test_123', webhook_secret: 'test-only', app_url: 'https://allplays.test' } }),
        https: {
            HttpsError,
            onCall: (fn) => fn,
            onRequest: (fn) => fn
        },
        firestore: {
            document: () => triggerChain
        },
        auth: {
            user: () => triggerChain
        },
        pubsub: {
            schedule: () => triggerChain
        },
        runWith: () => triggerChain,
        logger: {
            error: () => {},
            warn: () => {},
            info: () => {}
        }
    };
}

function installModuleStubs(firestore, event) {
    adminStub = {
        apps: [true],
        initializeApp: () => {},
        firestore: Object.assign(() => firestore, { FieldValue: firestore.FieldValue }),
        auth: () => ({ verifyIdToken: async () => null }),
        messaging: () => ({})
    };
    functionsStub = makeFunctionsStub();
    StripeStub = class StripeMock {
        constructor() {
            return {
                checkout: { sessions: { create: async () => ({}) } },
                webhooks: {
                    constructEvent: () => {
                        return clone(event);
                    }
                }
            };
        }
    };
}

function buildRegistrationSeed(count, dueIso) {
    const seed = {};
    for (let index = 1; index <= count; index++) {
        const registrationId = `reg-${String(index).padStart(3, '0')}`;
        const path = `teams/team-1/registrationForms/form-1/registrations/${registrationId}`;
        const canonicalRetryUrl = `https://allplays.test/app/#/registration?teamId=team-1&formId=form-1&retryPayment=1&publicCheckoutCapability=cap-${String(index).padStart(3, '0')}`;
        seed[path] = {
            id: registrationId,
            teamId: 'team-1',
            formId: 'form-1',
            status: index === 61 ? 'closed' : 'pending',
            paymentStatus: index === 60 ? 'paid' : 'payment_failed',
            programName: 'Summer camp',
            feeAmountCents: 7500,
            currency: 'USD',
            guardian: {
                email: `parent-${String(index).padStart(3, '0')}@example.com`
            },
            paymentReminder: {
                status: 'active',
                recipientEmail: `parent-${String(index).padStart(3, '0')}@example.com`,
                retryUrl: 'https://evil.example/phish',
                reminderCount: 0,
                lastEventId: 'evt_failed',
                nextReminderAt: dueIso
            }
        };
        seed[`${path}/checkoutAttempts/current`] = {
            checkoutStatus: 'payment_failed',
            stripeEventId: 'evt_failed',
            paymentReminder: {
                nextReminderAt: dueIso,
                recipientEmail: seed[path].guardian.email,
                lastEventId: 'evt_failed',
                reminderCount: 0
            },
            paymentRetryUrl: canonicalRetryUrl
        };
    }
    return seed;
}

function loadReminderWorker(seed, event) {
    delete require.cache[repoIndexPath];
    const firestore = makeFirestore(seed);
    installModuleStubs(firestore, event);
    const mod = require('../index.js');
    return {
        firestore,
        stripeTeamPassWebhook: mod.stripeTeamPassWebhook,
        queueDueRegistrationFailedPaymentReminders: mod.queueDueRegistrationFailedPaymentReminders
    };
}

test.beforeEach(() => {
    delete require.cache[repoIndexPath];
    Module._load = patchedModuleLoad;
    adminStub = null;
    functionsStub = null;
    StripeStub = null;
});

test.afterEach(() => {
    delete require.cache[repoIndexPath];
    Module._load = originalModuleLoad;
    adminStub = null;
    functionsStub = null;
    StripeStub = null;
});

test('drains overdue registration payment reminders across ordered cursor pages', async () => {
    const dueIso = '2026-06-01T12:00:00.000Z';
    const { firestore, queueDueRegistrationFailedPaymentReminders } = loadReminderWorker(
        buildRegistrationSeed(65, dueIso)
    );

    const summary = await queueDueRegistrationFailedPaymentReminders();

    assert.equal(summary.pagesAttempted, 2);
    assert.equal(summary.stoppedBecause, 'drained');
    assert.equal(summary.examinedCount, 65);
    assert.equal(summary.processedCount, 65);
    assert.equal(summary.queuedCount, 63);
    assert.equal(summary.stoppedCount, 2);
    assert.equal(summary.missingEmailCount, 0);
    assert.equal(summary.queuedPaths.length, 63);
    assert.ok(summary.queuedPaths.includes('teams/team-1/registrationForms/form-1/registrations/reg-055'));

    assert.equal(firestore._queryLog.length, 2);
    assert.deepEqual(firestore._queryLog[0].filters, [{
        field: 'paymentReminder.nextReminderAt',
        op: '<=',
        value: summary.dueIso
    }]);
    assert.equal(firestore._queryLog[0].orderField, 'paymentReminder.nextReminderAt');
    assert.equal(firestore._queryLog[0].limitCount, 50);
    assert.equal(firestore._queryLog[0].cursorPath, null);
    assert.equal(firestore._queryLog[1].cursorPath, 'teams/team-1/registrationForms/form-1/registrations/reg-050');
    assert.equal(firestore._queryLog[1].cursorValue, dueIso);

    const laterRegistration = firestore.snapshot('teams/team-1/registrationForms/form-1/registrations/reg-055');
    assert.equal(laterRegistration.paymentReminder.reminderCount, 1);
    assert.equal(laterRegistration.paymentReminder.status, 'active');
    assert.equal(laterRegistration.paymentReminder.lastReminderKind, 'followup');
    assert.ok(laterRegistration.paymentReminder.nextReminderAt > dueIso);
    assert.equal(Object.prototype.hasOwnProperty.call(laterRegistration.paymentReminder, 'retryUrl'), false);
    const expectedRetryUrl = 'https://allplays.test/app/#/registration?teamId=team-1&formId=form-1&retryPayment=1&publicCheckoutCapability=cap-055';
    assert.equal(
        firestore.snapshot('teams/team-1/registrationForms/form-1/registrations/reg-055/checkoutAttempts/current').paymentRetryUrl,
        expectedRetryUrl
    );

    const laterMail = firestore.snapshot(`mail/${laterRegistration.paymentReminder.lastMailId}`);
    assert.equal(laterMail.metadata.registrationId, 'reg-055');
    assert.equal(laterMail.metadata.reminderKind, 'followup');
    assert.equal(laterMail.metadata.reminderNumber, 1);
    assert.equal(laterMail.metadata.retryUrl, expectedRetryUrl);
    assert.ok(laterMail.message.text.includes(expectedRetryUrl));
    assert.ok(!laterMail.message.text.includes('evil.example'));
    assert.ok(!laterMail.message.html.includes('evil.example'));

    const paidRegistration = firestore.snapshot('teams/team-1/registrationForms/form-1/registrations/reg-060');
    assert.equal(paidRegistration.paymentReminder.status, 'paid');
    assert.equal(Object.prototype.hasOwnProperty.call(paidRegistration.paymentReminder, 'nextReminderAt'), false);

    const closedRegistration = firestore.snapshot('teams/team-1/registrationForms/form-1/registrations/reg-061');
    assert.equal(closedRegistration.paymentReminder.status, 'closed');
    assert.equal(Object.prototype.hasOwnProperty.call(closedRegistration.paymentReminder, 'nextReminderAt'), false);

    const mailCountAfterFirstRun = firestore.countCollection('mail');
    const secondSummary = await queueDueRegistrationFailedPaymentReminders();

    assert.equal(secondSummary.examinedCount, 0);
    assert.equal(secondSummary.queuedCount, 0);
    assert.equal(firestore.countCollection('mail'), mailCountAfterFirstRun);
});

test('stops unverified reminders even with a valid private retry link', async () => {
    const seed = buildRegistrationSeed(6, '2026-06-01T12:00:00.000Z');
    const paths = Object.keys(seed).filter(path => !path.endsWith('/current'));
    const attempts = paths.map(path => path + '/checkoutAttempts/current');
    delete seed[attempts[0]];
    delete seed[attempts[1]].paymentReminder;
    seed[attempts[2]].paymentReminder.nextReminderAt = '2099-01-01T00:00:00.000Z';
    delete seed[attempts[3]].paymentReminder.recipientEmail;
    seed[attempts[4]].stripeEventId = 'evt_newer';
    seed[attempts[5]].checkoutStatus = 'open';
    const { firestore, queueDueRegistrationFailedPaymentReminders } = loadReminderWorker(seed);
    await queueDueRegistrationFailedPaymentReminders();
    assert.equal(firestore.countCollection('mail'), 0);
    assert.equal(firestore.snapshot(attempts[0]), undefined);
    for (const path of paths) {
        const reminder = firestore.snapshot(path).paymentReminder;
        assert.equal(reminder.nextReminderAt, undefined);
        assert.equal(reminder.retryUrl, undefined);
    }
    assert.equal((await queueDueRegistrationFailedPaymentReminders()).examinedCount, 0);
});

test('ignores public retry URLs and omits invalid or absent private links', async () => {
    const seed = buildRegistrationSeed(2, '2026-06-01T12:00:00.000Z');
    const paths = Object.keys(seed).filter(path => !path.endsWith('/current'));
    delete seed[paths[0] + '/checkoutAttempts/current'].paymentRetryUrl;
    seed[paths[1] + '/checkoutAttempts/current'].paymentRetryUrl =
        'https://evil.example/app/#/registration?teamId=team-1&formId=form-1&retryPayment=1&publicCheckoutCapability=cap1';
    const { firestore, queueDueRegistrationFailedPaymentReminders } = loadReminderWorker(seed);
    await queueDueRegistrationFailedPaymentReminders();
    assert.equal(firestore.countCollection('mail'), 2);
    for (const path of paths) {
        const reg = firestore.snapshot(path);
        assert.equal(reg.paymentReminder.retryUrl, undefined);
        const mail = firestore.snapshot('mail/' + reg.paymentReminder.lastMailId);
        assert.equal(mail.metadata.retryUrl, '');
        assert.ok(!mail.message.text.includes('Retry payment:'));
        assert.ok(!mail.message.html.includes('href='));
        assert.ok(!mail.message.text.includes('evil.example'));
    }
    assert.equal(firestore.snapshot(paths[0] + '/checkoutAttempts/current').paymentRetryUrl, undefined);
});

test('a failed checkout queues once and schedules follow-ups only to its recorded recipient', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-06-01T12:00:00.000Z') });
    const formPath = 'teams/team-1/registrationForms/form-1';
    const path = formPath + '/registrations/reg-001';
    const attemptPath = path + '/checkoutAttempts/current';
    const capability = 'publiccapabilitytoken1234567890';
    const hash = require('node:crypto').createHash('sha256').update(capability).digest('hex');
    const metadata = {
        product: 'registration', registrationId: 'reg-001', teamId: 'team-1', formId: 'form-1',
        publicCheckoutCapability: capability
    };
    const event = {
        id: 'evt_verified', type: 'checkout.session.async_payment_failed',
        data: { object: { id: 'cs_current', payment_status: 'unpaid', metadata, customer_email: 'guardian@example.com' } }
    };
    const seed = buildRegistrationSeed(1, '2026-05-01T12:00:00.000Z');
    seed[formPath] = {};
    seed[path].paymentStatus = 'pending_payment';
    seed[attemptPath] = {
        checkoutStatus: 'async_pending', stripeCheckoutSessionId: 'cs_current',
        publicCheckoutCapabilityHash: hash,
        checkoutCreationRequest: {
            issuedPublicCheckoutCapabilityHash: hash,
            stripeParams: { metadata, customer_email: 'guardian@example.com' }
        }
    };
    const req = { method: 'POST', headers: { 'stripe-signature': 'test' }, rawBody: Buffer.from('event') };
    const res = { status(code) { this.code = code; return this; }, json() {}, send() {} };
    const stale = clone(event);
    stale.data.object.id = 'cs_previous';
    const previous = loadReminderWorker(seed, stale);
    await previous.stripeTeamPassWebhook(req, res);
    assert.equal(res.code, 200);
    assert.equal(previous.firestore.countCollection('mail'), 0);
    assert.equal(previous.firestore.snapshot(attemptPath).stripeCheckoutSessionId, 'cs_current');
    assert.equal(previous.firestore.snapshot(path).paymentStatus, 'pending_payment');

    for (const email of [undefined, 'different@example.com']) {
        const unverified = clone(seed);
        unverified[attemptPath].checkoutCreationRequest.stripeParams.customer_email = email;
        const missing = loadReminderWorker(unverified, event);
        await missing.stripeTeamPassWebhook(req, res);
        assert.equal(res.code, 200);
        await missing.queueDueRegistrationFailedPaymentReminders();
        assert.equal(missing.firestore.countCollection('mail'), 0);
        assert.equal(missing.firestore.snapshot(path).paymentReminder.nextReminderAt, undefined);
    }

    const { firestore, stripeTeamPassWebhook, queueDueRegistrationFailedPaymentReminders } =
        loadReminderWorker(seed, event);
    await stripeTeamPassWebhook(req, res);
    assert.equal(res.code, 200);
    await stripeTeamPassWebhook(req, res);
    assert.equal(firestore.countCollection('mail'), 1);
    const retryUrl = 'https://allplays.test/app/#/registration?teamId=team-1&formId=form-1&retryPayment=1&publicCheckoutCapability=' + capability;
    assert.equal(firestore.snapshot(attemptPath).paymentRetryUrl, retryUrl);
    const checkMail = (number) => {
        const reminder = firestore.snapshot(path).paymentReminder;
        assert.equal(reminder.retryUrl, undefined);
        const mail = firestore.snapshot('mail/' + reminder.lastMailId);
        assert.deepEqual(mail.to, ['guardian@example.com']);
        assert.equal(mail.metadata.reminderNumber, number);
        assert.equal(mail.metadata.retryUrl, retryUrl);
        assert.ok(mail.message.text.includes(retryUrl));
        assert.equal(firestore.snapshot(attemptPath).paymentReminder.nextReminderAt, reminder.nextReminderAt);
    };
    checkMail(1);
    await firestore.doc(path).update({
        'guardian.email': 'changed@example.com',
        'paymentReminder.recipientEmail': 'changed@example.com',
        'paymentReminder.reminderCount': 100
    });
    assert.equal((await queueDueRegistrationFailedPaymentReminders()).queuedCount, 0);
    for (const number of [2, 3]) {
        t.mock.timers.tick(3 * 86400000);
        assert.equal((await queueDueRegistrationFailedPaymentReminders()).queuedCount, 1);
        checkMail(number);
    }
});
