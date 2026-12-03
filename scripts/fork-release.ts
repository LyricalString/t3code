// @effect-diagnostics nodeBuiltinImport:off globalConsole:off
// Fork-only release pipeline (FORK.md #4): build with the upstream desktop builder, then publish
// the artifacts as a GitHub Release on the fork repository the installed app self-updates from.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import { loadRepoEnv } from "./lib/public-config.ts";

export const FORK_RELEASE_REPOSITORY = "LyricalString/t3code";

// Versions ≤ this one are already taken by upstream tags; the installed updater compares versions
// numerically, so a fork at or below it could never offer itself as an update.
export const FORK_RELEASE_MINIMUM_EXCLUSIVE_VERSION = "0.1.13";

const APPLE_TEAM_ID = "X759JN22A5";
const APPLE_CSC_NAME = "Developer ID Application: Hexmount LLC (X759JN22A5)";
const RELEASE_VERSION_PATTERN = /^\d+\.\d+\.\d+$/;
const USAGE = "node scripts/fork-release.ts --version X.Y.Z [--dry-run] [--force]";

export function compareReleaseVersions(a: string, b: string): number {
  const left = a.split(".").map(Number);
  const right = b.split(".").map(Number);
  for (let index = 0; index < 3; index += 1) {
    const delta = (left[index] ?? 0) - (right[index] ?? 0);
    if (delta !== 0) return delta < 0 ? -1 : 1;
  }
  return 0;
}

// Returns an error message for a version this pipeline must refuse, or undefined when it is accepted.
export function validateForkReleaseVersion(
  version: string,
  { force = false }: { readonly force?: boolean } = {},
): string | undefined {
  if (!RELEASE_VERSION_PATTERN.test(version)) {
    return `Invalid version "${version}": expected a plain X.Y.Z release version, e.g. 0.1.100. Usage: ${USAGE}`;
  }
  if (force) return undefined;
  if (compareReleaseVersions(version, FORK_RELEASE_MINIMUM_EXCLUSIVE_VERSION) <= 0) {
    return (
      `Version ${version} is not strictly newer than upstream's ${FORK_RELEASE_MINIMUM_EXCLUSIVE_VERSION}, ` +
      `so installed forks would never see it as an update. Fork releases must be monotonic — publish from ` +
      `0.1.100 upwards (0.1.100, 0.1.101, …) while upstream stays on 0.1.x, or pass --force to build anyway.`
    );
  }
  return undefined;
}

export type ForkReleaseAssetSelection =
  | { readonly ok: true; readonly files: readonly string[] }
  | { readonly ok: false; readonly missing: readonly string[] };

// The desktop updater resolves latest-mac.yml by that exact name, so selection picks real dist
// files by extension and never renames anything.
export function selectForkReleaseAssets(
  fileNames: readonly string[],
  version?: string,
): ForkReleaseAssetSelection {
  // The builder never cleans release/, so a versioned release counts only its own build's files:
  // a stale latest-mac.yml left by an earlier version would otherwise publish that older build
  // under the new tag — a release the updater silently refuses to offer (electron-updater needs
  // the manifest's version strictly newer than the installed one).
  const candidates = version
    ? fileNames.filter((name) => name === "latest-mac.yml" || name.includes(version))
    : fileNames;
  const withExtension = (extension: string) =>
    candidates.filter((name) => name.endsWith(extension)).sort();
  const dmgs = withExtension(".dmg");
  const zips = withExtension(".zip");
  const blockmaps = withExtension(".blockmap");
  const updateManifests = candidates.filter((name) => name === "latest-mac.yml");
  const missing: string[] = [];
  if (dmgs.length === 0) missing.push("dmg");
  if (zips.length === 0) missing.push("zip");
  if (blockmaps.length === 0) missing.push("blockmap");
  if (updateManifests.length === 0) missing.push("latest-mac.yml");
  if (missing.length > 0) return { ok: false, missing };
  return { ok: true, files: [...dmgs, ...zips, ...blockmaps, ...updateManifests] };
}

