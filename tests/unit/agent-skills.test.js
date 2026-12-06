import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, readdirSync, readlinkSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';

const repoRoot = path.resolve(new URL('../..', import.meta.url).pathname);
const agentsSkillsDir = path.join(repoRoot, '.agents', 'skills');
const claudeSkillsDir = path.join(repoRoot, '.claude', 'skills');
const agentsRulesDir = path.join(repoRoot, '.agents', 'rules');

const VALID_SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const RESERVED_OR_COLLIDING_NAMES = new Set([
    'synced',
    'ship',
    'ship-local',
    'steward',
    'verify',
    'plan',
    'debug',
    'review',
    'doctor',
    'simplify'
]);

const NESTED_INSTRUCTION_DIRS = [
    'apps/app',
    'functions',
    'services/chatgpt-mcp'
];

function parseFrontmatter(content, fileLabel) {
    const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
    expect(match, `${fileLabel} must begin with YAML frontmatter`).not.toBeNull();
    return {
        frontmatter: parseYaml(match[1]) || {},
        body: match[2]
    };
}

function listSkillNames(dir) {
    if (!existsSync(dir)) return [];
    return readdirSync(dir)
        .filter((entry) => !entry.startsWith('.'))
        .sort();
}

function extractRelativeMarkdownLinks(markdown) {
    const stripped = markdown.replace(/```[\s\S]*?```/g, '');
    const links = [];
    const pattern = /\[[^\]]+\]\(([^)]+)\)/g;
    let match;
    while ((match = pattern.exec(stripped)) !== null) {
        const rawTarget = match[1].trim().split(/\s+/)[0];
        if (
            !rawTarget
            || rawTarget.startsWith('#')
            || /^[a-z]+:/i.test(rawTarget)
        ) {
            continue;
        }
        links.push(rawTarget.split('#')[0]);
    }
    return links;
}

