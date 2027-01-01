// Opt-in: use a new isolated factory testcopy (never a shared/long-lived run).
// TESTCOPY_FEATURES=packets node <factory-qa-dir>/testcopy.mjs start "$PWD" --run practice-households
// node tests/smoke/parent-practice-households-emulator.mjs <factory-qa-dir> practice-households candidate
// Pass "prevention" for the future-removal regression, or "candidate" for the original #6657 candidate.
// Pass "baseline" only for the pre-#6657 callable.
// Run "classic-control" on the pinned master and "classic" on the producer candidate.
// Compare their single ordinary-contract JSON lines; only the candidate accepts classic-v1.
// Set CLASSIC_HOUSEHOLDS=1 with "candidate" to check household roles in both contracts.
// Set CLASSIC_REJECT_FIXTURE=1 on a "classic" run to check teardown after an injected rejection.
// Stop that run in all cases: node <factory-qa-dir>/testcopy.mjs stop practice-households
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect as playwrightExpect } from '@playwright/test';

const expect = playwrightExpect.configure({ timeout: 15000 });

const [qaDir, id, version] = process.argv.slice(2);
assert(id && ['baseline', 'candidate', 'prevention', 'classic-control', 'classic'].includes(version), 'Specify the isolated testcopy run and version');
const qa = file => import(pathToFileURL(resolve(qaDir, file)));
const { findRun } = await qa('testcopy.mjs');
const { launch, lockPages, signIn, SIZES } = await qa('browser.mjs');
const { PROJECT } = await qa('rewrite.mjs');
assert.equal(PROJECT, 'demo-allplays-qa');
const run = findRun(id);
assert.equal(run.checkout, process.cwd());
const origin = name => {
  const port = run.ports[name];
  assert(Number.isInteger(port) && port > 0 && port < 65536);
  return 'http://127.0.0.1:' + port;
};
assert.equal(new URL(run.site).origin, origin('web'));
assert.equal(new URL(run.app).origin, origin('web'));
const hub = await fetch(origin('hub') + '/emulators', { redirect: 'error' }).then(r => r.json());
for (const key of ['auth', 'firestore', 'functions']) {
  assert.equal(hub[key].host, '127.0.0.1');
  assert.equal(hub[key].port, run.ports[key]);
}

process.env.FIRESTORE_EMULATOR_HOST = new URL(origin('firestore')).host;
const require = createRequire(resolve('functions/package.json'));
const { initializeApp, deleteApp } = require('firebase-admin/app');
const { getFirestore, Timestamp } = require('firebase-admin/firestore');
const { buildUpdatedUserParentGrants } = require('./parent-link-removal-core.cjs');
const app = initializeApp({ projectId: PROJECT });
const db = getFirestore(app);
const accounts = JSON.parse(readFileSync(run.accounts, 'utf8'));
const teamId = 'qa-team-a', eventId = 'practice';
const team = db.doc('teams/' + teamId);
const owned = [];
const first = randomUUID(), second = randomUUID();
const sessionRef = session => team.collection('practiceSessions').doc(session);
const create = async (ref, data) => {
  await ref.create(data);
  owned.push(ref);
};
const authFixture = async role => {
  const url = origin('auth') + '/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=local-only';
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, redirect: 'error',
    body: JSON.stringify({ ...accounts[role], returnSecureToken: true }) });
  assert.equal(r.status, 200, 'local synthetic user sign-in');
  return (await r.json()).localId;
};

const checkClassicHouseholds = process.env.CLASSIC_HOUSEHOLDS === '1';
async function sdk(page, role, playerId, input, mutation) {
  return page.evaluate(async ({ account, playerId, input, first, teamId, eventId, projectId, mutation, checkClassicHouseholds }) => {
    const [{ initializeApp, deleteApp }, auth, fs, fn] = await Promise.all(
      ['app', 'auth', 'firestore', 'functions'].map(name => import('/js/vendor/firebase-' + name + '.js')));
    const app = initializeApp({ projectId, apiKey: 'local-only', appId: '1:0:web:practice-test' }, crypto.randomUUID());
    const store = fs.getFirestore(app);
    const attempt = async read => {
      try { return { result: await read() }; }
      catch (e) { return { code: e.code }; }
    };
    try {
      if (account) await auth.signInWithEmailAndPassword(auth.getAuth(app), account.email, account.password);
      if (mutation) {
        return await attempt(async () => (await fn.httpsCallable(fn.getFunctions(app), mutation.name)(mutation.data)).data);
      }
      const fromServer = async ref => {
        const snap = await fs.getDocFromServer(fs.doc(store, ref));
        if (snap.metadata.fromCache || snap.metadata.hasPendingWrites) throw Error('not a server read');
        return snap.exists();
      };
      const root = 'teams/' + teamId;
      const player = await attempt(() => fromServer(root + '/players/' + playerId));
      const privatePlayer = await attempt(() => fromServer(root + '/players/' + playerId + '/private/profile'));
      const exact = await attempt(() => fromServer(root + '/practiceSessions/' + first));
      const list = await attempt(async () => {
        const snap = await fs.getDocsFromServer(fs.collection(store, root + '/practiceSessions'));
        if (snap.metadata.fromCache || snap.metadata.hasPendingWrites) throw Error('not a server list');
        return snap.docs.some(doc => doc.id === first);
      });
      const call = fn.httpsCallable(fn.getFunctions(app), 'listParentPracticeSessions');
      const hit = await attempt(async () => (await call({ teamId, eventId })).data);
      const miss = await attempt(async () => (await call({ teamId, eventId: 'missing-' + first })).data);
      const pages = [];
      let cursor;
      do {
        const page = await attempt(async () => (await call({ teamId, limit: 1, ...input,
          ...(cursor && { cursor }) })).data);
        pages.push(page);
        cursor = page.result?.nextCursor;
        if (pages.length > 12) throw Error('cursor never exhausted');
      } while (cursor);
      const classic = checkClassicHouseholds ? await Promise.all([
        { order: 'stored-v1', limit: 150 },
        { eventId },
        { eventId: 'missing-' + first }
      ].map(payload => attempt(async () => (await call({ teamId, ...payload, projection: 'classic-v1' })).data))) : [];
      return { player, privatePlayer, exact, list, hit, miss, pages, classic };
    } finally {
      await fs.terminate(store);
      await deleteApp(app);
    }
  }, { account: role ? accounts[role] : null, playerId, input, first, teamId, eventId, projectId: PROJECT, mutation, checkClassicHouseholds });
}