const CLI_OPTIONS = {
  version: { type: "string" },
  "dry-run": { type: "boolean" },
  force: { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const;

function parseCliArgs() {
  return NodeUtil.parseArgs({ args: process.argv.slice(2), options: CLI_OPTIONS });
}

function main(): number {
  let values: ReturnType<typeof parseCliArgs>["values"];
  try {
    values = parseCliArgs().values;
  } catch (error) {
    console.error(`fork-release: ${(error as Error).message}`);
    console.error(`Usage: ${USAGE}`);
    return 2;
  }
  if (values.help) {
    console.log(`Usage: ${USAGE}`);
    return 0;
  }

  const version = values.version?.trim() ?? "";
  if (!version) {
    console.error(`fork-release: --version is required.\nUsage: ${USAGE}`);
    return 2;
  }
  const versionError = validateForkReleaseVersion(version, { force: values.force === true });
  if (versionError) {
    console.error(`fork-release: ${versionError}`);
    return 2;
  }

  const root = NodePath.resolve(import.meta.dirname, "..");
  const resolvedEnv = loadRepoEnv({
    baseEnv: {
      ...process.env,
      T3CODE_DESKTOP_UPDATE_REPOSITORY: FORK_RELEASE_REPOSITORY,
      T3CODE_DESKTOP_SIGNED: "true",
      T3CODE_APPLE_TEAM_ID: APPLE_TEAM_ID,
      CSC_NAME: APPLE_CSC_NAME,
      T3CODE_DESKTOP_VERSION: version,
    },
    repoRoot: root,
  });
  if (!resolvedEnv.T3CODE_CLERK_PUBLISHABLE_KEY?.trim()) {
    console.error(
      "fork-release: T3CODE_CLERK_PUBLISHABLE_KEY did not resolve from the environment or the root env files; the build embeds it in the client bundle. Nothing was built or published.",
    );
    return 1;
  }

  console.log(`[fork-release] Building ${version} (mac dmg, arm64, signed, Developer ID) ...`);
  const build = NodeChildProcess.spawnSync(
    process.execPath,
    [
      NodePath.join(root, "scripts/build-desktop-artifact.ts"),
      "--platform",
      "mac",
      "--target",
      "dmg",
      "--arch",
      "arm64",
      "--build-version",
      version,
    ],
    { cwd: root, env: resolvedEnv, stdio: "inherit" },
  );
  if (build.error) {
    console.error(`fork-release: could not run the desktop builder: ${build.error.message}`);
    return 1;
  }
  if (build.status !== 0) {
    console.error(
      `fork-release: builder exited ${build.status ?? "on a signal"}; publishing nothing.`,
    );
    return build.status ?? 1;
  }

  const distDir = NodePath.join(root, "release");
  let listing: string[];
  try {
    listing = NodeFS.readdirSync(distDir);
  } catch {
    console.error(`fork-release: no release directory at ${distDir}; publishing nothing.`);
    return 1;
  }
  const selection = selectForkReleaseAssets(listing, version);
  if (!selection.ok) {
    console.error(
      `fork-release: release directory is missing ${selection.missing.join(", ")}; publishing nothing.`,
    );
    return 1;
  }
  const assets = selection.files.map((name) => NodePath.join(distDir, name));

  if (values["dry-run"]) {
    console.log(`[fork-release] Dry run: would publish v${version} to ${FORK_RELEASE_REPOSITORY}:`);
    for (const asset of assets) console.log(`  ${NodePath.basename(asset)}`);
    return 0;
  }

  console.log(`[fork-release] Publishing v${version} to ${FORK_RELEASE_REPOSITORY} ...`);
  const publish = NodeChildProcess.spawnSync(
    "gh",
    [
      "release",
      "create",
      `v${version}`,
      "--repo",
      FORK_RELEASE_REPOSITORY,
      "--title",
      `Fork ${version}`,
      ...assets,
    ],
    { cwd: root, stdio: "inherit" },
  );
  if (publish.error) {
    console.error(`fork-release: could not run gh: ${publish.error.message}`);
    return 1;
  }
  if (publish.status !== 0) {
    console.error(`fork-release: gh exited ${publish.status ?? "on a signal"}.`);
    return publish.status ?? 1;
  }
  console.log(`[fork-release] v${version} published to ${FORK_RELEASE_REPOSITORY}.`);
  return 0;
}

if (import.meta.main) {
  process.exitCode = main();
}
