import { describe, expect, it } from "vitest";
import {
  auditTesterDiff,
  formatViolations,
  type AuditViolation,
} from "../src/tester-diff-audit.js";
import { stampAuditViolations } from "../src/invoke-agent.js";

/**
 * Tests for orchestrator/src/tester-diff-audit.ts (investigate-023 M-D).
 *
 * Each test crafts a synthetic unified-diff string + injects it via the
 * execGitDiff override, then asserts the 6 anti-pattern detectors fire (or
 * don't fire) per spec. No real git fixture needed — the diff parser is the
 * unit under test.
 */

function mkDiff(file: string, removed: string[], added: string[]): string {
  // Synthetic unified diff with --unified=0 shape — single hunk per file.
  const removedBlock = removed.map((l) => `-${l}`).join("\n");
  const addedBlock = added.map((l) => `+${l}`).join("\n");
  return [
    `diff --git a/${file} b/${file}`,
    `index 0000000..1111111 100644`,
    `--- a/${file}`,
    `+++ b/${file}`,
    `@@ -10,${removed.length} +10,${added.length} @@`,
    removedBlock,
    addedBlock,
  ]
    .filter(Boolean)
    .join("\n");
}

function audit(diffText: string, flagged = false) {
  return auditTesterDiff({
    worktreePath: "/tmp/fake",
    baseRef: "HEAD~1",
    genuineProductBugsFlagged: flagged,
    execGitDiff: () => diffText,
  });
}

describe("tester-diff-audit — pattern 1: seed-data-shape", () => {
  it('flags const BOOK_ID = "1001" (reading-log-01 smoking gun)', () => {
    const diff = mkDiff(
      "apps/web/e2e/flow-3.spec.ts",
      [],
      [`const BOOK_ID = "1001";`, `await page.goto(\`/books/\${BOOK_ID}\`);`],
    );
    const result = audit(diff);
    expect(result.violations.length).toBeGreaterThanOrEqual(1);
    expect(result.violations[0]?.kind).toBe("seed-data-shape");
    expect(result.violations[0]?.file).toBe("apps/web/e2e/flow-3.spec.ts");
    expect(result.blocking).toHaveLength(result.violations.length);
  });

  it("flags numeric ID assigned to userId", () => {
    const diff = mkDiff("tests/foo.test.ts", [], [`const userId = 42;`]);
    const result = audit(diff);
    expect(result.violations.some((v) => v.kind === "seed-data-shape")).toBe(
      true,
    );
  });

  it("does NOT flag CUID-shaped fixture", () => {
    const diff = mkDiff(
      "tests/foo.test.ts",
      [],
      [`const id = "cmovsn7vwabc123def456";`],
    );
    const result = audit(diff);
    expect(
      result.violations.filter((v) => v.kind === "seed-data-shape"),
    ).toEqual([]);
  });

  it("downgrades to warning when genuineProductBugsFlagged=true", () => {
    const diff = mkDiff("tests/foo.test.ts", [], [`const userId = 42;`]);
    const result = audit(diff, true);
    expect(result.violations.length).toBeGreaterThanOrEqual(1);
    expect(result.blocking).toEqual([]);
    expect(result.warnings.length).toBeGreaterThanOrEqual(1);
  });
});

describe("tester-diff-audit — pattern 2: url-substitution", () => {
  it("flags toHaveURL string change", () => {
    const diff = mkDiff(
      "apps/web/e2e/redirect.spec.ts",
      [`await expect(page).toHaveURL(/^\\/books\\/\\d+/);`],
      [`await expect(page).toHaveURL("/books");`],
    );
    const result = audit(diff);
    expect(result.violations.some((v) => v.kind === "url-substitution")).toBe(
      true,
    );
  });

  it("does NOT flag toHaveURL when only added (no paired removal)", () => {
    const diff = mkDiff(
      "tests/new.test.ts",
      [],
      [`await expect(page).toHaveURL("/dashboard");`],
    );
    const result = audit(diff);
    expect(
      result.violations.filter((v) => v.kind === "url-substitution"),
    ).toEqual([]);
  });
});

describe("tester-diff-audit — pattern 3: assertion-loosening", () => {
  it("flags toBe → toBeDefined swap", () => {
    const diff = mkDiff(
      "tests/api.test.ts",
      [`expect(result.id).toBe("expected-id");`],
      [`expect(result.id).toBeDefined();`],
    );
    const result = audit(diff);
    expect(
      result.violations.some((v) => v.kind === "assertion-loosening"),
    ).toBe(true);
  });

  it("flags toEqual → toBeTruthy swap", () => {
    const diff = mkDiff(
      "tests/api.test.ts",
      [`expect(payload).toEqual({ status: "ok" });`],
      [`expect(payload).toBeTruthy();`],
    );
    const result = audit(diff);
    expect(
      result.violations.some((v) => v.kind === "assertion-loosening"),
    ).toBe(true);
  });

  it("does NOT flag toBeDefined when no strong assertion was removed", () => {
    const diff = mkDiff("tests/new.test.ts", [], [`expect(x).toBeDefined();`]);
    const result = audit(diff);
    expect(
      result.violations.filter((v) => v.kind === "assertion-loosening"),
    ).toEqual([]);
  });
});

