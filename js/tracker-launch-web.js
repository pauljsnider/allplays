import { auth, db } from './firebase.js?v=4433200';
import { getDelegatedTeamContext } from './db.js?v=4433259';
import * as firestore from './vendor/firebase-firestore.js';
import { createTrackerLaunchVerifier } from './tracker-launch.js?v=19';

export function createWebTrackerLaunchVerifier(getGeneration, { arrival = false } = {}) {
    const inputs = new WeakMap();
    const verify = createTrackerLaunchVerifier({
        ...firestore,
        db,
        currentUid: () => auth.currentUser?.uid,
        getContext: (teamId, gameId) => getDelegatedTeamContext(teamId, gameId, { includeInactive: true })
    }, getGeneration, arrival ? (result, data, guard) => inputs.set(result, { data, guard }) : undefined);
    if (!arrival) return verify;
    return { verify, takeInputs(result) {
        const entry = inputs.get(result);
        inputs.delete(result);
        if (!entry) return null;
        const { guard, data } = entry;
        return guard.generation === getGeneration() && guard.uid === auth.currentUser?.uid
            && Date.now() < guard.deadline && guard.attempt === guard.currentAttempt() ? data : null;
    } };
}
