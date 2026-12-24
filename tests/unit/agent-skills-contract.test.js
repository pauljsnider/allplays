import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';

const root = path.resolve(import.meta.dirname, '../..');
const skills = path.join(root, '.agents/skills');
const portableKeys = new Set(['name', 'description', 'license', 'compatibility', 'metadata', 'allowed-tools']);
const checklists = {
    'allplays-rules-rollout': ['rollout-checklist', 'security-anti-patterns'],
    'allplays-image-uploads': ['upload-invariants', 'tombstone-retirement'],
    'allplays-provider-mutations': ['checkout-idempotency-checklist'],
    'allplays-sensitive-state-migration': ['backfill-and-scrub-checklist']
};

describe('shared skill portability', () => {
    // The architecture suite checks catalog parity, names, directory types and symlinks.
    it.each(readdirSync(skills).filter((name) => !name.startsWith('.')))('keeps %s portable', (name) => {
        const raw = readFileSync(path.join(skills, name, 'SKILL.md'), 'utf8');
        const [, yaml, body] = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
        const metadata = parseYaml(yaml);

        expect(Object.keys(metadata).filter((key) => !portableKeys.has(key))).toEqual([]);
        expect(metadata.description).toMatch(/^[^\r\n]{20,160}$/);
        if (metadata.compatibility !== undefined) {
            expect(typeof metadata.compatibility).toBe('string');
            expect(metadata.compatibility.length).toBeLessThanOrEqual(500);
        }
        expect(body).not.toContain('{baseDir}');
    });

    it('keeps operator instructions and host-specific access outside public guidance', () => {
        const files = ['AGENTS.md', 'CLAUDE.md', 'docs/agent-skills-architecture.md',
            ...readdirSync('.agents', { recursive: true }).filter(file => file.endsWith('.md')).map(file => path.join('.agents', file))];
        for (const file of files) {
            expect(readFileSync(file, 'utf8'), file).not.toMatch(/paulbot|openclaw|\/Users\/|~\/\.ssh|BEGIN .*PRIVATE KEY/i);
        }
    });

    it('preserves access and identity checks when personal workflows are unavailable', () => {
        const read = slug => readFileSync(path.join(skills, 'allplays-' + slug, 'SKILL.md'), 'utf8');
        expect(read('mcp-tools')).toMatch(/first-name ambiguity[\s\S]*absenceConfirmed/);
        expect(read('functions-backend')).toMatch(/ownerId takes precedence[\s\S]*reciprocal grants/);
        expect(read('cross-surface-change')).toContain('Never cache partial nonempty data as complete');
        expect(read('code-review')).toContain('Review does not authorize');
    });

    it.each(Object.entries(checklists))('links the %s checklists from their canonical skill', (name, files) => {
        const skill = readFileSync(path.join(skills, name, 'SKILL.md'), 'utf8');
        for (const file of files) {
            const reference = `references/${file}.md`;
            expect(skill).toContain(`](${reference})`);
            expect(readFileSync(path.join(skills, name, reference), 'utf8')).toMatch(/^# /);
        }
    });

    it('avoids competing catalogs and ignores local agent memory', () => {
        for (const alternate of ['skills', '.codex/skills']) {
            expect(existsSync(path.join(root, alternate))).toBe(false);
        }
        execFileSync('git', ['check-ignore', '-q', '.agents/memory/local.md'], { cwd: root });
    });
});