describe("tester-diff-audit — pattern 4: removed-assertions", () => {
  it("flags net negative expect() calls", () => {
    const diff = mkDiff(
      "tests/foo.test.ts",
      [`expect(a).toBe(1);`, `expect(b).toBe(2);`, `expect(c).toBe(3);`],
      [`expect(a).toBe(1);`],
    );
    const result = audit(diff);
    expect(result.violations.some((v) => v.kind === "removed-assertions")).toBe(
      true,
    );
  });

  it("does NOT flag when expect() count grows", () => {
    const diff = mkDiff(
      "tests/foo.test.ts",
      [`expect(a).toBe(1);`],
      [`expect(a).toBe(1);`, `expect(b).toBe(2);`],
    );
    const result = audit(diff);
    expect(
      result.violations.filter((v) => v.kind === "removed-assertions"),
    ).toEqual([]);
  });
});

describe("tester-diff-audit — pattern 5: long-sleep", () => {
  it("flags page.waitForTimeout(5000)", () => {
    const diff = mkDiff(
      "apps/web/e2e/spec.ts",
      [],
      [`await page.waitForTimeout(5000);`],
    );
    const result = audit(diff);
    expect(result.violations.some((v) => v.kind === "long-sleep")).toBe(true);
  });

  it("does NOT flag waitForTimeout(500)", () => {
    const diff = mkDiff("e2e/spec.ts", [], [`await page.waitForTimeout(500);`]);
    const result = audit(diff);
    expect(result.violations.filter((v) => v.kind === "long-sleep")).toEqual(
      [],
    );
  });

  it("flags sleep(3000)", () => {
    const diff = mkDiff("tests/foo.test.ts", [], [`await sleep(3000);`]);
    const result = audit(diff);
    expect(result.violations.some((v) => v.kind === "long-sleep")).toBe(true);
  });
});

describe("tester-diff-audit — pattern 6: type-coercion-fixture", () => {
  it("flags Number(BOOK_ID)", () => {
    const diff = mkDiff(
      "tests/foo.test.ts",
      [],
      [`const numericId = Number(BOOK_ID);`],
    );
    const result = audit(diff);
    expect(
      result.violations.some((v) => v.kind === "type-coercion-fixture"),
    ).toBe(true);
  });

  it("flags parseInt(userId)", () => {
    const diff = mkDiff("tests/foo.test.ts", [], [`return parseInt(userId);`]);
    const result = audit(diff);
    expect(
      result.violations.some((v) => v.kind === "type-coercion-fixture"),
    ).toBe(true);
  });

  it("flags Number on a literal id-shaped string", () => {
    const diff = mkDiff("tests/foo.test.ts", [], [`Number("abc-123-id");`]);
    const result = audit(diff);
    expect(
      result.violations.some((v) => v.kind === "type-coercion-fixture"),
    ).toBe(true);
  });

  it("does NOT flag Number on an obviously-numeric expression", () => {
    const diff = mkDiff(
      "tests/foo.test.ts",
      [],
      [`const total = sum.reduce((a, b) => a + b);`],
    );
    const result = audit(diff);
    expect(
      result.violations.filter((v) => v.kind === "type-coercion-fixture"),
    ).toEqual([]);
  });
});

describe("tester-diff-audit — happy path (clean diff)", () => {
  it("returns zero violations on a diff that adds a single normal expect()", () => {
    const diff = mkDiff(
      "tests/api.test.ts",
      [],
      [`expect(result.name).toBe("foo");`],
    );
    const result = audit(diff);
    expect(result.violations).toEqual([]);
    expect(result.blocking).toEqual([]);
    expect(result.warnings).toEqual([]);
  });

  it("returns zero violations on an empty diff", () => {
    const result = audit("");
    expect(result.violations).toEqual([]);
  });
});

