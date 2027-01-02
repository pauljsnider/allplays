export const expectedCases = Object.freeze([
  'T1–T2 real callable contract, privacy-safe failure envelopes and owner-only version',
  'T3–T4/T6 both buckets: fail-closed adapter, private recovery, version witness and real deletion',
  'T6 held deletion and same-ID recreation survive old event delivery',
  'T5 real final Commit loses acknowledgement in both directions; only the genuine current event confirms',
  'T7–T8 builder SDK editor create, interrupted rotation, fresh reopen and same-state edit',
  'T7–T8 builder delayed SDK read and save reject after account/profile switch',
  'T7–T8 app SDK editor create, interrupted rotation, fresh reopen and same-state edit',
  'T7–T8 app delayed SDK read and save reject after account/profile switch',
  'T7 real projection finalizes and edits an SDK reservation; hold and account deletion also refuse replay',
  'Season T1/T2 real callable options and saves match team and player SDK read grants',
  'Season T2/T4/T6 both SDK writers keep exact snapshots, clips and media across Off, edits and refusal',
  'Season T3/T4/T6 ordinary saves preserve opaque rows, edit a bound hold and reconcile an uncertain commit',
  'Season T5 both real Admin transactions retry fresh permission, source, version and verification reads',
  'Season T1/T5 management and other roles never substitute for a linked pair or profile ownership',
  'Season T8 fixture collisions and replacement versions are not owned cleanup targets',
  'Public season baseline Classic direct same-ID refresh',
  'Public season Classic legacy comparison — activation blocked',
  'Public season baseline app direct same-ID refresh',
  'Public season app legacy comparison — activation blocked',
  'Public season limited create, canonical sibling, Off refresh and removal',
  'Public season registered fresh game inventory and exact Classic stat dispatch',
  'Public season registered retries reclassify access and rebuild inventory before writes',
  'Reservation creation evidence binds shipped SDK recovery without replay',
  'Public season large mixed payload commits once; transport oversize writes nothing'
]);

export const baselineCases = Object.freeze(expectedCases.filter(name => name.startsWith('Public season baseline ')));
const caseList = () => process.env.ATHLETE_PRIVACY_CASES === 'baseline' ? baselineCases : expectedCases;

// Which known case failed and where, without its message: that can hold fixture data.
function failure(data, expected) {
  if (!expected.includes(data?.name)) return 'FAILED an unknown case';
  const { failureType, cause } = data.details?.error ?? {};
  const code = [failureType, cause?.code].filter(value => /^[\w/-]{1,60}$/.test(value ?? ''));
  const line = /athlete-profile-privacy\.emulator\.cjs:(\d+)/.exec(cause?.stack ?? '')?.[1];
  return `FAILED ${data.name} (${[...code, line && 'line ' + line, Math.round(data.details?.duration_ms ?? 0) + ' ms'].filter(Boolean).join(', ')})`;
}

// Accept only real test-runner events, never text from emulator logs or assertions.
export default async function* report(source) {
  const expected = caseList();
  const names = new Set();
  const failures = [];
  let invalid = false, complete = false;
  for await (const { type, data } of source) {
    if (type === 'test:fail') {
      invalid = true;
      if (!data?.nesting) failures.push(failure(data, expected));
    }
    if (type === 'test:pass') {
      if (data.nesting !== 0 || data.skip || data.todo ||
          !expected.includes(data.name) || names.has(data.name)) invalid = true;
      names.add(data.name);
    }
    if (type === 'test:summary' && !data.file) {
      const { tests, passed, failed, skipped, cancelled, todo } = data.counts;
      complete = !complete && data.success && tests === expected.length && passed === tests &&
        failed === 0 && skipped === 0 && cancelled === 0 && todo === 0;
    }
  }
  if (!invalid && complete && names.size === expected.length) {
    yield expected.join('\n') + '\n';
  } else if (failures.length) {
    yield failures.join('\n') + '\n';
  }
}

export function verifiedOutput(result, output, expected = expectedCases) {
  return result.status === 0 && !result.error && output === expected.join('\n') + '\n';
}