const safeShape = data => ({
  teamIndex: data.parentTeamIds?.includes(teamId),
  links: Array.isArray(data.parentOf) ? data.parentOf.filter(link => link.teamId === teamId)
    .map(link => Object.hasOwn(link, 'playerId') ? 'canonical' : 'alias') :
    Object.hasOwn(data, 'parentOf') ? (data.parentOf === null ? 'null' : 'malformed') : 'absent',
  indexCount: data.parentPlayerKeys?.filter(key => key.startsWith(teamId + '::')).length ?? 0
});
const marker = 'Practice fixture drill', description = 'Practice fixture instructions';
let browser, original, profile, contacts, originalContacts, originalTeam;
const classicContract = ['classic', 'classic-control'].includes(version);
if (classicContract) {
  try {
    await verifyClassicContract();
  } finally {
    try { await db.terminate(); } finally { await deleteApp(app); }
  }
} else {
  await verifyHouseholds();
}

function assertClassicHousehold(rows, allowed, code = 'functions/permission-denied') {
  if (!checkClassicHouseholds) return;
  assert.equal(rows.length, 3);
  if (!allowed) {
    assert.deepEqual(rows, Array.from({ length: 3 }, () => ({ code })));
    return;
  }
  for (const page of rows) {
    assert.equal(page.result.projection, 'classic-v1');
    assert.equal(page.result.nextCursor, null);
  }
  assert.deepEqual(rows[0].result.items.map(item => item.id), [first, second]);
  assert.deepEqual(rows[1].result.items, rows[0].result.items.slice(0, 1));
  assert.deepEqual(rows[2].result.items, []);
}

