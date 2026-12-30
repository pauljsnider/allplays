'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');

test('privacy gate requires every named test, complete clean totals and successful child exit', async () => {
  const { default: report, expectedCases, verifiedOutput } = await import('./athlete-profile-privacy-reporter.mjs');
  const n = expectedCases.length;
  const passing = expectedCases.map(name => ({ type: 'test:pass', data: { name, nesting: 0 } }));
  const counts = { tests: n, passed: n, skipped: 0, cancelled: 0, failed: 0, todo: 0 };
  const summary = (changes = {}) => ({
    type: 'test:summary', data: { success: true, counts: { ...counts, ...changes } }
  });
  async function render(events) {
    let output = '';
    for await (const line of report(events)) output += line;
    return output;
  }
  const ok = { status: 0 };
  const complete = await render([...passing, summary()]);
  assert.equal(verifiedOutput(ok, complete), true);
  assert.equal(verifiedOutput({ status: 1 }, complete), false);
  assert.equal(verifiedOutput({ status: null }, complete), false);

  for (const events of [
    [], passing, [...passing.slice(1), summary()],
    [...passing.slice(1), passing[1], summary()],
    [{ type: 'test:stdout', data: { message: complete } }, summary()],
    [{ ...passing[0], data: { ...passing[0].data, skip: true } }, ...passing.slice(1), summary()],
    [...passing, { type: 'test:fail' }, summary()],
    ...['failed', 'skipped', 'cancelled', 'todo'].map(key => [...passing, summary({ [key]: 1 })]),
    [...passing, summary({ tests: 0, passed: 0 })]
  ]) assert.equal(verifiedOutput(ok, await render(events)), false);
});
