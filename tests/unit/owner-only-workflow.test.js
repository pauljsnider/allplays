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
const APP = 309595148;
const OUTSIDER = 1;
const REPO = 'pauljsnider/allplays';

// Runs the real script. `gh` is replaced by a stub that answers the query from `pages` and logs each status it is asked to post.
function postedStatuses(...pages) {
    const directory = mkdtempSync(join(tmpdir(), 'owner-only-'));
    try {
        const answers = pages.map((pulls) => JSON.stringify({ data: { repository: { pullRequests: { nodes: pulls.map((pull) => ({
            headRefOid: pull.sha,
            headRepository: pull.repo ? { nameWithOwner: pull.repo } : null,
            author: pull.author ? { databaseId: pull.author } : null,
            commits: { nodes: [{ commit: { status: pull.current ? { context: { state: pull.current } } : null } }] }
        })) } } } }));
        writeFileSync(join(directory, 'answer.json'), answers.join('\n'));
        writeFileSync(join(directory, 'posted.txt'), '');
        const stub = `gh() {
            if [[ "$2" == "graphql" ]]; then cat answer.json; else echo "$3 $5" >> posted.txt; fi
        }\n`;
        writeFileSync(join(directory, 'script.sh'), stub + script);
        const result = spawnSync('bash', ['script.sh'], {
            cwd: directory,
            encoding: 'utf8',
            env: { ...process.env, REPO, ALLOWED_AUTHOR_IDS: '211066188 309595148' }
        });
        expect(result.stderr).toBe('');
        expect(result.status).toBe(0);
        return readFileSync(join(directory, 'posted.txt'), 'utf8').split('\n').filter(Boolean)
            .map((line) => line.replace(`repos/${REPO}/statuses/`, ''));
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
}

describe('owner-only workflow', () => {
    it('starts from an event that uses the master version and that GitHub allows', () => {
        expect(workflow).toMatch(/^  workflow_run:\n    workflows:\n      - pr-fast\n    types:\n      - requested\n      - completed$/m);
        expect(workflow).not.toMatch(/^\s+pull_request(_target)?:/m);
        const prFast = readFileSync(new URL('../../.github/workflows/pr-fast.yml', import.meta.url), 'utf8');
        expect(prFast).toMatch(/^name: pr-fast$/m);
        expect(prFast).toMatch(/^  pull_request:\n    types:\n      - opened\n      - synchronize\n      - reopened\n/m);
    });

    it('never touches pull request code', () => {
        expect(workflow).not.toContain('actions/checkout');
        expect(workflow).not.toMatch(/\buses:/);
        expect(script).not.toContain('${{');
    });

    it('can only read the repository and write statuses', () => {
        expect(workflow).toContain('permissions: {}');
        const granted = [...workflow.matchAll(/^\s+([a-z-]+): (read|write)$/gm)].map((match) => `${match[1]}:${match[2]}`);
        expect(granted).toEqual(['contents:read', 'pull-requests:read', 'statuses:write']);
    });

    it('passes the owner and the App, and fails everyone else', () => {
        expect(workflow).toContain(`ALLOWED_AUTHOR_IDS: "${OWNER} ${APP}"`);
        expect(workflow).toContain('context=owner-only');
        expect(postedStatuses([
            { sha: 'a1', author: OWNER, repo: REPO },
            { sha: 'a2', author: APP, repo: REPO },
            { sha: 'b1', author: OUTSIDER, repo: 'outsider/allplays' },
            { sha: 'b2', author: OUTSIDER, repo: REPO },
            { sha: 'b3', author: OWNER, repo: 'pauljsnider/another-repo' },
            { sha: 'b4', author: null, repo: REPO },
            { sha: 'b5', author: OWNER, repo: null }
        ])).toEqual(['a1 state=success', 'a2 state=success', ...['b1', 'b2', 'b3', 'b4', 'b5'].map((sha) => `${sha} state=failure`)]);
    });

    it('gives one answer when an outsider copies the head commit of an owner pull request', () => {
        const mine = { sha: 'aaa', author: OWNER, repo: REPO };
        const copy = { sha: 'aaa', author: OUTSIDER, repo: 'outsider/allplays' };
        expect(postedStatuses([mine, copy])).toEqual(['aaa state=success']);
        expect(postedStatuses([copy], [mine])).toEqual(['aaa state=success']);
    });

    it('posts only what is missing or wrong, on every page', () => {
        expect(postedStatuses(
            [{ sha: 'a1', author: OWNER, repo: REPO, current: 'SUCCESS' }, { sha: 'b1', author: OUTSIDER, repo: REPO, current: 'FAILURE' }],
            [{ sha: 'a2', author: OWNER, repo: REPO, current: 'FAILURE' }, { sha: 'b2', author: OUTSIDER, repo: REPO, current: 'SUCCESS' }]
        )).toEqual(['a2 state=success', 'b2 state=failure']);
        expect(postedStatuses([])).toEqual([]);
    });
});
