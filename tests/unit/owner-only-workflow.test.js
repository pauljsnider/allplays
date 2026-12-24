import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const workflow = readFileSync(new URL('../../.github/workflows/owner-only.yml', import.meta.url), 'utf8');

const script = workflow
    .slice(workflow.indexOf('run: |') + 'run: |'.length)
    .replace(/^ {10}/gm, '');

const OWNER = 211066188;
const OUTSIDER = 1;
const REPO = 'pauljsnider/allplays';

// Runs the real script. `gh` is replaced by a stub that answers from `pulls` and logs each status it is asked to post.
function postedStatuses(pulls, number = '') {
    const directory = mkdtempSync(join(tmpdir(), 'owner-only-'));
    try {
        const stub = `gh() {
            if [[ "$2" == "--silent" ]]; then echo "$3 $5" >> posted.txt; return; fi
            node -e '
                const pulls = JSON.parse(process.env.PULLS);
                const path = process.argv.slice(1).find((value) => value.startsWith("repos/"));
                const commit = path.match(/commits\\/([^/]+)\\/pulls/);
                const single = path.match(/pulls\\/(\\d+)$/);
                const rows = commit
                    ? pulls.filter((pull) => pull.sha === commit[1]).map((pull) => [pull.author, pull.repo])
                    : pulls.filter((pull) => !single || String(pull.number) === single[1]).map((pull) => [pull.number, pull.sha, pull.author, pull.repo]);
                for (const row of rows) console.log(row.join("\\t"));
            ' "$@"
        }\n`;
        writeFileSync(join(directory, 'script.sh'), stub + script);
        writeFileSync(join(directory, 'posted.txt'), '');
        const result = spawnSync('bash', ['script.sh'], {
            cwd: directory,
            encoding: 'utf8',
            env: { ...process.env, REPO, PR_NUMBER: String(number), ALLOWED_AUTHOR_IDS: '211066188 309595148', PULLS: JSON.stringify(pulls) }
        });
        expect(result.stderr).toBe('');
        expect(result.status).toBe(0);
        return readFileSync(join(directory, 'posted.txt'), 'utf8').trim().split('\n');
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
}

describe('owner-only workflow', () => {
    it('runs the master version and never touches pull request code', () => {
        expect(workflow).toContain('pull_request_target:');
        expect(workflow).not.toMatch(/^\s+pull_request:/m);
        expect(workflow).not.toContain('actions/checkout');
        expect(workflow).not.toMatch(/\buses:/);
    });

    it('can only read pull requests and write statuses', () => {
        expect(workflow).toContain('permissions: {}');
        const granted = [...workflow.matchAll(/^\s+([a-z-]+): (read|write)$/gm)].map((match) => `${match[1]}:${match[2]}`);
        expect(granted).toEqual(['pull-requests:read', 'statuses:write']);
    });

    it('decides by account id and source repository', () => {
        expect(workflow).toContain('ALLOWED_AUTHOR_IDS: "211066188 309595148"');
        expect(workflow).toContain('.user.id');
        expect(workflow).toContain('"$2" == "$REPO"');
        expect(workflow).toContain('context=owner-only');
    });

    it('passes the owner and fails everyone else', () => {
        expect(postedStatuses([
            { number: 1, sha: 'aaa', author: OWNER, repo: REPO },
            { number: 2, sha: 'bbb', author: OUTSIDER, repo: 'outsider/allplays' },
            { number: 3, sha: 'ccc', author: OWNER, repo: 'pauljsnider/another-repo' }
        ])).toEqual([
            `repos/${REPO}/statuses/aaa state=success`,
            `repos/${REPO}/statuses/bbb state=failure`,
            `repos/${REPO}/statuses/ccc state=failure`
        ]);
    });

    it('gives one answer when an outsider copies the head commit of an owner pull request', () => {
        const pulls = [
            { number: 1, sha: 'aaa', author: OWNER, repo: REPO },
            { number: 2, sha: 'aaa', author: OUTSIDER, repo: 'outsider/allplays' }
        ];
        for (const number of [1, 2]) {
            expect(postedStatuses(pulls, number)).toEqual([`repos/${REPO}/statuses/aaa state=success`]);
        }
    });

    it('keeps event text out of the shell script', () => {
        expect(script).not.toContain('${{');
    });
});
