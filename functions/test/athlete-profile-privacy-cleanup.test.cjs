'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { removeSeasonFixtures } = require('./athlete-profile-privacy-local.cjs');

test('season teardown avoids transaction locks and binds each delete to its owned version', async () => {
  const stamp = n => ({ isEqual: other => other.n === n, n });
  const created = stamp(1), version = stamp(2);
  const owned = new Map(['unchanged', 'missing', 'replaced', 'edited'].map(path => [path, { created, version }]));
  const deletes = [];
  let committed = false;
  const db = {
    doc: path => ({ path }),
    runTransaction() { throw Object.assign(new Error('Transaction lock timeout'), { code: 10 }); },
    async getAll(...refs) {
      return refs.map(ref => ({
        ref, exists: ref.path !== 'missing',
        createTime: ref.path === 'replaced' ? stamp(3) : created,
        updateTime: ref.path === 'edited' ? stamp(4) : version
      }));
    },
    batch: () => ({
      delete(ref, condition) { deletes.push([ref.path, condition]); },
      async commit() { committed = true; }
    })
  };
  await removeSeasonFixtures(db, owned);
  assert.deepEqual(deletes, [['unchanged', { lastUpdateTime: version }]]);
  assert.equal(committed, true);
});
