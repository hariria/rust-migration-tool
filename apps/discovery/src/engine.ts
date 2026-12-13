import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { DiscoveryDocument } from "./contract.ts";

const execFileAsync = promisify(execFile);
const enginePath = fileURLToPath(new URL("../engine/discover.py", import.meta.url));
const packageDir = fileURLToPath(new URL("..", import.meta.url));

export type EnginePaths = { out: string; detailsOut: string };

export async function runEngine(
  dir: string,
  meta: { repoUrl: string; commit: string },
  paths: EnginePaths,
): Promise<DiscoveryDocument> {
  const python = process.env.DISCOVERY_PYTHON ?? "python3";
  try {
    await execFileAsync(
      python,
      [
        enginePath,
        dir,
        "--repo-url",
        meta.repoUrl,
        "--commit",
        meta.commit,
        "--out",
        paths.out,
        "--details-out",
        paths.detailsOut,
      ],
      { maxBuffer: 64 * 1024 * 1024 },
    );
  } catch (error) {
    const stderr =
      error && typeof error === "object" && "stderr" in error ? String(error.stderr).trim() : "";
    throw new Error(`Discovery engine failed for ${dir}${stderr ? `: ${stderr}` : ""}`, {
      cause: error,
    });
  }
  const raw = await readFile(paths.out, "utf8");
  return JSON.parse(raw) as DiscoveryDocument;
}

export type ProfileResult = { profile: unknown } | { profileError: string } | undefined;

export async function runProfile(): Promise<ProfileResult> {
  const spec = process.env.DISCOVERY_PROFILE_CMD;
  if (!spec) return undefined;
  try {
    const argv: unknown = JSON.parse(spec);
    if (
      !Array.isArray(argv) ||
      argv.length === 0 ||
      !argv.every((arg) => typeof arg === "string")
    ) {
      return { profileError: "DISCOVERY_PROFILE_CMD is not a JSON array of strings" };
    }
    const [command, ...args] = argv as [string, ...string[]];
    const { stdout } = await execFileAsync(command, args, {
      cwd: packageDir,
      timeout: 10 * 60 * 1000,
      maxBuffer: 64 * 1024 * 1024,
    });
    const parsed: unknown = JSON.parse(stdout);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { profileError: "profile command did not print a JSON object" };
    }
    return { profile: parsed };
  } catch (error) {
    return { profileError: error instanceof Error ? error.message : String(error) };
  }
}
