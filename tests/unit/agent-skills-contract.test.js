import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';

const repoRoot = path.resolve(import.meta.dirname, '../..');
const agentsSkillsDir = path.join(repoRoot, '.agents', 'skills');
const claudeSkillsDir = path.join(repoRoot, '.claude', 'skills');

const ALLOWED_FRONTMATTER_KEYS = new Set([
    'name',
    'description',
    'license',
    'compatibility',
    'metadata',
    'allowed-tools'
]);

const FORBIDDEN_AGENT_SPECIFIC_KEYS = new Set([
    'context',
    'paths',
    'hooks',
    'disable-model-invocation',
    'user-invocable',
    'command-dispatch',
    'command-tool',
    'command-arg-mode'
]);

function extractFrontmatter(content, filePath) {
    const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
    expect(match, `${filePath} must begin with YAML frontmatter`).not.toBeNull();
    return {
        frontmatter: parseYaml(match[1]),
        body: match[2]
    };
}

describe('cross-agent skills contract', () => {
    const skillDirs = readdirSync(agentsSkillsDir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort();

    it('keeps canonical skills in .agents/skills with zero duplicate root or .codex copies', () => {
        expect(skillDirs.length).toBeGreaterThan(0);
        expect(existsSync(path.join(repoRoot, '.codex', 'skills'))).toBe(false);
        expect(existsSync(path.join(repoRoot, 'skills'))).toBe(false);
    });

    it('validates every skill against the portable 5-agent (agentskills.io + OpenClaw) schema', () => {
        const rootAgents = readFileSync(path.join(repoRoot, 'AGENTS.md'), 'utf8');

        for (const skillName of skillDirs) {
            const skillDir = path.join(agentsSkillsDir, skillName);
            const skillMdPath = path.join(skillDir, 'SKILL.md');
            expect(existsSync(skillMdPath), `Missing ${skillMdPath}`).toBe(true);

            const raw = readFileSync(skillMdPath, 'utf8');
            const lines = raw.split(/\r?\n/);
            expect(lines.length, `${skillName}/SKILL.md exceeds 500 lines`).toBeLessThanOrEqual(500);

            const { frontmatter, body } = extractFrontmatter(raw, skillMdPath);
            expect(frontmatter.name).toBe(skillName);
            expect(skillName).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
            expect(skillName.length).toBeLessThanOrEqual(64);

            // OpenClaw slash-command discovery guidance: single-line description <= 160 chars
            expect(typeof frontmatter.description).toBe('string');
            expect(frontmatter.description.trim().length).toBeGreaterThan(0);
            expect(frontmatter.description).not.toContain('\n');
            expect(frontmatter.description.length).toBeLessThanOrEqual(160);

            if (frontmatter.compatibility !== undefined) {
                expect(typeof frontmatter.compatibility).toBe('string');
                expect(frontmatter.compatibility.length).toBeLessThanOrEqual(500);
            }

            for (const key of Object.keys(frontmatter)) {
                expect(
                    FORBIDDEN_AGENT_SPECIFIC_KEYS.has(key),
                    `${skillName}/SKILL.md uses non-portable frontmatter key "${key}"`
                ).toBe(false);
                expect(
                    ALLOWED_FRONTMATTER_KEYS.has(key),
                    `${skillName}/SKILL.md uses unrecognized frontmatter key "${key}"`
                ).toBe(true);
            }

            // Reject Claude-only inline shell preprocessing and OpenClaw-only {baseDir}
            expect(body).not.toMatch(/!`[^`]+`/);
            expect(body).not.toContain('{baseDir}');

            // Verify all relative markdown links to references/, scripts/, or assets/ exist
            const linkMatches = body.matchAll(/\]\(((?:references|scripts|assets)\/[^)#\s]+)\)/g);
            for (const [, relTarget] of linkMatches) {
                const targetPath = path.join(skillDir, relTarget);
                expect(existsSync(targetPath), `Broken relative link "${relTarget}" in ${skillName}/SKILL.md`).toBe(true);
            }

            // Every canonical skill must be discoverable from root AGENTS.md routing table
            expect(rootAgents, `Root AGENTS.md must route to skill "${skillName}"`).toContain(`\`${skillName}\``);
        }
    });

    it('maintains exact 1:1 relative symlinks in .claude/skills for Claude Code compatibility', () => {
        expect(existsSync(claudeSkillsDir)).toBe(true);
        const claudeEntries = readdirSync(claudeSkillsDir).sort();
        expect(claudeEntries).toEqual(skillDirs);

        for (const skillName of skillDirs) {
            const linkPath = path.join(claudeSkillsDir, skillName);
            const stat = lstatSync(linkPath);
            expect(stat.isSymbolicLink(), `.claude/skills/${skillName} must be a symlink, not a copy`).toBe(true);
            expect(readlinkSync(linkPath)).toBe(`../../.agents/skills/${skillName}`);
            expect(existsSync(path.join(linkPath, 'SKILL.md'))).toBe(true);
        }
    });

    it('excludes .agents and .claude from staged public bundles and tracks .claude/skills in git', () => {
        const stagingScript = readFileSync(path.join(repoRoot, 'scripts', 'stage-pages-bundle.mjs'), 'utf8');
        expect(stagingScript).toContain("'.agents'");
        expect(stagingScript).toContain("'.claude'");
        expect(stagingScript).toContain("'.amazonq'");

        const gitignore = readFileSync(path.join(repoRoot, '.gitignore'), 'utf8');
        expect(gitignore).toContain('!.claude/skills/');
        expect(gitignore).toContain('.agents/memory/');
    });
});
