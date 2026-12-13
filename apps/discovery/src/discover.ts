import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { DiscoveryDocument } from "./contract.ts";
import { runEngine, runProfile } from "./engine.ts";
import { cloneRepo } from "./repo.ts";

export type DiscoverOptions = {
  outDir?: string;
  clone?: typeof cloneRepo;
  profile?: typeof runProfile;
};

export type DiscoverResult = {
  document: DiscoveryDocument;
  documentPath: string;
  detailsPath: string;
};

function runDirectoryName(repoUrl: string, commit: string): string {
  const path = new URL(repoUrl).pathname.replace(/\/+$/, "").replace(/\.git$/, "");
  const [repo, owner] = path.split("/").filter(Boolean).reverse();
  const base = [owner, repo].filter(Boolean).join("-") || "repo";
  return `${base}-${commit.slice(0, 7)}`;
}

export async function discover(
  repoUrl: string,
  options: DiscoverOptions = {},
): Promise<DiscoverResult> {
  const clone = options.clone ?? cloneRepo;
  const profile = options.profile ?? runProfile;
  const outDir =
    options.outDir ??
    process.env.DISCOVERY_OUT_DIR ??
    fileURLToPath(new URL("../out", import.meta.url));

  const cloned = await clone(repoUrl);
  const dir = join(outDir, runDirectoryName(repoUrl, cloned.commit));
  const documentPath = join(dir, "discovery.json");
  const detailsPath = join(dir, "discovery.details.json");
  try {
    await mkdir(dir, { recursive: true });
    const document = await runEngine(
      cloned.dir,
      { repoUrl, commit: cloned.commit },
      { out: documentPath, detailsOut: detailsPath },
    );
    const profileResult = await profile();
    if (profileResult !== undefined) {
      if ("profile" in profileResult) {
        document.profile = profileResult.profile;
      } else {
        document.profileError = profileResult.profileError;
      }
      await writeFile(documentPath, `${JSON.stringify(document, null, 2)}\n`);
    }
    return { document, documentPath, detailsPath };
  } catch (error) {
    await rm(dir, { recursive: true, force: true });
    throw error;
  } finally {
    await cloned.cleanup();
  }
}
