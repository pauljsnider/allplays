'use strict';

// Drop the final acknowledgement inside the local Admin RPC transport, after
// Firestore replies successfully. Count every invocation here, below GAX retry.
require('./resource-packets-network-guard.cjs');
const { AsyncLocalStorage } = require('node:async_hooks');
const { status, InterceptingCall } = require('@grpc/grpc-js');
const grpc = require('@grpc/grpc-js/build/src/client-interceptors');
const loss = new AsyncLocalStorage();
const originalIntercept = grpc.getInterceptingCall;
grpc.getInterceptingCall = function (interceptors, method, ...rest) {
  const state = loss.getStore();
  if (!state || method.path !== '/google.firestore.v1.Firestore/Commit') {
    return originalIntercept(interceptors, method, ...rest);
  }
  const fault = (options, next) => {
    let selected = false;
    return new InterceptingCall(next(options), {
      sendMessage(message, send) {
        selected = message.writes?.some(write => state.seasonSave
          ? write.update?.name.endsWith('/athleteProfiles/' + state.profileId)
          : write.update?.name.includes('/athleteProfilePrivacyReceipts/') &&
            write.update.fields?.profileId?.stringValue === state.profileId);
        if (selected) state.sends++;
        send(message);
      },
      start(metadata, _listener, start) {
        start(metadata, {
          onReceiveStatus(result, receive) {
            if (selected && result.code === status.OK && ++state.accepted === 1) {
              receive({ ...result, code: status.UNAVAILABLE, details: 'Synthetic acknowledgement dropped' });
            } else receive(result);
          }
        });
      }
    });
  };
  return originalIntercept({ ...interceptors, callInterceptors: [...interceptors.callInterceptors, fault] }, method, ...rest);
};

const { bucketNames, isolatedAdmin, storageOrigin } = require('./athlete-profile-privacy-local.cjs');
const app = isolatedAdmin();
const firestore = app.firestore();
const functions = require('firebase-functions/v1');
const { FieldValue } = require('firebase-admin/firestore');
const { registerAthleteProfilePrivacy } = require('../athlete-profile-privacy-callable.cjs');
const { createAthleteSeasonOptionsHandler } = require('../athlete-profile-seasons.cjs');
const { createAthleteProfileProjectionSaveHandler, createParentAthleteProfileSaveHandler } = require('../athlete-profile-projection-core.cjs');
const { createDeletedAthleteProfilePrivacyHandler } = require('../account-deletion-core.cjs');
const { createVerifiedEmailSensitiveActionGuard } = require('../verified-email-policy.cjs');
const HttpsError = functions.https.HttpsError;
const deps = {
  firestore, auth: app.auth(), FieldValue, HttpsError,
  assertSensitiveWrite: createVerifiedEmailSensitiveActionGuard({ firestore, HttpsError }),
  getBuckets: () => ({ primaryBucket: app.storage().bucket(bucketNames[0]), imageBucket: app.storage().bucket(bucketNames[1]) })
};

function fixtureBucket(bucket) {
  return {
    name: bucket.name, getFiles: options => bucket.getFiles(options),
    file(name) {
      const file = bucket.file(name);
      return {
        getMetadata: () => file.getMetadata(),
        async setMetadata(patch, condition) {
          const profileId = name.split('/')[2];
          if (bucket.name === bucketNames[1] && (await gate(profileId).get()).data()?.failSecondary) {
            throw new Error('Synthetic second bucket patch failed');
          }
          await file.setMetadata(patch, condition);
          // The emulator adds tokens on PATCH. Use its local token deletion
          // command to model a confirmed replacement without faking readback.
          const key = 'firebaseStorageDownloadTokens';
          const [updated] = await file.getMetadata();
          for (const token of updated.metadata[key].split(',')) {
            if (token === patch.metadata[key]) continue;
            const url = new URL(storageOrigin + '/v0/b/' + bucket.name + '/o/' + encodeURIComponent(name));
            url.searchParams.set('delete_token', token);
            const response = await fetch(url, { method: 'POST', headers: { Authorization: 'Bearer owner' } });
            if (!response.ok) throw new Error('Synthetic token replacement failed');
          }
          return file.getMetadata();
        }
      };
    }
  };
}
const fixtureDeps = {
  ...deps, getBuckets: () => Object.fromEntries(
    Object.entries(deps.getBuckets()).map(([name, bucket]) => [name, fixtureBucket(bucket)]))
};
Object.assign(exports, registerAthleteProfilePrivacy(functions, deps));
exports.startUnmodifiedFixture = registerAthleteProfilePrivacy(functions, { ...deps, enabled: true }).updateAthleteProfilePrivacy;
exports.startFixture = registerAthleteProfilePrivacy(functions, { ...fixtureDeps, enabled: true }).updateAthleteProfilePrivacy;
exports.recoverFixture = registerAthleteProfilePrivacy(functions, fixtureDeps).updateAthleteProfilePrivacy;
exports.getAthleteSeasonOptions = functions.https.onCall(createAthleteSeasonOptionsHandler(deps));
exports.saveParentAthleteProfile = functions.https.onCall(createParentAthleteProfileSaveHandler(deps));
exports.saveAthleteProfileProjection = functions.https.onCall(createAthleteProfileProjectionSaveHandler(deps));
const cleanup = createDeletedAthleteProfilePrivacyHandler(deps);
exports.cleanupDeletedAthleteProfilePrivacy = functions.firestore.document('athleteProfiles/{profileId}')
  .onDelete(async snapshot => {
    await cleanup(snapshot);
    const controls = gate(snapshot.id);
    if (!(await controls.get()).data()?.repeatCleanup) return;
    await controls.update({ cleanupDone: true });
    if (!await waitForRelease(controls, 'releaseCleanup')) throw new Error('Synthetic cleanup gate expired');
    await cleanup(snapshot);
    const { deferredWitness } = (await controls.get()).data();
    // Background triggers in the CLI are serialized. Re-deliver the recorded
    // update only after the real deletion and owner recreation have completed.
    const restore = ({ createTime, updateTime, fields }) => ({
      id: snapshot.id, ref: snapshot.ref, exists: true, createTime, updateTime, data: () => fields
    });
    await witness({ before: restore(deferredWitness.before), after: restore(deferredWitness.after) });
    await controls.update({ duplicateDone: true });
  });

