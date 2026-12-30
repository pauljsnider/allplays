import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc } from 'firebase/firestore';

const rules = readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8');
const projectId = process.env.FIRESTORE_EMULATOR_PROJECT_ID || `allplays-team-email-rules-${Date.now()}`;

describe('team email send Firestore boundary', () => {
  it('keeps the client-writable relay collection server-only', () => {
    const block = rules.slice(rules.indexOf('match /emailSends/{sendId}'), rules.indexOf('// Chat messages subcollection'));
    expect(block).toContain('allow create, update, delete: if false;');
    expect(block).not.toContain('allow create: if');
  });

  describe.skipIf(!process.env.FIRESTORE_EMULATOR_HOST)('rules engine coverage', () => {
    let testEnv;

    beforeAll(async () => {
      testEnv = await initializeTestEnvironment({ projectId, firestore: { rules } });
    }, 30000);
    beforeEach(async () => {
      await testEnv.clearFirestore();
      await testEnv.withSecurityRulesDisabled(async (context) => {
        await setDoc(doc(context.firestore(), 'teams', 'team-1'), {
          ownerId: 'owner-1',
          adminEmails: ['coach@example.com']
        });
        await setDoc(doc(context.firestore(), 'users', 'platform-admin'), { isAdmin: true });
        await setDoc(doc(context.firestore(), 'users', 'parent-1'), { parentTeamIds: ['team-1'] });
      });
    }, 30000);
    afterAll(async () => {
      await testEnv?.cleanup();
    }, 30000);

    it('queues private review jobs once and applies each parent’s opt-out across rosters', async () => {
      const { createRequire } = await import('node:module');
      const local = createRequire(new URL('../../functions/package.json', import.meta.url));
      const { queueParentReview, handleUnsubscribe } = local('./parent-marketing-core.cjs');
      const { Firestore } = local('firebase-admin/firestore');
      const db = new Firestore({ projectId });
      const email = 'parent@example.org';
      const base = { email, teamId: 't', playerId: 'p', campaign: 'season',
        text: 'Review', html: '<body>Review</body>', subject: 'Recap', postalAddress: 'Test & Co', consentReference: 'opt-in' };
      const send = { dryRun: false, getUser: async () => ({ emailVerified: true, email }) };
      const other = 'second@example.org';
      const pending = db.collection('pendingParentContacts');
      const contact = { teamId: 't', playerId: 'p', email, emailLower: email, status: 'pending', emailEnabled: true };
      try {
        await db.doc('teams/t/players/p').set({ active: true });
        await pending.doc('one').set({ ...contact, emailEnabled: false, notificationsEnabled: false });
        await pending.doc('two').set({ ...contact, teamId: 's', playerId: 'q' });
        await pending.doc('other').set({ ...contact, email: other, emailLower: other });
        expect(await queueParentReview(db, base, send)).toBe('ineligible');
        await pending.doc('one').set(contact);
        expect(await queueParentReview(db, base)).toBe('eligible');
        expect((await db.collection('mail').get()).empty).toBe(true);
        const concurrent = await Promise.all([base, { ...base, email: email.toUpperCase() }].map(input => queueParentReview(db, input, send)));
        expect(concurrent.sort()).toEqual(['already-queued', 'queued']);
        await expect(queueParentReview(db, { ...base, subject: 'Changed' }, send)).rejects.toThrow('Conflicting');
        const jobs = await db.collection('mail').get();
        expect(jobs.size).toBe(1);
        const job = jobs.docs[0].data();
        expect(job.to).toEqual([email]);
        const token = job.headers['List-Unsubscribe'].match(/token=([\w-]{43})>$/)[1];
        expect(job.headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
        for (const body of [job.message.html, job.message.text]) expect(body).toContain('unsubscribe.html#' + token);
        const res = { set() { return this; }, status(code) { this.code = code; return this; }, end() { return this.code; } };
        const post = body => handleUnsubscribe(db, { method: 'POST', query: { token },
          headers: { 'content-type': 'application/x-www-form-urlencoded' }, rawBody: Buffer.from(body) }, res);
        expect(await post('List-Unsubscribe=One-Click')).toBe(204);
        const first = (await pending.doc('one').get()).data();
        expect(first).toMatchObject({ ...contact, marketingEnabled: false });
        expect(await post('confirm=' + token)).toBe(204);
        expect((await pending.doc('one').get()).data()).toEqual(first);
        expect((await pending.doc('two').get()).get('marketingEnabled')).toBe(false);
        expect((await pending.doc('other').get()).data()).not.toHaveProperty('marketingEnabled');
        expect(await queueParentReview(db, { ...base, email: other }, send)).toBe('queued');
        await pending.doc('one').set(contact);
        await pending.doc('two').delete();
        expect(await queueParentReview(db, { ...base, campaign: 'import' }, send)).toBe('suppressed');
        await pending.doc('one').delete();
        await db.doc('teams/t/players/p/private/profile').set({ parents: [{ email, userId: 'u' }] });
        await db.doc('users/u').set({ parentOf: [{ teamId: 't', playerId: 'p' }] });
        expect(await queueParentReview(db, { ...base, campaign: 'next' }, send)).toBe('suppressed');
        const fresh = 'linked@example.org';
        await db.doc('teams/t/players/p/private/profile').set({ parents: [{ email: fresh, userId: 'u' }] });
        expect(await queueParentReview(db, { ...base, email: fresh }, send)).toBe('ineligible');
        expect(await queueParentReview(db, { ...base, email: fresh }, {
          ...send, getUser: async () => ({ email: fresh, emailVerified: true })
        })).toBe('queued');
        const linkedJob = (await db.collection('mail').where('to', 'array-contains', fresh).get()).docs[0];
        const linkedToken = linkedJob.get('message.text').match(/#([\w-]{43})/)[1];
        expect(await post('confirm=' + linkedToken)).toBe(204);
        await db.doc('teams/t/players/p').set({ parents: [{ email: fresh, userId: 'u' }] });
        await db.doc('teams/t/players/p/private/profile').delete();
        expect(await queueParentReview(db, { ...base, campaign: 'next', email: fresh }, send)).toBe('suppressed');
        expect(await queueParentReview(db, { ...base, campaign: 'next', email: other }, send)).toBe('queued');
        for (const name of ['parentMarketingTokens', 'parentMarketingPreferences', 'parentReviewDeliveries', 'mail', 'pendingParentContacts']) {
          const path = (await db.collection(name).limit(1).get()).docs[0].ref.path;
          for (const actor of [testEnv.unauthenticatedContext(), testEnv.authenticatedContext('owner-1'), testEnv.authenticatedContext('parent-1')]) {
            const ref = doc(actor.firestore(), path);
            await assertFails(getDoc(ref));
            await assertFails(setDoc(ref, { marketingEnabled: true }));
          }
        }
      } finally {
        await db.terminate();
      }
    }, 30000);

    it('limits reading sent history to staff and denies client writes even for the owner', async () => {
      const historyDoc = (context, id = 'sent-1') => doc(context.firestore(), 'teams', 'team-1', 'teamEmails', id);
      await testEnv.withSecurityRulesDisabled(async (context) => {
        await setDoc(historyDoc(context), { subject: 'Synthetic sent update' });
      });
      const owner = testEnv.authenticatedContext('owner-1');
      const assistant = testEnv.authenticatedContext('coach-1', { email: 'coach@example.com', email_verified: true });
      const parent = testEnv.authenticatedContext('parent-1');

      await assertSucceeds(getDoc(historyDoc(owner)));
      await assertSucceeds(getDoc(historyDoc(assistant)));
      await assertFails(getDoc(historyDoc(parent)));
      await assertFails(getDoc(historyDoc(testEnv.unauthenticatedContext())));
      await assertFails(setDoc(historyDoc(owner, 'new-email'), { subject: 'Client write' }));
    });

    it('denies owner, team admin, platform admin, and parent creates', async () => {
      const actors = [
        { context: testEnv.authenticatedContext('owner-1'), uid: 'owner-1' },
        { context: testEnv.authenticatedContext('coach-1', { email: 'coach@example.com' }), uid: 'coach-1' },
        { context: testEnv.authenticatedContext('platform-admin'), uid: 'platform-admin' },
        { context: testEnv.authenticatedContext('parent-1'), uid: 'parent-1' }
      ];
      for (const [index, actor] of actors.entries()) {
        await assertFails(setDoc(doc(actor.context.firestore(), 'teams', 'team-1', 'emailSends', `send-${index}`), {
          teamId: 'team-1',
          createdBy: actor.uid,
          recipients: ['external@example.com'],
          subject: 'Relay',
          body: 'Blocked'
        }));
      }
    });
  });
});
