// Keep only the component code. Each mount receives fresh team data and state.
let loadedRosterTab: typeof import('./RosterTab').RosterTab | undefined;

export function getLoadedRosterTab() {
  return loadedRosterTab;
}

export async function loadRosterTab() {
  const { RosterTab } = await import('./RosterTab');
  loadedRosterTab = RosterTab;
  return { default: RosterTab };
}