async function verifyHouseholds() {
try {
  const uid = await authFixture('parent');
  profile = db.doc('users/' + uid);
  original = (await profile.get()).data();
  originalTeam = (await team.get()).data();
  const canonical = original.parentOf.find(link => link.teamId === teamId);
  const playerId = canonical.playerId;
  const { playerId: childId, ...rest } = canonical;
  const alias = { ...rest, childId };
  const siblingId = 'sibling-' + randomUUID();
  const sibling = { teamId, childId: siblingId };
  const key = teamId + '::' + playerId;
  const roster = team.collection('players').doc(playerId);
  contacts = roster.collection('private').doc('profile');
  originalContacts = (await contacts.get()).data();
  assert.equal((await roster.get()).get('active'), true);
  assert(originalContacts.parents.some(parent => parent.userId === uid));
  await create(team.collection('players').doc(siblingId), { active: true, parentUserId: uid });
  const event = (await team.collection('games').doc(eventId).get()).data();
  const date = event.date;
  const data = { title: 'Practice', date, endDate: event.end, eventId, status: 'published', homePacketGenerated: true,
    homePacketContent: { totalMinutes: 7, blocks: [{ type: 'drill', drillTitle: marker,
      title: marker, description, duration: 7 }] },
    attendance: { rosterSize: 3, players: [{ playerId, status: 'late', note: 'Private test note' }] } };
  await create(sessionRef(first), data);
  await create(sessionRef(second), { ...data, date: Timestamp.fromMillis(date.toMillis() - 86400000),
    eventId: 'second-' + first, homePacketGenerated: false });
  const { parentOf, ...noLinks } = original;
  assert(parentOf && noLinks.parentTeamIds.includes(teamId) && noLinks.parentPlayerKeys.includes(key));
  const mixed = { ...original, parentOf: [canonical, alias] };
  const mixedForRemoval = { ...original, parentOf: [{ teamId, playerId: siblingId }, alias],
    parentPlayerKeys: [key, teamId + '::' + siblingId] };
  browser = await launch(run);
  const prevention = version === 'prevention';
  const rosterSurvivor = prevention
    ? await removeViaRegisteredExports('roster')
    : { ...original, ...buildUpdatedUserParentGrants(mixedForRemoval, teamId, siblingId) };
  // Historical state must not be derived from the repaired writer.
  const historical = { ...mixedForRemoval, parentOf: [alias], parentPlayerKeys: [] };
  const householdSurvivor = prevention ? await removeViaRegisteredExports('classic') : historical;
  if (prevention) await removeViaRegisteredExports('react');

  async function removeViaRegisteredExports(writer) {
    await profile.set(mixedForRemoval);
    const siblingContact = team.collection('players').doc(siblingId).collection('private').doc('profile');
    const organizerRole = writer === 'react' ? 'second-parent' : 'coach';
    const organizerUserId = accounts[organizerRole].uid;
    const membership = db.collection('users/' + organizerUserId + '/familyMemberships').doc();
    const code = db.collection('accessCodes').doc();
    const grant = { organizerUserId, teamId, playerId: siblingId };
    if (writer !== 'roster') {
      await create(membership, { ...grant, status: 'active', userId: uid });
      await create(code, { ...grant, familyMembershipId: membership.id,
        status: 'accepted', type: 'household_invite', used: true, usedBy: uid });
    }
    if (!(await siblingContact.get()).exists) {
      await create(siblingContact, { parents: [] });
    }
    await siblingContact.update({ parents: [{ userId: uid }, { userId: accounts['second-parent'].uid }] });
    const context = await browser.newContext({ serviceWorkers: 'block' });
    const survivorBefore = await contacts.get();
    try {
      await lockPages(context);
      const page = await context.newPage();
      await page.goto(new URL('/robots.txt', run.site).href);
      const mutation = writer !== 'roster' ? {
        name: 'revokeHouseholdMemberAccess', data: { membershipId: membership.id }
      } : { name: 'removeParentFromPlayer', data: { teamId, playerId: siblingId, parentUserId: uid } };
      const refused = await sdk(page, 'other-coach', playerId, null, mutation);
      assert.deepEqual(refused, { code: writer !== 'roster' ? 'functions/not-found' : 'functions/permission-denied' });
      assert.deepEqual((await profile.get()).get('parentPlayerKeys'), mixedForRemoval.parentPlayerKeys);
      await signIn(page, run, organizerRole);
      const writerUrl = origin('web') + '/' + PROJECT + '/us-central1/' + mutation.name;
      const waitForCommit = () => page.waitForResponse(response =>
        response.url() === writerUrl && response.request().method() === 'POST' && response.ok());
      if (writer === 'roster') {
        await page.goto(new URL('/edit-roster.html?teamId=' + teamId, run.site).href);
        const button = page.locator('.remove-parent-btn[data-player-id="' + siblingId + '"][data-parent-id="' + uid + '"]');
        page.once('dialog', dialog => dialog.accept());
        const commit = waitForCommit();
        await button.click();
        await commit;
        await expect(button).toHaveCount(0);
      } else if (writer === 'classic') {
        await page.goto(new URL('/parent-dashboard.html', run.site).href);
        const button = page.locator('[data-family-plan-remove="' + membership.id + '"]');
        const commit = waitForCommit();
        await button.click();
        await commit;
        await expect(button).toHaveCount(0);
      } else {
        await page.goto(run.app + '#/parent-tools/household');
        await page.getByRole('button', { name: /^Revoke .+ access to / }).click();
        // Only this loopback callable is unreachable. Retry from the existing UI
        // and prove a new authenticated request reaches the actual transaction.
        const offline = route => route.abort('internetdisconnected');
        await page.route(writerUrl, offline);
        await page.getByRole('dialog').getByRole('button', { name: 'Revoke access' }).click();
        await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
        assert.equal((await membership.get()).get('status'), 'active');
        assert.deepEqual((await profile.get()).get('parentPlayerKeys'), mixedForRemoval.parentPlayerKeys);
        await page.unroute(writerUrl, offline);
        await page.getByRole('button', { name: 'Try again' }).click();
        const commit = waitForCommit();
        await page.getByRole('dialog').getByRole('button', { name: 'Revoke access' }).click();
        await commit;
        await expect(page.getByText('Household access revoked.', { exact: true })).toBeVisible();
      }
      if (writer !== 'roster') {
        const [member, audit] = await db.getAll(membership, code);
        assert.equal(member.get('accessStatus'), 'revoked');
        assert.equal(audit.get('revoked'), true);
        assert((await db.doc('publicUserProfiles/' + uid).get()).get('discoveryTeamIds').includes(teamId));
      }
      assert.deepEqual((await siblingContact.get()).get('parents'), [{ userId: accounts['second-parent'].uid }]);
      assert.deepEqual((await contacts.get()).data(), survivorBefore.data());
      return (await profile.get()).data();
    } finally {
      await context.close();
    }
  }
  const rosterLast = { ...original, ...buildUpdatedUserParentGrants(rosterSurvivor, teamId, playerId) };
  assert.deepEqual(rosterSurvivor.parentPlayerKeys, [key]);
  assert.deepEqual(householdSurvivor.parentPlayerKeys, prevention ? [key] : []);
  assert.deepEqual(rosterLast.parentTeamIds, []);
  const rows = [
    ['canonical', original, true, true, true],
    ['indexed-alias', { ...original, parentOf: [alias] }, true, false, true],
    ['mixed', mixed, true, true, true],
    ['mixed-reversed', { ...mixed, parentOf: [alias, canonical] }, true],
    ['mixed-siblings', { ...mixed, parentOf: [sibling, canonical],
      parentPlayerKeys: [...original.parentPlayerKeys, teamId + '::' + siblingId] }, true],
    ['absent', noLinks, true],
    ['team-only-absent', { ...noLinks, parentPlayerKeys: [] }, true],
    ['cleared', { ...noLinks, parentOf: [] }, false],
    ['null', { ...noLinks, parentOf: null }, false],
    ['wrong-type', { ...noLinks, parentOf: {} }, false],
    ['foreign-only', { ...noLinks, parentOf: [{ ...canonical, teamId: 'other' }] }, false],
    ['malformed-own-id', { ...mixed, parentOf: [{ ...alias, playerId: null }, canonical] }, false],
    ['missing-team-index', { ...mixed, parentTeamIds: [] }, false],
    ['stale-player-key', { ...mixed, parentOf: [alias],
      parentPlayerKeys: [teamId + '::missing'] }, false],
    ['keyless-alias', { ...mixed, parentOf: [alias], parentPlayerKeys: [] }, false],
    ['roster-removal-survivor', rosterSurvivor, true, false, true],
    ['household-removal-survivor', householdSurvivor, prevention, ...(prevention ? [false, true] : [])],
    ...(prevention ? [['historical-household-survivor', historical, false]] : []),
    ['last-link-removed', rosterLast, false],
    ['revoked-contact', { ...mixed, parentOf: [alias] }, false, undefined, undefined, 'revoked']
  ];
  const input = { startDate: new Date(date.toMillis() - 86400000).toISOString(), endDate: date.toDate().toISOString() };
  let reference;
  const summarize = value => value.code ?? value.result;
  for (const publicTeam of [false, true]) {
    await team.update({ isPublic: publicTeam });
    for (const [label, state, eligible, classic, react, contactStatus] of rows) {
      await profile.set(state);
      await contacts.set(contactStatus ? { parents: [{ userId: uid, status: contactStatus }] } : originalContacts);
      const before = safeShape((await profile.get()).data());
      const ctx = await browser.newContext({ serviceWorkers: 'block' });
      try {
        await lockPages(ctx);
        const page = await ctx.newPage();
        // Navigate to a neutral same-origin page before loading the real SDK.
        await page.goto(new URL('/favicon.ico', run.site).href).catch(() => {});
        if (new URL(page.url()).origin !== new URL(run.site).origin) await page.goto(run.site);
        const result = await sdk(page, 'parent', playerId, input);
        const allowed = eligible && (version !== 'baseline' || ['canonical', 'absent', 'team-only-absent'].includes(label));
        assertClassicHousehold(result.classic, allowed);
        if (allowed) {
          const hit = result.hit.result;
          assert(hit, JSON.stringify({ publicTeam, label, error: result.hit.code }));
          assert.equal(hit.items[0].id, first);
          assert.deepEqual(hit.items[0].homePacketContent, { totalMinutes: 7, blocks: [{
            type: 'drill', drillTitle: marker, title: marker, description, duration: 7
          }] });
          assert.equal(hit.items[0].attendance.lateCount, 1);
          assert.equal(hit.items[0].attendance.presentCount, 1);
          assert.equal(hit.items[0].attendance.rosterSize, 3);
          assert(!JSON.stringify(hit).includes('Private test note'));
          assert.deepEqual(result.miss.result, { teamId, items: [], limit: 1, nextCursor: null });
          const pages = result.pages.map(({ result, code }) => { assert(!code, code); return result; });
          assert.equal(pages.at(-1).nextCursor, null);
          assert.deepEqual(pages.flatMap(p => p.items).map(item => item.id), [first, second]);
          assert.deepEqual(pages[0].items, hit.items);
          const receipt = { hit, pages };
          reference ??= receipt;
          assert.deepEqual(receipt, reference);
        } else {
          for (const outcome of [result.hit, result.miss, ...result.pages]) {
            assert.deepEqual(outcome, { code: 'functions/permission-denied' });
          }
        }
        if (classic !== undefined) {
          assert.deepEqual([result.player.result, result.privatePlayer.result, result.exact.result, result.list.result], [true, true, true, true]);
        }
        if (label === 'historical-household-survivor') {
          assert.deepEqual(result.privatePlayer, { code: 'permission-denied' });
        }
        assert.deepEqual(safeShape((await profile.get()).data()), before, 'read-only callable changed profile');
        console.log(JSON.stringify({ label, publicTeam, before, player: summarize(result.player),
          direct: [summarize(result.exact), summarize(result.list)], callable: allowed }));
      } finally {
        await ctx.close();
      }

      if (classic === undefined && !['household-removal-survivor', 'historical-household-survivor'].includes(label)) continue;
      const surfaces = classic === undefined ? [
        ['Classic', run.site + 'parent-dashboard.html', false],
        ['React', run.app + '#/schedule', publicTeam]
      ] : [
        ['Classic', run.site + 'parent-dashboard.html', classic],
        ['React', run.app + '#/schedule', react]
      ];
      for (const [surface, route, visible] of surfaces) {
        for (const size of (prevention ? ['desktop', 'phone'] : publicTeam ? ['desktop'] : ['phone'])) {
          await profile.set(state);
          const context = await browser.newContext({ viewport: SIZES[size], isMobile: size === 'phone',
            hasTouch: size === 'phone', timezoneId: 'America/Chicago', locale: 'en-US', serviceWorkers: 'block' });
          let attempted = 0;
          context.on('request', request => {
            if (request.method() === 'POST' && /(?:documents:commit|Write\/channel)/.test(request.url())) attempted++;
          });
          await lockPages(context);
          const page = await context.newPage();
          try {
            await signIn(page, run, 'parent');
            const afterSignIn = safeShape((await profile.get()).data());
            const completion = sessionRef(first).collection('packetCompletions').doc(uid + '__' + playerId);
            const verifyCompletion = prevention && label === 'household-removal-survivor' &&
              surface === 'React' && !publicTeam && size === 'desktop';
            for (const warm of [false, true]) {
              if (warm) { await page.goto(route); await page.reload(); }
              else await page.goto(route);
              if (surface === 'React' && !visible) {
                await expect(page.getByText(/no events in this filter|no schedule events/i).first()).toBeVisible();
                await expect(page.getByText(description, { exact: true })).toHaveCount(0);
              } else if (surface === 'React') {
                const practice = size === 'phone'
                  ? page.getByRole('link', { name: /Practice.*Oak Street Gym/ }).filter({ visible: true })
                  : page.getByRole('link', { name: 'Event details', exact: true }).and(
                    page.locator('a[href*="/schedule/' + teamId + '/' + eventId + '?"]')).filter({ visible: true });
                await expect(practice).toHaveCount(1);
                await practice.click();
                await expect(page.getByText(/1 drill.*7 min/i).filter({ visible: true }).first()).toBeVisible();
                await expect(page.getByText('1/3 present, 1 late', { exact: true }).filter({ visible: true }).first()).toBeVisible();
                await expect(page.getByText(description, { exact: true }).filter({ visible: true }).first()).toBeVisible();
                if (verifyCompletion) {
                  if (!warm) {
                    assert.equal((await completion.get()).exists, false);
                    owned.push(completion);
                    await page.getByRole('button', { name: /Mark complete:/ }).click();
                  }
                  await expect(page.getByRole('heading', { name: 'Packet completed' })).toBeVisible();
                  assert.equal((await completion.get()).get('status'), 'completed');
                }
              } else if (visible) {
                await expect(page.getByText('Attendance: 1/1 present', { exact: true }).first()).toBeVisible();
                await page.getByRole('button', { name: 'Open Packet', exact: true }).filter({ visible: true }).first().click();
                await expect(page.getByText(description, { exact: true }).filter({ visible: true }).first()).toBeVisible();
              } else {
                await expect(page.getByText(/no (upcoming )?events/i).first()).toBeVisible();
                await expect(page.getByRole('button', { name: 'Open Packet', exact: true })).toHaveCount(0);
              }
              const afterView = safeShape((await profile.get()).data());
              assert.deepEqual(afterView, before);
              console.log(JSON.stringify({ label, surface, size, warm, packet: visible, before, afterSignIn, afterView, attempted }));
            }
          } finally {
            await context.close();
          }
        }
      }
    }
  }
  const ctx = await browser.newContext({ serviceWorkers: 'block' });
  try {
    await lockPages(ctx);
    const page = await ctx.newPage();
    await page.goto(run.site);
    for (const role of ['coach', 'assistant', 'helper', 'other-coach', 'newcomer', 'admin', 'second-parent', null]) {
      const r = await sdk(page, role, playerId, input);
      assertClassicHousehold(r.classic, role === 'second-parent', role ? 'functions/permission-denied' : 'functions/unauthenticated');
      if (role === 'second-parent') {
        assert.deepEqual({ hit: r.hit.result, pages: r.pages.map(p => p.result) }, reference);
      } else {
        const code = role ? 'functions/permission-denied' : 'functions/unauthenticated';
        for (const value of [r.hit, r.miss, ...r.pages]) assert.deepEqual(value, { code }, role);
        if ([null, 'newcomer', 'other-coach'].includes(role)) {
          for (const value of [r.exact, r.list]) assert.deepEqual(value, { code: 'permission-denied' }, role);
        }
      }
      console.log(JSON.stringify({ role, direct: [r.exact.code ?? r.exact.result, r.list.code ?? r.list.result],
        callable: r.hit.code ?? 'ok' }));
    }
  } finally {
    await ctx.close();
  }
} finally {
  try {
    await browser?.close();
  } finally {
    try {
      if (original) await profile.set(original);
      if (originalContacts) await contacts.set(originalContacts);
      if (originalTeam) await team.set(originalTeam);
    } finally {
      try {
        if (owned.length) {
          const batch = db.batch();
          for (const ref of owned) batch.delete(ref);
          await batch.commit();
          assert((await db.getAll(...owned)).every(doc => !doc.exists), 'owned fixtures left behind');
        }
      } finally {
        await db.terminate();
        await deleteApp(app);
      }
    }
  }
}

}

