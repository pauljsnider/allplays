import { loadManagedTeamsFromNativeCallable, loadProfileDocument } from './profileService';

export function loadNativeHomeProfile(userId: string) {
  return loadProfileDocument(userId, { verifyParentAccess: true });
}

export function loadNativeHomeManagedTeams() {
  return loadManagedTeamsFromNativeCallable({
    includeChatMetadata: true,
    timeoutMs: 15000
  });
}

// Chat metadata also includes teams joined solely as a parent.
export function loadNativeHomeStaffTeams() {
  return loadManagedTeamsFromNativeCallable({ timeoutMs: 15000 });
}
