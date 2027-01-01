// Opt-in: use a new isolated factory testcopy (never a shared/long-lived run).
// TESTCOPY_FEATURES=packets node <factory-qa-dir>/testcopy.mjs start "$PWD" --run practice-households
// node tests/smoke/parent-practice-households-emulator.mjs <factory-qa-dir> practice-households candidate
// Pass "prevention" for the future-removal regression, or "candidate" for the original #6657 candidate.
// Pass "baseline" only for the pre-#6657 callable.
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
assert(id && ['baseline', 'candidate', 'prevention'].includes(version), 'Specify the isolated testcopy run and version');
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

async function sdk(page, role, playerId, input, mutation) {
  return page.evaluate(async ({ account, playerId, input, first, teamId, eventId, projectId, mutation }) => {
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
      return { player, privatePlayer, exact, list, hit, miss, pages };
    } finally {
      await fs.terminate(store);
      await deleteApp(app);
    }
  }, { account: role ? accounts[role] : null, playerId, input, first, teamId, eventId, projectId: PROJECT, mutation });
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
