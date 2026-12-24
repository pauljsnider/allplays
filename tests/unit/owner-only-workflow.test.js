import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const workflow = readFileSync(new URL('../../.github/workflows/owner-only.yml', import.meta.url), 'utf8');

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
        expect(workflow).toContain('"$head_repo" == "$REPO"');
        expect(workflow).toContain('context=owner-only');
    });

    it('keeps event text out of the shell script', () => {
        const script = workflow.slice(workflow.indexOf('run: |'));
        expect(script).not.toContain('${{');
    });
});
