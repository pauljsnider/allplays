// One reviewed JSON record on stdin. No client or public endpoint can initiate a send.
// Use the same Firestore SDK instance for transactions and FieldValue sentinels.
const fromFunctions = require('node:module').createRequire(require.resolve('../functions/package.json'));
const { initializeApp } = fromFunctions('firebase-admin/app');
const { getAuth } = fromFunctions('firebase-admin/auth');
const { getFirestore } = fromFunctions('firebase-admin/firestore');
const { readFileSync } = require('node:fs');
const { queueParentReview } = require('../functions/parent-marketing-core.cjs');

async function main() {
  const input = JSON.parse(readFileSync(0, 'utf8'));
  const app = initializeApp({ projectId: 'game-flow-c6311' });
  const result = await queueParentReview(getFirestore(app), input, {
    dryRun: process.argv.length !== 3 || process.argv[2] !== '--queue',
    getUser: uid => getAuth(app).getUser(uid)
  });
  console.log(result);
}

main().catch(() => {
  console.error('Could not confirm review status. Check the input and retry with the same campaign and recipient.');
  process.exitCode = 1;
});
