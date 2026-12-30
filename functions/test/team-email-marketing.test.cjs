const test = require('node:test');
const assert = require('node:assert/strict');
const { queueParentReview, handleUnsubscribe } = require('../parent-marketing-core.cjs');

const token = 'a'.repeat(43);
async function request(body, overrides = {}, db = {}) {
  const res = {
    set() { return this; },
    status(code) { this.code = code; return this; },
    end() { return this.code; }
  };
  return handleUnsubscribe(db, {
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    method: 'POST', query: { token }, rawBody: Buffer.from(body), ...overrides
  }, res);
}

test('link scanners, invalid forms and guesses cannot change preferences', async () => {
  assert.equal(await request('', { method: 'GET' }), 405);
  for (const body of ['', 'confirm=bad', 'email=a@example.org', 'List-Unsubscribe=false', 'confirm=' + token + '&confirm=bad']) {
    assert.equal(await request(body), 400);
  }
  const unknown = { doc: path => path, runTransaction: fn => fn({ get: async () => ({ exists: false }) }) };
  assert.equal(await request('confirm=' + token, {}, unknown), 404);
  assert.equal(await request('List-Unsubscribe=One-Click', { query: {} }, unknown), 400);
  assert.equal(await request('confirm=' + token), 503);
  const form = new FormData();
  form.set('List-Unsubscribe', 'One-Click');
  const response = new Response(form);
  assert.equal(await request('', {
    headers: { 'content-type': response.headers.get('content-type') },
    rawBody: Buffer.from(await response.arrayBuffer())
  }, unknown), 404);
});

test('incomplete or multi-address inputs are rejected before any delivery', async () => {
  const base = { teamId: 't', playerId: 'p', campaign: 'review', email: 'a@example.org',
    subject: 'Recap', text: 'Season', html: '<body>Season</body>', postalAddress: 'address', consentReference: 'consent' };
  for (const patch of [{ consentReference: '' }, { postalAddress: '' }, { email: 'a,b@example.org' },
    { subject: 'Hi\nBcc: bad' }, { html: 'no footer target' }, { playerId: 'a/b' }]) {
    await assert.rejects(queueParentReview({}, { ...base, ...patch }), /Invalid review/);
  }
});