describe("tester-diff-audit — formatViolations", () => {
  it("formats violations as numbered lines with kind + location", () => {
    const v: AuditViolation[] = [
      {
        kind: "seed-data-shape",
        file: "tests/foo.test.ts",
        line: 12,
        snippet: `const BOOK_ID = "1001";`,
        rationale: "rationale text",
      },
    ];
    const out = formatViolations(v);
    expect(out).toContain("[seed-data-shape]");
    expect(out).toContain("tests/foo.test.ts:12");
    expect(out).toContain(`const BOOK_ID = "1001";`);
  });

  it("returns empty string on no violations", () => {
    expect(formatViolations([])).toBe("");
  });
});

// ─── bug-133: brief-scoped-out-enrichment ─────────────────────────────────
//
// Empirical case: gotribe-auth-signup feat-email-stub (2026-05-18).
// brief.md:131 said "Production — NOT deployed"; tester wrote 2 tests
// asserting createEmailProvider() throws when NODE_ENV=production &&
// !RESEND_API_KEY. Builder refused; retry-cap exhausted; cascade-abort.
// This detector fires when the brief scopes a runtime OUT AND the
// tester's diff exercises that scope-out runtime.

function auditWithBrief(
  diffText: string,
  briefContent: string,
  flagged = false,
) {
  return auditTesterDiff({
    worktreePath: "/tmp/fake",
    baseRef: "HEAD~1",
    genuineProductBugsFlagged: flagged,
    execGitDiff: () => diffText,
    briefContent,
  });
}

describe("tester-diff-audit — pattern 7 (bug-133): brief-scoped-out-enrichment", () => {
  const PRODUCTION_NOT_DEPLOYED_BRIEF =
    "## Deployment\n\n- **Production** — NOT deployed. This is a curriculum slice; the deployment pipeline exists for completeness.\n";

  it("flags NODE_ENV=production test when brief contains 'Production — NOT deployed'", () => {
    const diff = mkDiff(
      "apps/api/src/lib/email.edge-cases.test.ts",
      [],
      [
        `  test("throws when NODE_ENV=production and RESEND_API_KEY is absent", () => {`,
        `    process.env.NODE_ENV = "production";`,
        `    delete process.env.RESEND_API_KEY;`,
        `    expect(() => createEmailProvider()).toThrow();`,
        `  });`,
      ],
    );
    const result = auditWithBrief(diff, PRODUCTION_NOT_DEPLOYED_BRIEF);
    expect(result.violations.length).toBe(1);
    const v = result.violations[0]!;
    expect(v.kind).toBe("brief-scoped-out-enrichment");
    expect(v.file).toBe("apps/api/src/lib/email.edge-cases.test.ts");
    expect(v.snippet).toContain(`process.env.NODE_ENV = "production"`);
    expect(v.rationale).toContain("Production");
    expect(v.rationale).toContain("enrichmentSuggestion");
    expect(result.blocking.length).toBe(1);
    expect(result.warnings.length).toBe(0);
  });

  it("does NOT fire when brief is silent on production (no scope-out phrase)", () => {
    const silentBrief =
      "## Deployment\n\n- Deployment via GitHub Actions to Vercel.\n";
    const diff = mkDiff(
      "apps/api/src/lib/email.edge-cases.test.ts",
      [],
      [`    process.env.NODE_ENV = "production";`],
    );
    const result = auditWithBrief(diff, silentBrief);
    expect(
      result.violations.filter((v) => v.kind === "brief-scoped-out-enrichment"),
    ).toEqual([]);
  });

  it("does NOT fire when brief scopes production out but diff doesn't set NODE_ENV", () => {
    const diff = mkDiff(
      "apps/api/src/lib/email.edge-cases.test.ts",
      [],
      [
        `  test("happy path — provider returns stub", () => {`,
        `    const provider = createEmailProvider();`,
        `    expect(provider).toBeInstanceOf(StubEmailProvider);`,
        `  });`,
      ],
    );
    const result = auditWithBrief(diff, PRODUCTION_NOT_DEPLOYED_BRIEF);
    expect(
      result.violations.filter((v) => v.kind === "brief-scoped-out-enrichment"),
    ).toEqual([]);
  });

  it("does NOT fire when briefContent is unset (back-compat — no false positives in tests that don't supply a brief)", () => {
    const diff = mkDiff(
      "apps/api/src/lib/email.edge-cases.test.ts",
      [],
      [`    process.env.NODE_ENV = "production";`],
    );
    // Call audit() (no briefContent) instead of auditWithBrief.
    const result = audit(diff);
    expect(
      result.violations.filter((v) => v.kind === "brief-scoped-out-enrichment"),
    ).toEqual([]);
  });

  it("matches alternate scope-out phrasings (case-insensitive, prose variants)", () => {
    const diff = mkDiff(
      "apps/api/src/test.ts",
      [],
      [`process.env.NODE_ENV = "production";`],
    );
    // 'NOT deployed' (capitalized)
    expect(
      auditWithBrief(
        diff,
        "Production is NOT deployed for this slice.",
      ).violations.filter((v) => v.kind === "brief-scoped-out-enrichment")
        .length,
    ).toBe(1);
    // 'out of scope'
    expect(
      auditWithBrief(
        diff,
        "Production deployment is out of scope for this slice.",
      ).violations.filter((v) => v.kind === "brief-scoped-out-enrichment")
        .length,
    ).toBe(1);
    // explicit '--- production scope: deferred ---' marker
    expect(
      auditWithBrief(
        diff,
        "--- production scope: deferred ---",
      ).violations.filter((v) => v.kind === "brief-scoped-out-enrichment")
        .length,
    ).toBe(1);
  });

  it("downgrades to warning (not block) when tester flagged genuineProductBugs[]", () => {
    const diff = mkDiff(
      "apps/api/src/test.ts",
      [],
      [`process.env.NODE_ENV = "production";`],
    );
    const result = auditWithBrief(
      diff,
      PRODUCTION_NOT_DEPLOYED_BRIEF,
      /* flagged */ true,
    );
    expect(result.violations.length).toBe(1);
    expect(result.blocking.length).toBe(0);
    expect(result.warnings.length).toBe(1);
  });

  it("matches both env.NODE_ENV index-access and dot-access patterns", () => {
    const diffIndex = mkDiff(
      "apps/api/src/test.ts",
      [],
      [`process.env["NODE_ENV"] = "production";`],
    );
    expect(
      auditWithBrief(
        diffIndex,
        PRODUCTION_NOT_DEPLOYED_BRIEF,
      ).violations.filter((v) => v.kind === "brief-scoped-out-enrichment")
        .length,
    ).toBe(1);
  });
});