describe('cross-agent instructions and skills architecture', () => {
    it('documents the end-to-end architecture and pairs every nested AGENTS.md with a CLAUDE.md shim', () => {
        const archDocPath = path.join(repoRoot, 'docs', 'agent-skills-architecture.md');
        expect(existsSync(archDocPath)).toBe(true);
        const archDoc = readFileSync(archDocPath, 'utf8');
        expect(archDoc).toContain('OpenAI Codex');
        expect(archDoc).toContain('Claude Code');
        expect(archDoc).toContain('Meta Muse Code');
        expect(archDoc).toContain('Google Antigravity');
        expect(archDoc).toContain('.agents/skills/');
        expect(archDoc).toContain('.claude/skills/');

        const rootAgentsBytes = Buffer.byteLength(readFileSync(path.join(repoRoot, 'AGENTS.md'), 'utf8'));

        for (const dir of NESTED_INSTRUCTION_DIRS) {
            const nestedAgentsPath = path.join(repoRoot, dir, 'AGENTS.md');
            const nestedClaudePath = path.join(repoRoot, dir, 'CLAUDE.md');

            expect(existsSync(nestedAgentsPath), `${dir}/AGENTS.md must exist`).toBe(true);
            expect(existsSync(nestedClaudePath), `${dir}/CLAUDE.md must exist`).toBe(true);
            expect(readFileSync(nestedClaudePath, 'utf8')).toMatch(/^@AGENTS\.md/m);

            const nestedBytes = Buffer.byteLength(readFileSync(nestedAgentsPath, 'utf8'));
            expect(
                rootAgentsBytes + nestedBytes,
                `Root AGENTS.md + ${dir}/AGENTS.md must stay under 20 KiB (Codex hard cap is 32 KiB)`
            ).toBeLessThan(20 * 1024);
        }
    });

    it('provides valid Antigravity glob-triggered rules for subdirectory AGENTS.md files', () => {
        expect(existsSync(agentsRulesDir)).toBe(true);
        const ruleFiles = readdirSync(agentsRulesDir)
            .filter((file) => file.endsWith('.md'))
            .sort();

        expect(ruleFiles.length).toBeGreaterThanOrEqual(NESTED_INSTRUCTION_DIRS.length);

        const referencedNestedDirs = new Set();
        for (const file of ruleFiles) {
            const fullPath = path.join(agentsRulesDir, file);
            const { frontmatter, body } = parseFrontmatter(readFileSync(fullPath, 'utf8'), `.agents/rules/${file}`);
            expect(frontmatter.trigger).toBe('glob');
            expect(Array.isArray(frontmatter.globs) && frontmatter.globs.length > 0).toBe(true);
            for (const dir of NESTED_INSTRUCTION_DIRS) {
                if (body.includes(`${dir}/AGENTS.md`)) {
                    referencedNestedDirs.add(dir);
                }
            }
        }

        for (const dir of NESTED_INSTRUCTION_DIRS) {
            expect(referencedNestedDirs.has(dir), `.agents/rules/ must reference ${dir}/AGENTS.md`).toBe(true);
        }
    });

    it('validates every canonical skill under .agents/skills/ and its .claude/skills/ relative symlink', () => {
        const canonicalSkills = listSkillNames(agentsSkillsDir);
        const claudeSkills = listSkillNames(claudeSkillsDir);

        expect(claudeSkills).toEqual(canonicalSkills);

        const archDoc = readFileSync(path.join(repoRoot, 'docs', 'agent-skills-architecture.md'), 'utf8');
        const rootAgents = readFileSync(path.join(repoRoot, 'AGENTS.md'), 'utf8');

        let totalCatalogChars = 0;

        for (const skillName of canonicalSkills) {
            const canonicalDir = path.join(agentsSkillsDir, skillName);
            const canonicalStat = lstatSync(canonicalDir);
            expect(
                canonicalStat.isDirectory() && !canonicalStat.isSymbolicLink(),
                `.agents/skills/${skillName} must be a real directory (Antigravity compatibility)`
            ).toBe(true);

            const skillFile = path.join(canonicalDir, 'SKILL.md');
            expect(existsSync(skillFile), `.agents/skills/${skillName}/SKILL.md must exist`).toBe(true);

            const content = readFileSync(skillFile, 'utf8');
            const { frontmatter, body } = parseFrontmatter(content, `.agents/skills/${skillName}/SKILL.md`);

            expect(frontmatter.name).toBe(skillName);
            expect(skillName.length).toBeLessThanOrEqual(64);
            expect(VALID_SKILL_NAME.test(skillName)).toBe(true);
            expect(RESERVED_OR_COLLIDING_NAMES.has(skillName)).toBe(false);
            expect(skillName).not.toMatch(/claude|anthropic/i);

            expect(typeof frontmatter.description).toBe('string');
            expect(frontmatter.description.trim().length).toBeGreaterThanOrEqual(20);
            expect(frontmatter.description.length).toBeLessThanOrEqual(1024);

            // Avoid Claude-only dynamic shell injection in cross-agent skills.
            expect(body).not.toMatch(/!`[^`]+`/);

            const lineCount = content.split(/\r?\n/).length;
            expect(lineCount, `${skillName}/SKILL.md should stay under 500 lines`).toBeLessThanOrEqual(500);

            totalCatalogChars += skillName.length + frontmatter.description.length;

            // Relative symlink bridge for Claude Code.
            const claudeLinkPath = path.join(claudeSkillsDir, skillName);
            const claudeLinkStat = lstatSync(claudeLinkPath);
            expect(
                claudeLinkStat.isSymbolicLink(),
                `.claude/skills/${skillName} must be a symlink to ../../.agents/skills/${skillName}`
            ).toBe(true);
            expect(readlinkSync(claudeLinkPath)).toBe(`../../.agents/skills/${skillName}`);
            expect(existsSync(path.join(claudeLinkPath, 'SKILL.md'))).toBe(true);

            // Every relative Markdown link in SKILL.md must resolve to an existing file.
            for (const linkTarget of extractRelativeMarkdownLinks(body)) {
                const resolved = path.resolve(canonicalDir, linkTarget);
                expect(
                    existsSync(resolved),
                    `Broken relative link '${linkTarget}' in .agents/skills/${skillName}/SKILL.md`
                ).toBe(true);
            }

            // Every skill on disk must be registered in both the architecture doc and root AGENTS.md.
            expect(archDoc, `${skillName} must be documented in docs/agent-skills-architecture.md`).toContain(`\`${skillName}\``);
            expect(rootAgents, `${skillName} must be indexed in AGENTS.md`).toContain(`\`${skillName}\``);
        }

        // Every skill documented in the architecture catalog table must exist on disk.
        const documentedCatalogSkills = [...archDoc.matchAll(/^\|\s*`(allplays-[a-z0-9-]+)`\s*\|/gm)]
            .map((match) => match[1])
            .sort();
        expect(documentedCatalogSkills.length).toBeGreaterThanOrEqual(12);
        expect(canonicalSkills).toEqual(documentedCatalogSkills);

        expect(totalCatalogChars, 'Combined skill metadata should stay under 5,000 chars').toBeLessThan(5000);
    });

    it('keeps .claude/skills symlinks and .agents/skills trackable in git while ignoring local .claude state', () => {
        const isIgnored = (repoPath) => {
            try {
                execFileSync('git', ['check-ignore', '-q', repoPath], { cwd: repoRoot });
                return true;
            } catch (error) {
                if (error && error.status === 1) return false;
                throw error;
            }
        };

        expect(isIgnored('.agents/skills/allplays-rules-rollout/SKILL.md')).toBe(false);
        expect(isIgnored('.claude/skills/allplays-rules-rollout')).toBe(false);
        expect(isIgnored('.claude/settings.local.json')).toBe(true);
    });
});
