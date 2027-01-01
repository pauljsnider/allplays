import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const packageJson = JSON.parse(readFileSync("package.json", "utf8"));

function loadWorkflow(path) {
  return {
    source: readFileSync(path, "utf8"),
    workflow: parse(readFileSync(path, "utf8")),
  };
}

function commandForStep(workflow, jobName, stepName) {
  return workflow.jobs[jobName].steps.find((step) => step.name === stepName)
    ?.run;
}

describe("Diamond scorebook CI contract", () => {
  it("exposes one local gate that checks generated drift and every focused layer", () => {
    expect(packageJson.scripts["test:diamond:ci"]).toBe(
      "npm run check:diamond-engine && npm run test:diamond:root && npm run test:diamond:functions && npm run test:diamond:app",
    );
    expect(packageJson.scripts["check:diamond-engine"]).toContain(
      "git diff --exit-code -- functions/diamond-engine",
    );
    expect(packageJson.scripts["check:diamond-engine"]).toContain(
      "git ls-files --others --exclude-standard -- functions/diamond-engine",
    );
    expect(packageJson.scripts["test:diamond:root"]).toContain(
      "tests/unit/diamond-*.test.js",
    );
    expect(packageJson.scripts["test:diamond:root"]).toContain(
      "tests/unit/live-scorekeeping-baseball.test.js",
    );
    expect(packageJson.scripts["test:diamond:functions"]).toContain(
      "functions/test/diamond-*.test.cjs",
    );
    expect(packageJson.scripts["test:diamond:app"]).toContain(
      "src/lib/diamondScorebook/diamondGoldenGames.test.ts",
    );
    expect(packageJson.scripts["test:diamond:app"]).toContain(
      "src/lib/diamondStatExport.test.ts",
    );
    expect(packageJson.scripts["test:diamond:app"]).toContain(
      "src/lib/teamCreationService.test.ts",
    );
    expect(packageJson.scripts["test:diamond:app"]).toContain(
      "src/pages/DiamondScorebook.test.tsx",
    );
  });

  it("requires the gate in PR validation without renaming stable contexts or triggers", () => {
    const { workflow } = loadWorkflow(".github/workflows/pr-fast.yml");
    expect(workflow.on.pull_request.types).toEqual([
      "opened",
      "synchronize",
      "reopened",
      "ready_for_review",
    ]);
    expect(Object.keys(workflow.jobs)).toEqual([
      "change-impact",
      "cache-bust-guard",
      "unit-suites",
      "unit-tests",
      "app-quality",
    ]);
    expect(
      commandForStep(
        workflow,
        "unit-suites",
        "Run Diamond scorebook acceptance gate",
      ),
    ).toBe("npm run test:diamond:pr");

    const integration = loadWorkflow(
      ".github/workflows/pr-integration.yml",
    ).workflow;
    expect(integration.on.pull_request.types).toEqual([
      "opened",
      "synchronize",
      "reopened",
      "ready_for_review",
    ]);
    expect(integration.jobs["mobile-build"].name).toBe("mobile-build");
    expect(integration.jobs["preview-smoke"].name).toBe("preview-smoke");
  });

  it("runs root assertions once in PRs while retaining every distinct Diamond layer", () => {
    expect(packageJson.scripts["test:diamond:pr"]).toBe(
      "npm run check:diamond-engine && npm run test:diamond:functions && npm run test:diamond:app",
    );
    expect(packageJson.scripts["test:unit:ci"]).toBe(
      "vitest run tests/unit --reporter=dot && npm run test:storage-rules:ci",
    );
    // The rules invocation is a distinct emulator-backed execution, including Diamond.
    expect(packageJson.scripts["test:storage-rules:ci"]).toContain(
      "tests/unit/diamond-scorebook-rules.test.js",
    );

    const { jobs } = loadWorkflow(".github/workflows/pr-fast.yml").workflow;
    const job = jobs["unit-suites"];
    expect(job.strategy).toEqual({
      "fail-fast": false,
      matrix: { suite: ["unit", "rules", "flows"] },
    });
    expect(job["continue-on-error"]).toBeUndefined();

    // Every command that the one job ran, each in exactly one suite. unit and rules together are test:unit:ci.
    const tests = job.steps.filter((step) => step.run?.startsWith("npm run "));
    expect(tests.map((step) => [step.if, step.run])).toEqual([
      ["matrix.suite == 'flows'", "npm run test:diamond:pr"],
      ["matrix.suite == 'unit'", "npm run test:unit -- --reporter=dot"],
      ["matrix.suite == 'rules'", "npm run test:storage-rules:ci"],
      ["matrix.suite == 'flows'", "npm run test:resource-packets:emulators"],
      ["matrix.suite == 'flows'", "npm run test:resource-packets:triggers"],
      ["matrix.suite == 'flows'", "npm run test:invitations:browser"],
      ["matrix.suite == 'flows'", "npm run test:resource-packets:browser"],
      ["matrix.suite == 'unit'", "npm run test:functions:notifications"],
      ["matrix.suite == 'unit'", "npm run test:functions:auth-email"],
      ["matrix.suite == 'unit'", "npm run test:functions:team-email"],
      ["matrix.suite == 'unit'", "npm run test:functions:security-boundaries"],
    ]);
    for (const step of job.steps) {
      expect(step["continue-on-error"]).toBeUndefined();
      expect(step["working-directory"]).toBeUndefined();
      if (step.if) expect(step.if).toMatch(/^matrix\.suite == '(unit|rules|flows)'$/);
    }
  });

  it("lets unit-tests pass only when every suite did, or a spec-only change skipped them", () => {
    const { jobs } = loadWorkflow(".github/workflows/pr-fast.yml").workflow;
    const gate = jobs["unit-tests"];
    expect(gate.needs).toEqual(["change-impact", "unit-suites"]);
    expect(gate.if).toBe("${{ always() && github.event.pull_request.draft == false }}");
    expect(gate["continue-on-error"]).toBeUndefined();
    const [step] = gate.steps;
    expect(step.if).toBeUndefined();
    expect(step["continue-on-error"]).toBeUndefined();
    expect(step.env).toEqual({
      IMPACT_RESULT: "${{ needs.change-impact.result }}",
      IMPACT_LANE: "${{ needs.change-impact.outputs.lane }}",
      SUITES_RESULT: "${{ needs.unit-suites.result }}",
    });

    const results = ["success", "failure", "cancelled", "skipped", ""];
    const passed = [];
    for (const IMPACT_RESULT of results) {
      for (const IMPACT_LANE of ["full", "spec-only", "other", ""]) {
        for (const SUITES_RESULT of results) {
          const { status } = spawnSync("bash", ["-c", step.run], {
            env: { PATH: process.env.PATH, IMPACT_RESULT, IMPACT_LANE, SUITES_RESULT },
          });
          if (status === 0) passed.push([IMPACT_RESULT, IMPACT_LANE, SUITES_RESULT]);
        }
      }
    }
    expect(passed).toEqual([
      ["success", "full", "success"],
      ["success", "spec-only", "skipped"],
    ]);
  });

  it("reruns the same gate when production cannot reuse exact-head PR evidence", () => {
    const manual = loadWorkflow(".github/workflows/ci.yml").workflow;
    expect(Object.keys(manual.on)).toEqual(["workflow_dispatch"]);
    expect(
      commandForStep(
        manual,
        "unit-tests",
        "Run Diamond scorebook acceptance gate",
      ),
    ).toBe("npm run test:diamond:ci");

    const production = loadWorkflow(
      ".github/workflows/deploy-prod.yml",
    ).workflow;
    expect(production.on.push.branches).toEqual(["master"]);
    expect(production.on).toHaveProperty("workflow_dispatch");
    expect(
      commandForStep(
        production,
        "unit-tests",
        "Run Diamond scorebook acceptance gate",
      ),
    ).toBe("npm run test:diamond:ci");
    expect(production.jobs["unit-tests"].if).toContain(
      "reuse_pr_validation != 'true'",
    );
  });

  it("splits the production unit job into suites without losing a test", () => {
    const { workflow } = loadWorkflow(".github/workflows/deploy-prod.yml");
    const { jobs } = workflow;
    const job = jobs["unit-tests"];
    expect(job.strategy).toEqual({
      "fail-fast": false,
      matrix: { suite: ["diamond", "unit", "rules-1", "rules-2", "rules-3"] },
    });
    expect(job["continue-on-error"]).toBeUndefined();

    const tests = job.steps.filter((step) => step.run?.startsWith("npm run "));
    expect(tests.map((step) => [step.if, step.run, step.env])).toEqual([
      ["matrix.suite == 'diamond'", "npm run test:diamond:ci", undefined],
      ["matrix.suite == 'unit'", "npm run test:unit -- --reporter=dot", undefined],
      ["matrix.suite == 'rules-1'", "npm run test:storage-rules:ci", { RULES_SHARD: "1/3" }],
      ["matrix.suite == 'rules-2'", "npm run test:storage-rules:ci", { RULES_SHARD: "2/3" }],
      ["matrix.suite == 'rules-3'", "npm run test:storage-rules:ci", { RULES_SHARD: "3/3" }],
      ["matrix.suite == 'unit'", "npm run test:functions:auth-email", undefined],
    ]);
    // Nothing else may set it: a part that nobody runs would be tests that nobody runs.
    expect(workflow.env?.RULES_SHARD).toBeUndefined();
    expect(job.env?.RULES_SHARD).toBeUndefined();
    for (const step of job.steps) {
      expect(step["continue-on-error"]).toBeUndefined();
      if (!tests.includes(step)) expect(step.if).toBeUndefined();
    }
    // The two suites together are exactly what pull requests run as test:unit:ci.
    expect(packageJson.scripts["test:unit:ci"]).toBe(
      `${packageJson.scripts["test:unit"]} --reporter=dot && npm run test:storage-rules:ci`,
    );

    const gate = jobs["production-validation-gate"];
    expect(gate.needs).toContain("unit-tests");
    expect(gate.steps[0].env.UNIT_TEST_RESULT).toBe(
      "${{ needs.unit-tests.result }}",
    );
    expect(gate.steps[0].run).toContain('"$UNIT_TEST_RESULT" != "success"');
  });

  it("runs all rules tests without RULES_SHARD, and one part of them with it", () => {
    const command = packageJson.scripts["test:storage-rules:ci"];
    const part = command.match(/--no-file-parallelism (.*?) && node --test/)[1];
    const expand = (env) =>
      spawnSync("sh", ["-c", `printf '%s' "${part}"`], {
        env: { PATH: process.env.PATH, ...env },
        encoding: "utf8",
      }).stdout;
    expect(expand({})).toBe("");
    expect(expand({ RULES_SHARD: "" })).toBe("");
    expect(expand({ RULES_SHARD: "2/3" })).toBe("--shard=2/3");
    // Pull requests and the manual check run them whole.
    for (const path of [".github/workflows/pr-fast.yml", ".github/workflows/ci.yml"]) {
      expect(loadWorkflow(path).source, path).not.toContain("RULES_SHARD");
    }
  });

  it("wires one default-dark Diamond UI variable through every web and Capacitor artifact", () => {
    const webWorkflowPaths = [
      ".github/workflows/deploy-prod.yml",
      ".github/workflows/app-github-pages.yml",
      ".github/workflows/deploy-candidate-host.yml",
      ".github/workflows/deploy-preview.yml",
      ".github/workflows/preview-smoke.yml",
      ".github/workflows/update-visual-baselines.yml",
    ];
    for (const path of webWorkflowPaths) {
      const { source } = loadWorkflow(path);
      expect(source, path).toContain(
        "VITE_DIAMOND_SCOREBOOK_UI_ENABLED: ${{ vars.DIAMOND_SCOREBOOK_UI_ENABLED }}",
      );
      expect(source, path).toContain(
        "ALLPLAYS_DIAMOND_SCOREBOOK_UI_ENABLED: ${{ vars.DIAMOND_SCOREBOOK_UI_ENABLED }}",
      );
    }

    const production = loadWorkflow(".github/workflows/deploy-prod.yml").source;
    expect(production).toContain(
      "EXPECTED_DIAMOND_SCOREBOOK_UI_ENABLED: ${{ vars.DIAMOND_SCOREBOOK_UI_ENABLED }}",
    );
    expect(production).toContain(
      'if [ "$EXPECTED_DIAMOND_SCOREBOOK_UI_ENABLED" = "true" ]; then',
    );
    expect(production).toContain(".diamondScorebookUiEnabled == $expected");

    const previewSmoke = loadWorkflow(
      ".github/workflows/preview-smoke.yml",
    ).workflow;
    expect(
      previewSmoke.jobs["preview-smoke-run"].steps.find(
        (step) => step.name === "Start React app dev server",
      ).env.VITE_DIAMOND_SCOREBOOK_UI_ENABLED,
    ).toBe("${{ vars.DIAMOND_SCOREBOOK_UI_ENABLED }}");

    const visualBaselines = loadWorkflow(
      ".github/workflows/update-visual-baselines.yml",
    ).workflow;
    expect(
      visualBaselines.jobs.generate.steps.find(
        (step) => step.name === "Start visual fixture servers",
      ).env.VITE_DIAMOND_SCOREBOOK_UI_ENABLED,
    ).toBe("${{ vars.DIAMOND_SCOREBOOK_UI_ENABLED }}");

    for (const path of [
      ".github/workflows/mobile-build.yml",
      ".github/workflows/mobile-release.yml",
    ]) {
      const { source } = loadWorkflow(path);
      expect(source, path).toContain(
        "VITE_DIAMOND_SCOREBOOK_UI_ENABLED: ${{ vars.DIAMOND_SCOREBOOK_UI_ENABLED }}",
      );
    }

    const mobileBuild = loadWorkflow(".github/workflows/mobile-build.yml").workflow;
    for (const jobName of ["android-debug", "ios-simulator"]) {
      const buildStep = mobileBuild.jobs[jobName].steps.find(
        (step) => step.name === "Build React app",
      );
      expect(buildStep.env.VITE_DIAMOND_SCOREBOOK_UI_ENABLED).toBe(
        "${{ vars.DIAMOND_SCOREBOOK_UI_ENABLED }}",
      );
    }

    const mobileRelease = loadWorkflow(".github/workflows/mobile-release.yml").workflow;
    expect(
      mobileRelease.jobs["android-release"].steps.find(
        (step) => step.name === "Build signed Android release artifacts",
      ).env.VITE_DIAMOND_SCOREBOOK_UI_ENABLED,
    ).toBe("${{ vars.DIAMOND_SCOREBOOK_UI_ENABLED }}");
    expect(
      mobileRelease.jobs["ios-release"].steps.find(
        (step) => step.name === "Build web assets and sync iOS",
      ).env.VITE_DIAMOND_SCOREBOOK_UI_ENABLED,
    ).toBe("${{ vars.DIAMOND_SCOREBOOK_UI_ENABLED }}");
  });
});