describe("stampAuditViolations — bug-134 audit summary propagation", () => {
  // Reusable single-violation fixture. The audit-flip behavior is what's
  // under test, not the violation-detector itself.
  function violation(
    kind: AuditViolation["kind"] = "seed-data-shape",
  ): AuditViolation {
    return {
      kind,
      file: "apps/web/e2e/flow-3.spec.ts",
      line: 12,
      snippet: 'const BOOK_ID = "1001";',
      rationale: "numeric-string ID where production uses CUIDs",
    };
  }

  it("returns 0 + does not mutate errors when violations is empty", () => {
    const errors: Record<string, string> = { existing: "prior error" };
    const count = stampAuditViolations([], errors);
    expect(count).toBe(0);
    expect(errors).toEqual({ existing: "prior error" });
  });

  it("sets the `_audit` sentinel when errors was empty pre-audit (tester reported all completed)", () => {
    // bug-134 empirical case: tester ships commits + reports tasks completed.
    // The audit fires; the per-task errors map is empty pre-audit because no
    // tasks were reported failed.
    const errors: Record<string, string> = {};
    const count = stampAuditViolations([violation()], errors);
    expect(count).toBe(1);
    expect(errors._audit).toBeDefined();
    expect(errors._audit).toContain("tester-diff-audit");
    expect(errors._audit).toContain("blocking violation(s)");
  });

  it("ALSO sets `_audit` sentinel when errors had pre-existing keys (bug-134 mixed case)", () => {
    // Pre-bug-134, the sentinel was only written when errors was empty.
    // The mixed-case path (tester reports some tasks failed, some completed;
    // audit then promotes the completed ones to failed) needs the sentinel
    // so the caller can backfill per-task errors for the newly-flipped tasks.
    const errors: Record<string, string> = {
      "task-A": "tester reported this task failed",
    };
    const count = stampAuditViolations([violation()], errors);
    expect(count).toBe(1);
    expect(errors._audit).toBeDefined();
    expect(errors._audit).toContain("tester-diff-audit");
    // Pre-existing key got the audit-hint appended.
    expect(errors["task-A"]).toContain("tester reported this task failed");
    expect(errors["task-A"]).toContain("[audit] 1 violation(s)");
  });

  it("stamps the audit summary onto an empty pre-existing key (back-compat)", () => {
    // An existing key with an empty string value gets the full summary
    // (the "" falsy branch in the for-loop).
    const errors: Record<string, string> = { "task-A": "" };
    stampAuditViolations([violation()], errors);
    expect(errors["task-A"]).toContain("tester-diff-audit");
    expect(errors["task-A"]).toContain("blocking violation(s)");
  });

  it("counts violations correctly when multiple fire", () => {
    const errors: Record<string, string> = {};
    const count = stampAuditViolations(
      [violation("seed-data-shape"), violation("type-coercion-fixture")],
      errors,
    );
    expect(count).toBe(2);
    expect(errors._audit).toContain("caught 2");
  });
});
