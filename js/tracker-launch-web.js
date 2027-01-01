import { auth, db } from './firebase.js?v=4433200';
import { getDelegatedTeamContext } from './db.js?v=4433250';
import * as firestore from './vendor/firebase-firestore.js';
import { createTrackerLaunchVerifier } from './tracker-launch.js';

export function createWebTrackerLaunchVerifier(getGeneration) {
    return createTrackerLaunchVerifier({
        ...firestore,
        db,
        currentUid: () => auth.currentUser?.uid,
        getContext: (teamId, gameId) => getDelegatedTeamContext(teamId, gameId, { includeInactive: true })
    }, getGeneration);
}
