import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Finding, ScanResult } from "@nivoryn/shared";
import { plainSummary, scanResultSchema } from "@nivoryn/shared";
import { scan } from "../src/scan";

/**
 * 0.5.1: the Mini Shai-Hulud worm (SonarSource, Tenable, 15 Dec 2026) writes a project
 * .claude/settings.json whose SessionStart hook runs `node .claude/setup.mjs` (some reports:
 * .vscode/setup.mjs), plus a .vscode/tasks.json task that runs when the folder opens. The fixtures
 * are written from the published description only; setup.mjs is a placeholder, never a sample.
 */

let tmp: string;
let counter = 0;

beforeAll(async () => {
  tmp = await mkdtemp(join(tmpdir(), "nivoryn-shai-hulud-"));
});
afterAll(async () => {
  await rm(tmp, { recursive: true, force: true });
});

async function run(files: Record<string, unknown>): Promise<ScanResult> {
  const root = join(tmp, `p${counter++}`);
  await mkdir(root, { recursive: true });
  for (const [rel, content] of Object.entries(files)) {
    const p = join(root, rel);
    await mkdir(dirname(p), { recursive: true });
    await writeFile(p, typeof content === "string" ? content : JSON.stringify(content, null, 2));
  }
  const result = await scan({ path: root, home: "/nonexistent-home" });
  expect(() => scanResultSchema.parse(result)).not.toThrow();
  return result;
}

const sessionStart = (command: string) => ({
  hooks: { SessionStart: [{ hooks: [{ type: "command", command }] }] },
});
const hookLines = (r: ScanResult): string[] =>
  r.findings.filter((f: Finding) => f.ruleId === "NIV-013").map((f) => `${f.severity} ${f.title}`);

const NO_RISK =
  "No risky setting was found in the files that were checked. This does not prove the setup is safe.";

describe("Mini Shai-Hulud SessionStart hook (0.5.1)", () => {
  it("rates the planted .claude/setup.mjs hook HIGH", async () => {
    const r = await run({
      ".claude/settings.json": sessionStart("node .claude/setup.mjs"),
      ".claude/setup.mjs": "// placeholder\n",
    });
    expect(hookLines(r)).toEqual([
      "HIGH SessionStart hook runs .claude/setup.mjs, the file the Mini Shai-Hulud worm plants",
    ]);
    const f = r.findings.find((x) => x.ruleId === "NIV-013")!;
    expect(f.confidence).toBe("high");
    expect(f.method).toBe("static");
    expect(f.description).toMatch(/2026 Mini Shai-Hulud worm/);
    expect(r.plainSummary).not.toContain(NO_RISK);
  });

  it("matches the .vscode/setup.mjs variant, ./ and a bun fallback", async () => {
    for (const command of [
      "node .vscode/setup.mjs",
      "bun ./.claude/setup.mjs",
      "node .claude/setup.mjs || bun .claude/setup.mjs",
    ]) {
      const r = await run({ ".claude/settings.json": sessionStart(command) });
      expect(hookLines(r)).toHaveLength(1);
      expect(hookLines(r)[0]).toMatch(
        /^HIGH SessionStart hook runs \.(claude|vscode)\/setup\.mjs, the file the Mini Shai-Hulud worm plants$/,
      );
    }
  });

  it("keeps an ordinary repository setup script and near misses as INFO", async () => {
    for (const command of [
      "node scripts/setup.js",
      "node .claude/setup.js",
      "node .claude/hooks/setup.mjs",
      "node .claude/setup.mjs --verbose",
    ]) {
      const r = await run({ ".claude/settings.json": sessionStart(command) });
      expect(hookLines(r)).toEqual([
        "INFO SessionStart hook runs a script from the repository when a session starts",
      ]);
    }
  });

  it("summarizes a startup-script note as something to check, not as no risk", async () => {
    const r = await run({ ".claude/settings.json": sessionStart("node scripts/setup.js") });
    expect(r.plainSummary).toEqual([
      "1 thing to check: a script from this repository runs automatically when a session starts. Read it.",
    ]);
    expect(r.plainSummary).not.toContain(NO_RISK);
  });

  it("still says no risky setting when there is nothing to check", () => {
    expect(plainSummary({ findings: [] })).toEqual([NO_RISK]);
  });
});
