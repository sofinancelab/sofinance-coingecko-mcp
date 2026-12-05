import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { assertNoBannedWords } from "./helpers.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SKIP = new Set(["node_modules", "dist", "coverage", ".git"]);

function files(dir: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir)) {
    if (SKIP.has(entry)) continue;
    const path = join(dir, entry);
    const stat = statSync(path);
    if (stat.isDirectory()) {
      found.push(...files(path));
      continue;
    }
    if (/\.(ts|tsx|js|mjs|html|md|json|example|ya?ml|toml)$/.test(entry) && entry !== "package-lock.json") found.push(path);
  }
  return found;
}

describe("banned-word compliance", () => {
  it("keeps banned tokens out of project text", () => {
    const hits: string[] = [];
    for (const path of files(ROOT)) {
      const text = readFileSync(path, "utf8");
      const found = assertNoBannedWords(text);
      if (found) hits.push(`${relative(ROOT, path)} contains ${found}`);
    }
    expect(hits).toEqual([]);
  });

  it("keeps the required disclaimer and the range phrase in the server copy", () => {
    const readme = readFileSync(join(ROOT, "README.md"), "utf8");
    const tools = readFileSync(join(ROOT, "src/mcp/tools.ts"), "utf8");
    const present = readFileSync(join(ROOT, "src/mcp/present.ts"), "utf8");
    expect(readme).toContain("Est. fee APR X% (based on past data, not guaranteed)");
    expect(readme).toContain("historical fee-data range optimization");
    expect(readme).toContain("collect trading fees");
    expect(present).toContain("Est. fee APR X% (based on past data, not guaranteed)");
    expect(tools).toContain("historical fee-data range optimization");
  });

  it("ships the stdio server without a custom chat surface", () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as {
      scripts: Record<string, string>;
    };
    expect(pkg.scripts.mcp).toContain("src/mcp/server.ts");
    expect(pkg.scripts.smoke).toContain("src/scripts/smoke.ts");
    expect(pkg.scripts.test).toBeTruthy();
    expect(pkg.scripts.web).toBeUndefined();
    expect(pkg.scripts.demo).toBeUndefined();
    expect(existsSync(join(ROOT, "src/demo"))).toBe(false);
    expect(existsSync(join(ROOT, "src/mcp/server.ts"))).toBe(true);
  });
});
