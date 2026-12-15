// Parent links are authorization evidence. Ordinary display helpers discard
// Firestore metadata, so inspect it before converting a snapshot to data.
type Snapshot = {
  id?: string;
  metadata?: { fromCache?: boolean; hasPendingWrites?: boolean };
  data: () => unknown;
  exists?: () => boolean;
};

function requireCurrent(snapshot: Pick<Snapshot, 'metadata'>) {
  if (snapshot.metadata?.fromCache || snapshot.metadata?.hasPendingWrites) {
    throw new Error('Parent access verification unavailable.');
  }
}

export function verifiedParentDocument(snapshot: Snapshot, id: string) {
  requireCurrent(snapshot);
  if (snapshot.id && snapshot.id !== id) throw new Error('Unexpected parent access document.');
  if (snapshot.exists?.() === false) return null;
  const record = snapshot.data();
  if (!record || typeof record !== 'object' || Array.isArray(record)) throw new Error('Incomplete parent access record.');
  return record as Record<string, unknown>;
}

let firebaseModule: Promise<typeof import('@legacy/firebase.js')> | undefined;
function firebase() {
  return firebaseModule ??= import('@legacy/firebase.js').catch((error) => {
    firebaseModule = undefined;
    throw error;
  });
}

async function readDocument(...path: string[]) {
  if (path.some(part => !part || part.includes('/'))) throw new Error('Invalid parent access path.');
  const { db, doc, getDoc } = await firebase();
  return verifiedParentDocument(await getDoc(doc(db, path[0], ...path.slice(1))), path[path.length - 1]);
}

export function readParentProfile(uid: string) {
  return readDocument('users', uid);
}

export function readParentPlayer(teamId: string, playerId: string) {
  return readDocument('teams', teamId, 'players', playerId);
}

export async function readParentTeam(teamId: string) {
  try {
    const team = await readDocument('teams', teamId);
    return team && { ...team, id: teamId };
  } catch (error) {
    // Preserve getTeam's public projection for parents without a direct team read.
    const code = (error as { code?: string })?.code;
    if (code !== 'permission-denied' && code !== 'firestore/permission-denied') throw error;
    const { functions, httpsCallable } = await firebase();
    const result = await httpsCallable(functions, 'getPublicTeamProfile')({ teamId }).catch((cause: { code?: string }) => {
      if (cause?.code === 'functions/not-found' || cause?.code === 'not-found') return null;
      throw cause;
    });
    if (!result) return null;
    const team = result.data?.item;
    if (!team || team.id !== teamId) throw new Error('Unexpected public team.');
    return team;
  }
}

export async function readParentRoster(teamId: string) {
  if (!teamId || teamId.includes('/')) throw new Error('Invalid parent roster path.');
  const { db, collection, getDocs } = await firebase();
  const snapshot = await getDocs(collection(db, `teams/${teamId}/players`));
  requireCurrent(snapshot);
  return snapshot.docs.map((row: Snapshot) => {
    const player = verifiedParentDocument(row, row.id || '');
    if (!row.id || !player) throw new Error('Incomplete roster record.');
    return { ...player, id: row.id };
  });
}