async function verifyClassicContract() {
  process.env.FIREBASE_AUTH_EMULATOR_HOST = new URL(origin('auth')).host;
  const { getAuth } = require('firebase-admin/auth');
  const auth = getAuth(app);
  const suffix = randomUUID();
  const root = 'teams/classic-' + suffix;
  const otherRoot = 'teams/other-' + suffix;
  const teamId = root.split('/')[1], otherTeamId = otherRoot.split('/')[1];
  const users = [];
  const fixtureUser = async () => {
    const email = randomUUID() + '@' + ['example', 'test'].join('.');
    const password = randomUUID();
    const { uid } = await auth.createUser({ email, password });
    users.push(uid);
    return { uid, email, password };
  };
  const doc = id => db.doc(root + '/practiceSessions/' + id);
  const width = 366 * 86400;
  const start = Date.parse('2025-03-07') / 1000;
  const base = new Timestamp(start, 2000);
  const eventId = 'series';
  const packet = { blocks: [{}, { title: '', description: ' Padded ', duration: '7 min' }, { duration: 4 }],
    totalMinutes: '00' };
  const rows = [
    ['r0', { date: '3/8/2026 1:55 AM', end: '3/8/2026 3:05 AM', eventId: 'dst__0', title: ' Padded ',
      location: ' Court ', status: ' cancelled ', homePacketGenerated: true, homePacketContent: packet,
      id: 'stored-id', teamId: 'stored-team', note: 'private sentinel',
      attendance: { rosterSize: 3, players: [{ status: 'late', note: 'private sentinel' }, { status: 'absent' }] } }],
    ['r1', { date: new Timestamp(Date.parse('2026-03-08T08:00Z') / 1000, 1000), eventId: 'dst__1' }],
    ['invalid', { date: 'meeting 2026', eventId: 'invalid' }],
    ['mixed-map', { date: { private: 'private sentinel' } }],
    ['mixed-bool', { date: false }],
    ['millis', { date: -1.75 }],
    ['zero', { date: 0 }],
    ['upper', { date: new Timestamp(start + width, 2000) }],
    ['edge', { date: base }],
    ['overflow', { date: new Timestamp(start, 1000) }],
    [' z ', { date: null, eventId: 'null' }],
    [' a ', { date: null }],
    ['missing', { eventId: 'undated' }],
    ['z', { date: base, eventId }],
    ['a', { date: base, eventId }],
    ...Array.from({ length: 151 }, (_, i) => ['tie-' + String(i).padStart(3, '0'), { date: base }])
  ];
  let localBrowser, control;
  try {
    const parent = await fixtureUser(), owner = await fixtureUser(), stranger = await fixtureUser();
    const unrelated = await team.collection('games').doc('practice').get();
    assert(unrelated.exists);
    const profile = db.doc('users/' + parent.uid);
    const emptyTeamId = 'empty-' + suffix;
    const grant = { parentTeamIds: [teamId, otherTeamId, emptyTeamId] };
    await create(profile, grant);
    await create(db.doc(root), { ownerId: owner.uid, name: 'Practice fixture' });
    await create(db.doc(otherRoot), { ownerId: owner.uid, name: 'Separate fixture' });
    await create(db.doc('teams/' + emptyTeamId), { ownerId: owner.uid, name: 'Empty fixture' });
    control = db.doc(otherRoot + '/practiceSessions/control');
    await create(control, { date: base, eventId, title: 'Separate fixture' });
    const batch = db.batch();
    for (const [id, fields] of rows) batch.create(doc(id), fields);
    await batch.commit();
    owned.push(...rows.map(([id]) => doc(id)));
    localBrowser = await launch(run);
    const invoke = async (account, callback, args = {}, timezoneId = 'America/Chicago') => {
      const ctx = await localBrowser.newContext({ timezoneId, serviceWorkers: 'block' });
      try {
        await lockPages(ctx);
        const page = await ctx.newPage();
        await page.goto(new URL('/robots.txt', run.site).href);
        return await page.evaluate(async ({ account, teamId, otherTeamId, projectId, args, script }) => {
          const [{ initializeApp, deleteApp }, auth, fs, fn] = await Promise.all(
            ['app', 'auth', 'firestore', 'functions'].map(name => import('/js/vendor/firebase-' + name + '.js')));
          const app = initializeApp({ projectId, apiKey: 'local-only', appId: '1:0:web:classic-test' }, crypto.randomUUID());
          const store = fs.getFirestore(app);
          try {
            if (account) {
              const { user } = await auth.signInWithEmailAndPassword(auth.getAuth(app), account.email, account.password);
              if (user.emailVerified) throw Error('fixture should be unconfirmed');
            }
            const functions = fn.getFunctions(app);
            const callable = fn.httpsCallable(functions, 'listParentPracticeSessions');
            const call = async (input, target = teamId) => (await callable({ teamId: target, ...input })).data;
            const collection = fs.collection(store, 'teams/' + teamId + '/practiceSessions');
            const fromServer = async query => {
              const result = await fs.getDocsFromServer(query);
              if (result.metadata.fromCache || result.metadata.hasPendingWrites) throw Error('not a server read');
              return result.docs;
            };
            const attempt = async read => {
              try { return { result: await read() }; }
              catch (e) { if (!e.code) throw e; return { code: e.code }; }
            };
            return await (0, eval)(script)({ call, collection, fromServer, fs, attempt, otherTeamId, args, auth, app });
          } finally {
            try { await fs.terminate(store); } finally { await deleteApp(app); }
          }
        }, { account, teamId, otherTeamId, projectId: PROJECT, args, script: '(' + callback.toString() + ')' });
      } finally {
        await ctx.close();
      }
    };
    const ordinaryRead = ({ call, args }) => Promise.all(args.map(async input => {
      let cursor, pages = [];
      do {
        const page = await call({ ...input, ...(cursor && { cursor }) });
        cursor = page.nextCursor;
        pages.push(page);
        if (pages.length > 160) throw Error('ordinary cursor did not exhaust');
      } while (cursor);
      return pages;
    }));
    const ordinaryInputs = [{}, { order: 'stored-v1' }, { startDate: '2025-03-07T00:00:00.000Z',
      endDate: '2026-03-08T00:00:00.000Z' }, { eventId }, { eventId: 'miss' }];
    const before = await invoke(parent, ordinaryRead, ordinaryInputs);
    await invoke(owner, ({ fs, collection }) => fs.updateDoc(fs.doc(collection, 'a'), { title: 'Staff edit' }));
    assert.equal((await doc('a').get()).get('title'), 'Staff edit');
    const after = await invoke(parent, ordinaryRead, ordinaryInputs);
    assert.equal(after[3][0].items[0].title, 'Staff edit');
    assert(before[3][0].items[0].title !== after[3][0].items[0].title);
    // Same fixture values on baseline and candidate, independent of randomly assigned fixture paths.
    console.log(JSON.stringify({ ordinary: JSON.parse(JSON.stringify({ before, after }).replaceAll(teamId, '<fixture>')) }));
    const classic = { projection: 'classic-v1', order: 'stored-v1' };
    if (version === 'classic-control') {
      assert.deepEqual(await invoke(parent, ({ call, attempt, args }) => attempt(() => call(args)), classic),
        { code: 'functions/invalid-argument' });
      return;
    }
    if (process.env.CLASSIC_REJECT_FIXTURE === '1') throw Error('injected fixture rejection');

    const checkAccess = ({ call, args, attempt, fromServer, collection, fs }) => Promise.all([
      attempt(() => call(args)), attempt(() => call({ eventId: 'series', projection: args.projection })),
      attempt(async () => (await fromServer(fs.query(collection, fs.orderBy('date', 'desc')))).length)
    ]);
    for (const [account, code, direct] of [[owner, 'permission-denied', { result: rows.length - 1 }],
      [stranger, 'permission-denied', { code: 'permission-denied' }], [null, 'unauthenticated', { code: 'permission-denied' }]]) {
      assert.deepEqual(await invoke(account, checkAccess, classic),
        [{ code: 'functions/' + code }, { code: 'functions/' + code }, direct]);
    }

    const display = await invoke(parent, async ({ call, collection, fromServer, fs, args, otherTeamId }) => {
      const { resolvePracticePacketSessionIdForEvent } = await import('/js/parent-dashboard-packets.js');
      const ordered = await fromServer(fs.query(collection, fs.orderBy('date', 'desc')));
      const expected = ordered.map(d => d.id);
      const lookup = key => fromServer(fs.query(collection, fs.where('eventId', '==', key), fs.limit(1)));
      const demand = (actual, expected, label) => {
        if (JSON.stringify(actual) !== JSON.stringify(expected)) throw Error(label);
      };
      const envelope = (page, limit) => {
        demand(Object.keys(page).sort(), ['items', 'limit', 'nextCursor', 'projection', 'teamId'], 'Classic envelope');
        demand([page.projection, page.limit], [args.projection, limit], 'page mode or limit');
      };
      let lastItems;
      for (const [initial, continued] of [[1, 1], [100, 100], [150, 150], [150, 17]]) {
        const items = [];
        let cursor, pages = 0;
        do {
          const limit = cursor ? continued : initial;
          const page = await call({ ...args, limit, ...(cursor && { cursor }) });
          envelope(page, limit);
          if (++pages > ordered.length || !page.items.length) throw Error('Classic traversal failed to advance');
          items.push(...page.items);
          cursor = page.nextCursor;
          if (cursor) {
            demand(Object.keys(cursor).sort(), ['afterId', 'kind', 'nanoseconds', 'seconds', 'teamId'], 'cursor keys');
            demand(cursor.afterId, page.items.at(-1).id, 'cursor is not last consumed');
          }
        } while (cursor !== null);
        demand(items.map(i => i.id), expected, 'Classic order differs from direct SDK');
        lastItems = items;
      }
      for (const [key, expected] of [['series', 'a'], ['undated', 'missing'], ['invalid', 'invalid'], ['miss', null]]) {
        const direct = await lookup(key);
        const exact = await call({ eventId: key, projection: args.projection });
        envelope(exact, 1);
        demand(exact.nextCursor, null, 'exact continued');
        demand(exact.items[0]?.id ?? null, direct[0]?.id ?? null, 'exact target differs from SDK');
        demand(exact.items[0]?.id ?? null, expected, 'fixture exact expected ID');
      }
      const separate = await call({ eventId: 'series', projection: args.projection }, otherTeamId);
      demand(separate.items[0].id, 'control', 'cross-team exact');
      const raw = ordered.map(d => ({ ...d.data(), sessionId: d.id }));
      const wire = value => value?.kind === 'timestamp'
        ? new fs.Timestamp(value.seconds, value.nanoseconds) : value?.value ?? null;
      const decoded = lastItems.map(i => ({ ...i, date: wire(i.date), endDate: wire(i.endDate), sessionId: i.id }));
      const event = { id: 'dst', date: '2026-03-08T07:55Z' };
      const select = rows => resolvePracticePacketSessionIdForEvent(event, rows);
      demand(select(raw), 'r0', 'raw Chicago recurrence target');
      demand(select(decoded), select(raw), 'decoded Chicago recurrence target');
      demand(select(decoded.map(row => row.id === 'r0' ? { ...row, date: '2026-03-08T01:55Z' } : row)), 'r1',
        'normalized wrong-target control');
      const hit = lastItems.find(i => i.id === 'r0');
      const millis = value => (value?.toDate ? value.toDate() : new Date(value)).getTime();
      const r0 = decoded.find(i => i.id === 'r0');
      const rawR0 = raw.find(i => i.sessionId === 'r0');
      demand([millis(r0.date), millis(r0.endDate)], [millis(rawR0.date), millis(rawR0.end)], 'DST display inputs');
      demand([millis(r0.date), millis(r0.endDate)], [Date.parse('2026-03-08T07:55Z'), Date.parse('2026-03-08T08:05Z')],
        'Chicago DST fixture');
      const summarizePacket = ({ blocks, totalMinutes }) => [
        totalMinutes || blocks.reduce((sum, b) => sum + (parseInt(b?.duration, 10) || 0), 0),
        blocks.map((b, i) => [b.drillTitle || b.title || 'Drill ' + (i + 1), parseInt(b.duration, 10) || 0, b.description])
      ];
      demand(summarizePacket(hit.homePacketContent), summarizePacket(rawR0.homePacketContent), 'packet display inputs');
      if (JSON.stringify(lastItems).includes('private sentinel')) throw Error('private field escaped projection');
      return hit;
    }, classic);
    assert.deepEqual(display, {
      id: 'r0', teamId, title: ' Padded ', location: ' Court ', status: 'draft', eventId: 'dst__0',
      date: { kind: 'text', value: '3/8/2026 1:55 AM' }, endDate: { kind: 'text', value: '3/8/2026 3:05 AM' },
      homePacketGenerated: true, homePacketContent: { totalMinutes: '00', blocks: [{}, { title: '', description: ' Padded ', duration: 7 },
        { duration: 4 }] },
      attendance: { hasRecordedAttendance: true, legacyVisible: true, recordedCount: 2, rosterSize: 3,
        presentCount: 1, lateCount: 1, absentCount: 1 }
    });
    const utc = await invoke(parent, async ({ call, collection, fromServer, fs, args }) => {
      const eventId = 'dst__0';
      const [legacy] = await fromServer(fs.query(collection, fs.where('eventId', '==', eventId), fs.limit(1)));
      const [item] = (await call({ projection: args.projection, eventId })).items;
      return [Date.parse(legacy.get('date')), Date.parse(item.date.value),
        Date.parse(legacy.get('end')), Date.parse(item.endDate.value)];
    }, classic, 'UTC');
    assert.deepEqual(utc, ['01:55', '01:55', '03:05', '03:05'].map(time => Date.parse('2026-03-08T' + time + 'Z')));
    const callAs = (input, target) => invoke(parent, ({ call, attempt, args }) =>
      attempt(() => call(args.input, args.target)), { input, target });
    const firstPage = await callAs({ ...classic, limit: 1 });
    assert.equal(firstPage.result.items[0].id, 'mixed-map');
    const continuation = { ...classic, cursor: firstPage.result.nextCursor, limit: 1 };
    const stable = await callAs(continuation);
    assert.deepEqual(await callAs(continuation), stable);
    await profile.update({ parentOf: [] });
    assert.deepEqual(await callAs(continuation), { code: 'functions/permission-denied' });
    assert.deepEqual(await callAs({ eventId, projection: classic.projection }), { code: 'functions/permission-denied' });
    await profile.set(grant);
    assert.deepEqual(await callAs(continuation), stable);
    await doc('mixed-map').update({ title: 'Changed anchor' });
    assert.deepEqual(await callAs(continuation), { code: 'functions/invalid-argument' });
    assert.equal((await callAs({ ...classic, limit: 1 })).result.items[0].title, 'Changed anchor');
    assert.equal((await control.get()).get('title'), 'Separate fixture');
    assert.deepEqual(await callAs(classic, emptyTeamId), {
      result: { teamId: emptyTeamId, items: [], limit: 100, nextCursor: null, projection: classic.projection }
    });
    const unrelatedAfter = await unrelated.ref.get();
    assert(unrelatedAfter.updateTime.isEqual(unrelated.updateTime));
    assert.deepEqual(unrelatedAfter.data(), unrelated.data());
  } finally {
    try {
      await localBrowser?.close();
    } finally {
      try {
        if (owned.length) {
          const batch = db.batch();
          for (const ref of owned) batch.delete(ref);
          await batch.commit();
          assert((await db.getAll(...owned)).every(snap => !snap.exists));
        }
      } finally {
        const removed = await auth.deleteUsers(users);
        assert.equal(removed.failureCount, 0);
        if (users.length) assert.equal((await auth.getUsers(users.map(uid => ({ uid })))).notFound.length, users.length);
        console.log('Classic SDK fixture cleanup verified');
      }
    }
  }
}
