import * as firebase from '@legacy/firebase.js';
import { assertPacketSession, capturePacketSession, firebaseAuth } from '../authService';
import { openLegacyLivePlays } from './legacyLivePlays';

export function openStandardLivePlays(options: Omit<Parameters<typeof openLegacyLivePlays>[0],
  'getBindings' | 'capturePacketSession' | 'assertPacketSession'>) {
  return openLegacyLivePlays({
    ...options, capturePacketSession, assertPacketSession,
    getBindings: () => ({
      db: firebase.db, auth: firebase.auth, firebaseAuth,
      firebaseReadTransport: firebase.firebaseReadTransport,
      doc: firebase.doc, onSnapshot: firebase.onSnapshot, onAuthStateChanged: firebase.onAuthStateChanged
    })
  });
}
