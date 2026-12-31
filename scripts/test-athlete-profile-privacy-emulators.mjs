import { copyFileSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { expectedCases, baselineCases, verifiedOutput } from '../functions/test/athlete-profile-privacy-reporter.mjs';

const root = resolve(import.meta.dirname, '..');
const require = createRequire(import.meta.url);
const { projectId, host, ports } = require('../functions/test/athlete-profile-privacy-local.cjs');
if (process.versions.node.split('.')[0] !== '22') throw new Error('Node 22 required for the isolated privacy suite');
const at = port => ({ host, port });
const dir = mkdtempSync(join(tmpdir(), 'allplays-privacy-emulators-'));
try {
  const report = join(dir, 'privacy-result.txt');
  symlinkSync(join(root, 'functions/node_modules'), join(dir, 'node_modules'));
  for (const name of ['firestore.rules', 'storage.rules']) copyFileSync(join(root, name), join(dir, name));
  writeFileSync(join(dir, 'package.json'), JSON.stringify({
    main: 'index.cjs', engines: { node: '22' },
    dependencies: { 'firebase-admin': '12.7.0', 'firebase-functions': '5.1.1' }
  }));
  writeFileSync(join(dir, 'index.cjs'),
    `module.exports = require(${JSON.stringify(join(root, 'functions/test/athlete-profile-privacy-worker.cjs'))});\n`);
  writeFileSync(join(dir, 'firebase.json'), JSON.stringify({
    functions: { source: '.', ignore: ['node_modules', 'firebase.json'] },
    firestore: { rules: 'firestore.rules' }, storage: { rules: 'storage.rules' },
    emulators: {
      auth: at(ports.auth), firestore: { ...at(ports.firestore), websocketPort: 9550 },
      functions: at(ports.functions), storage: at(ports.storage), eventarc: at(9399),
      hub: at(4502), logging: at(4602), ui: { enabled: false }, singleProjectMode: true
    }
  }));
  const baseline = process.argv[2] === '--baseline' && process.argv.length === 3;
  if (process.argv.length !== 2 && !baseline) throw new Error('Invalid privacy test mode');
  const expected = baseline ? baselineCases : expectedCases;
  const env = {
    PATH: process.env.PATH, HOME: process.env.HOME, JAVA_HOME: process.env.JAVA_HOME,
    CI: 'true', GCLOUD_PROJECT: projectId, FIREBASE_CLI_DISABLE_TELEMETRY: '1',
    ...(baseline && { ATHLETE_PRIVACY_CASES: 'baseline' })
  };
  const variants = baseline ? ['raw'] : ['raw', 'staged-compatibility'];
  for (const variant of variants) {
    if (variant === 'staged-compatibility') {
      const compat = join(dir, 'compat-source.rules');
      for (const [script, input, output] of [
        ['build-certificate-defaults-compat-rules.mjs', join(root, 'firestore.rules'), compat],
        ['compact-firestore-rules.mjs', compat, join(dir, 'firestore.rules')]
      ]) {
        const build = spawnSync(process.execPath, [join(root, 'scripts', script), input, output], { cwd: root, env });
        if (build.status !== 0 || build.error) throw new Error('Compatibility rules build failed');
      }
    }
    const digest = createHash('sha256').update(readFileSync(join(dir, 'firestore.rules'))).digest('hex');
    rmSync(report, { force: true });
    const result = spawnSync(join(root, 'node_modules/.bin/firebase'), [
      'emulators:exec', '--config', join(dir, 'firebase.json'), '--project', projectId,
      '--only', 'auth,firestore,functions,storage',
      'node --test ' + [
        ...(baseline ? ['--test-name-pattern', '^Public season baseline '] : []),
        '--test-reporter', join(root, 'functions/test/athlete-profile-privacy-reporter.mjs'),
        '--test-reporter-destination', report, join(root, 'functions/test/athlete-profile-privacy.emulator.cjs')
      ].map(arg => JSON.stringify(arg)).join(' ')
    ], { cwd: dir, env, stdio: 'ignore' });
    const output = readFileSync(report, 'utf8');
    if (!verifiedOutput(result, output, expected)) {
      for (const line of output.split('\n')) if (line.startsWith('FAILED ')) console.error(`${line} (${variant})`);
      console.error(`${variant}: exit ${result.status ?? result.signal ?? result.error?.code}, ${output === expected.join('\n') + '\n' ? 'every case passed' : 'not every case passed'}`);
      throw new Error();
    }
    console.log(`${variant} Firestore rules SHA-256: ${digest}`);
    for (const name of expected) console.log('PASS ' + name);
    console.log(`Athlete privacy emulator tests: ${expected.length} passed, 0 failed, 0 skipped, 0 cancelled (${variant})`);
  }
} catch {
  console.error('Athlete privacy emulator suite did not complete with all required cases passing.');
  process.exitCode = 1;
} finally {
  rmSync(dir, { recursive: true, force: true });
}