const { createAthleteProfilePrivacyHandler, createAthletePrivacyReceiptWitness } = require('../athlete-profile-privacy-core.cjs');
const transitionWithLoss = createAthleteProfilePrivacyHandler({ ...fixtureDeps, enabled: true });
const gate = profileId => firestore.doc('privacyTestGates/' + profileId);
exports.seasonSaveFaultFixture = functions.https.onCall(async ({ projection, payload }, context) => {
  const control = gate(payload.profileId);
  const controlSnap = await control.get();
  const config = controlSnap.data();
  if (config?.uid !== context.auth?.uid) throw new HttpsError('permission-denied', 'Fixture not owned.');
  const outcome = { profileId: payload.profileId, attempts: 0, sends: 0, accepted: 0, seasonSave: true };
  const testDb = {
    doc: path => firestore.doc(path),
    runTransaction: (callback, options) => firestore.runTransaction(async tx => {
      const attempt = ++outcome.attempts;
      if (attempt === 2 && config.change) {
        const { path, patch, remove, version } = config.change;
        const target = firestore.doc(path);
        await firestore.runTransaction(async other => {
          const current = await other.get(target);
          const same = version ? current.exists && current.updateTime.isEqual(version) : !current.exists;
          if (!same) throw new Error('Fixture target changed before retry.');
          if (remove) other.delete(target);
          else if (current.exists) other.update(target, patch);
          else other.create(target, patch);
        });
      }
      if (attempt === 2 && config.disable) await app.auth().updateUser(config.uid, { disabled: true });
      const transaction = attempt === 2 && config.readFailure ? {
        get(ref) {
          if (ref.path === config.readFailure) throw new Error('Synthetic second read failure');
          return tx.get(ref);
        },
        set: tx.set.bind(tx)
      } : tx;
      const result = await callback(transaction);
      if (attempt === 1 && config.fault !== 'lose') {
        const retry = config.fault === 'retry';
        throw Object.assign(new Error('Synthetic transaction failure'), { code: retry ? status.ABORTED : status.PERMISSION_DENIED });
      }
      return result;
    }, options)
  };
  const handler = (projection ? createAthleteProfileProjectionSaveHandler : createParentAthleteProfileSaveHandler)({
    ...deps, firestore: testDb
  });
  try {
    return await (config.fault === 'lose' ? loss.run(outcome, () => handler(payload, context)) : handler(payload, context));
  } finally {
    await control.update({ attempts: outcome.attempts, sends: outcome.sends, accepted: outcome.accepted },
      { lastUpdateTime: controlSnap.updateTime });
  }
});

exports.loseCommitFixture = functions.https.onCall(async (data, context) => {
  const state = { profileId: data.profileId, sends: 0, accepted: 0 };
  return loss.run(state, async () => {
    try {
      return await transitionWithLoss(data, context);
    } finally {
      await gate(state.profileId).update({ sends: state.sends, accepted: state.accepted });
    }
  });
});
const witness = createAthletePrivacyReceiptWitness(deps);
async function waitForRelease(controls, field) {
  const until = Date.now() + 20000;
  do {
    const state = (await controls.get()).data();
    if (!state) return false;
    if (state[field]) return true;
    await new Promise(resolve => setTimeout(resolve, 100));
  } while (Date.now() < until);
  return false;
}

const stamp = t => ({ seconds: t.seconds, nanoseconds: t.nanoseconds });
exports.witnessAthleteProfilePrivacyCommit = functions.runWith({ failurePolicy: true })
  .firestore.document('athleteProfiles/{profileId}').onUpdate(async change => {
    const { before, after } = change;
    const controls = gate(after.id);
    const state = (await controls.get()).data();
    if (after.data().mediaHold === true || before.data().privacy === after.data().privacy) return witness(change);
    if (state?.captureWitness && !state.deferredWitness) {
      const capture = snapshot => ({
        createTime: snapshot.createTime, updateTime: snapshot.updateTime, fields: snapshot.data()
      });
      await controls.update({ deferredWitness: { before: capture(before), after: capture(after) } });
      return;
    }
    if (!state?.holdWitness) return witness(change);
    await controls.update({
      before: stamp(before.updateTime), after: stamp(after.updateTime),
      eventBytes: Buffer.byteLength(JSON.stringify([before.data(), after.data()]))
    });
    if (!await waitForRelease(controls, 'release')) throw new Error('Synthetic witness gate expired');
    await witness(change);
    await controls.update({ witnessDone: true });
  });
