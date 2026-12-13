import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";

export const maxFailures = 5;

export function parseJson(text) {
  const cleaned = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  return JSON.parse(cleaned);
}

export function validateCases(cases) {
  if (!Array.isArray(cases) || cases.length === 0 || cases.length > 100) throw new Error("Expected 1 to 100 cases");
  const names = new Set();
  function page(p, depth = 0) {
    if (!p || typeof p !== "object" || !Number.isSafeInteger(p.id) || typeof p.slug !== "string" || typeof p.live !== "boolean" || depth > 20) throw new Error("Invalid page");
    const children = p.children ?? [];
    if (!Array.isArray(children) || children.length > 100) throw new Error("Invalid children");
    const slugs = new Set();
    for (const child of children) {
      page(child, depth + 1);
      if (slugs.has(child.slug)) throw new Error("Sibling slugs must be unique");
      slugs.add(child.slug);
    }
  }
  for (const test of cases) {
    if (!test || typeof test.name !== "string" || !test.name.trim() || names.has(test.name) || !Array.isArray(test.path) || test.path.length > 20 || !test.path.every((x) => typeof x === "string")) throw new Error("Invalid case");
    names.add(test.name);
    page(test.tree);
  }
  return cases;
}

export function runProcess(command, args, { cwd, input, timeout = 120000 } = {}) {
  const result = spawnSync(command, args, { cwd, input, encoding: "utf8", timeout, maxBuffer: 8 * 1024 * 1024, windowsHide: true });
  if (result.error || result.status !== 0) throw new Error(`${command} failed: ${result.error?.message ?? result.stderr ?? `exit ${result.status}`}`);
  return result.stdout;
}

export function runCases(command, args, cases, options = {}) {
  const input = cases.map((test) => JSON.stringify({ tree: test.tree, path: test.path })).join("\n") + "\n";
  const output = runProcess(command, args, { ...options, input });
  const lines = output.trim().split(/\r?\n/);
  if (lines.length !== cases.length) throw new Error(`Expected ${cases.length} results, got ${lines.length}`);
  return lines.map((line) => {
    const result = JSON.parse(line);
    if (!result || ![200, 404].includes(result.status) || !(result.page_id === null || Number.isSafeInteger(result.page_id))) throw new Error("Invalid route result");
    return { status: result.status, page_id: result.page_id };
  });
}

export function differences(cases, expected, actual) {
  if (expected.length !== cases.length || actual.length !== cases.length) throw new Error("Result count mismatch");
  return cases.flatMap((test, i) => expected[i].status === actual[i].status && expected[i].page_id === actual[i].page_id ? [] : [{ name: test.name, path: test.path, expected: expected[i], actual: actual[i] }]);
}

export function fingerprint(value) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}
