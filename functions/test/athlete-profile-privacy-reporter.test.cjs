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

test('privacy gate names the failed case and its line, never its message', async () => {
  const { default: report, expectedCases, verifiedOutput } = await import('./athlete-profile-privacy-reporter.mjs');
  const [name] = expectedCases;
  const cause = Object.assign(new Error('private fixture text'), { code: 'ERR_ASSERTION',
    stack: 'Error: private fixture text\n at x (/a/athlete-profile-privacy.emulator.cjs:123:7)' });
  const error = { failureType: 'testCodeFailure', cause };
  const fail = (data) => ({ type: 'test:fail', data: { nesting: 0, name, details: { duration_ms: 12.4, error }, ...data } });
  const render = async events => { let output = ''; for await (const line of report(events)) output += line; return output; };
  const output = await render([fail(), fail({ nesting: 1 }), fail({ name: 'private fixture text' })]);
  assert.equal(output, `FAILED ${name} (testCodeFailure, ERR_ASSERTION, line 123, 12 ms)\nFAILED an unknown case\n`);
  assert.equal(verifiedOutput({ status: 0 }, output), false);
  assert.match(await render([fail({ details: undefined })]), /\(0 ms\)/);
});
