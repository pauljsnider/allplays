import { isDeepStrictEqual } from 'node:util';
import { vi } from 'vitest';
import * as apps from '@legacy/vendor/firebase-app.js';
import * as authSdk from '@legacy/vendor/firebase-auth.js';
import * as sdk from '@legacy/vendor/firebase-firestore.js';

export const readKey = Symbol.for('allplays.firebaseReadTransport.v1');
export const confirmed = () => new sdk.SnapshotMetadata(false, false);
export const testEmail = (local = 'Staff') => [local, 'example.test'].join('@');

export function bindOwner(db: any, auth: any) {
  const before = [readKey, '__allplaysFirebaseDb'].map(key => Object.getOwnPropertyDescriptor(globalThis, key));
  const owner = { db, auth, doc: sdk.doc, onSnapshot: sdk.onSnapshot, onAuthStateChanged: authSdk.onAuthStateChanged };
  const bindings = { ...owner, firebaseReadTransport: owner, firebaseAuth: auth };
  function install() {
    Object.defineProperty(globalThis, readKey, { configurable: true, value: owner });
    Object.defineProperty(globalThis, '__allplaysFirebaseDb', { configurable: true, value: db });
  }
  install();
  return {
    owner, bindings, install,
    restore() {
      for (const [i, key] of [readKey, '__allplaysFirebaseDb'].entries()) {
        const old = before[i];
        if (old) Object.defineProperty(globalThis, key, old);
        else Reflect.deleteProperty(globalThis, key);
      }
    }
  };
}

// SDK references, metadata and equality are real; these unit inputs replace
// only the remote document representation. The emulator tests use wire data.
export function document(ref: any, data: Record<string, unknown> | undefined) {
  const remote: { data: Record<string, unknown>; isEqual(other: { data: unknown } | null): boolean } | null = data === undefined ? null : {
    data, isEqual: (other) => !!other && isDeepStrictEqual(data, other.data)
  };
  const snapshot = new sdk.DocumentSnapshot(ref.firestore, null, ref._key, remote, confirmed(), ref.converter);
  snapshot.data = vi.fn(() => data && { ...data });
  return snapshot;
}

export function fixture() {
  const app = apps.initializeApp({ projectId: 'demo-live-plays-evaluator', apiKey: 'synthetic' });
  const auth = authSdk.initializeAuth(app, { persistence: authSdk.inMemoryPersistence });
  const db = sdk.initializeFirestore(app, {});
  const owner = bindOwner(db, auth);
  const scope = { uid: 'owner-1', teamId: 'team-1', gameId: 'game-1', configId: 'config-1' };
  const session = { uid: scope.uid, emailVerified: false, email: null as string | null };
  const now = Date.parse('2026-01-01T00:00:00Z');
  const teamPath = `teams/${scope.teamId}`, gamePath = `${teamPath}/games/${scope.gameId}`;
  const paths = { user: `users/${scope.uid}`, team: teamPath, game: gamePath,
    config: `${teamPath}/statTrackerConfigs/${scope.configId}` };
  const events = sdk.collection(db, gamePath, 'liveEvents');
  const ordered = sdk.query(events, sdk.orderBy('createdAt', 'desc'), sdk.orderBy(sdk.documentId(), 'desc'), sdk.limit(20));
  const membership = sdk.query(events, sdk.orderBy(sdk.documentId()), sdk.limit(20));
  const context = { scope, session, now, getBindings: () => owner.bindings };
  const data = {
    user: undefined as Record<string, unknown> | undefined,
    team: { ownerId: scope.uid } as Record<string, unknown>,
    game: { date: now, statTrackerConfigId: scope.configId, sport: 'volleyball' } as Record<string, unknown>,
    config: {} as Record<string, unknown>
  };
  const authorities = () => ({
    user: document(sdk.doc(db, 'users', scope.uid), data.user),
    team: document(sdk.doc(db, 'teams', scope.teamId), data.team),
    game: document(sdk.doc(db, 'teams', scope.teamId, 'games', scope.gameId), data.game),
    config: document(sdk.doc(db, 'teams', scope.teamId, 'statTrackerConfigs', scope.configId), data.config)
  });
  const row = (id: string, value: Record<string, unknown> = {}) => document(sdk.doc(events, id), {
    createdAt: new sdk.Timestamp(7, 1), type: 'volleyball', ...value
  });
  const snapshot = (query: any, docs: any[]) => Object.create(sdk.QuerySnapshot.prototype, {
    query: { value: query, writable: true }, docs: { value: docs, writable: true },
    size: { value: docs.length, writable: true }, metadata: { value: confirmed(), writable: true }
  });
  function feed(rows: any[] = [], members = [...rows].sort((a, b) => a.id < b.id ? -1 : 1)) {
    return { page: snapshot(ordered, rows), membership: snapshot(membership, members) };
  }
  return {
    app, db, auth, owner, paths, context, data, authorities, row, snapshot, feed,
    async dispose() {
      owner.restore();
      await sdk.terminate(db);
      await apps.deleteApp(app);
    }
  };
}
