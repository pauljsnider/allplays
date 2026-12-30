import { auth, db } from '@legacy/firebase.js';
import { createTrackerLaunchVerifier } from '@legacy/tracker-launch.js';
import * as firestore from '@legacy/vendor/firebase-firestore.js';
import { getSafeAuthNextRoute } from '../authNextRoute';
import { getDelegatedTeamContext } from './legacyScheduleDb';

export type TrackerDocumentMode = 'basketball' | 'sideline' | 'simple' | 'full';

type VerifiedTrackerChoice = Readonly<{
  status: 'verified';
  teamId: string;
  gameId: string;
  recommended: TrackerDocumentMode | 'standard';
  modes: readonly TrackerDocumentMode[];
  destination?: string;
}>;

export type TrackerLaunchResult =
  | VerifiedTrackerChoice
  | { status: 'refused'; reason: 'denied' | 'ineligible' | 'missing-setup' | 'changed' | 'unverifiable' | 'obsolete' };

type TrackerLaunchInput = {
  teamId: string;
  gameId: string;
  mode?: TrackerDocumentMode;
  previous?: VerifiedTrackerChoice;
};

export function createAppTrackerLaunchVerifier(getGeneration: () => number): (input: TrackerLaunchInput) => Promise<TrackerLaunchResult> {
  return createTrackerLaunchVerifier(
    {
      ...firestore,
      db,
      currentUid: () => auth.currentUser?.uid,
      getContext: getDelegatedTeamContext,
      safeNext: getSafeAuthNextRoute
    },
    getGeneration
  );
}
