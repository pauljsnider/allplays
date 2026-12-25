const assert = require('node:assert/strict');
const test = require('node:test');
const { createBatchedDocumentReader, createExpiringLoader } = require('../public-read-efficiency-core.cjs');

test('batches and deduplicates document reads made in the same turn', async () => {
  const calls = [];
  const readDocument = createBatchedDocumentReader({
    doc: (path) => path,
    async getAll(...paths) {
      calls.push(paths);
      return paths.map((path) => ({ path }));
    }
  });
  const first = await Promise.all(['control', 'receipt-1', 'control', 'receipt-2'].map(readDocument));
  assert.deepEqual(first.map(({ path }) => path), ['control', 'receipt-1', 'control', 'receipt-2']);
  assert.equal((await readDocument('archive')).path, 'archive');
  assert.deepEqual(calls, [['control', 'receipt-1', 'receipt-2'], ['archive']]);
});

test('rejects every read in a batch that failed', async () => {
  const readDocument = createBatchedDocumentReader({
    doc: (path) => path,
    getAll: async () => { throw new Error('unavailable'); }
  });
  const results = await Promise.allSettled(['a', 'b'].map(readDocument));
  assert.deepEqual(results.map(({ status }) => status), ['rejected', 'rejected']);
});

test('expires entries, shares in-flight loads, and does not retain failures', async () => {
  const load = createExpiringLoader({ ttlMs: 60_000, maxEntries: 50 });
  let loads = 0;
  const next = async () => ++loads;
  assert.deepEqual(await Promise.all([load('a', next, 0), load('a', next, 0)]), [1, 1]);
  assert.equal(await load('a', next, 59_999), 1);
  assert.equal(await load('a', next, 60_000), 2);
  await assert.rejects(load('b', async () => { throw new Error('unavailable'); }, 0));
  assert.equal(await load('b', next, 0), 3);
});

test('evicts the oldest entry at the size bound', async () => {
  const load = createExpiringLoader({ ttlMs: 60_000, maxEntries: 2 });
  let loads = 0;
  const next = async () => ++loads;
  for (const key of ['a', 'b', 'c']) await load(key, next, 0);
  assert.equal(await load('c', next, 1), 3);
  assert.equal(await load('b', next, 1), 2);
  assert.equal(await load('a', next, 1), 4);
});
