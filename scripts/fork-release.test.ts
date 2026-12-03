import { assert, describe, it } from "@effect/vitest";

import {
  FORK_RELEASE_MINIMUM_EXCLUSIVE_VERSION,
  compareReleaseVersions,
  maxPublishedVersion,
  parseManifestVersion,
  selectForkReleaseAssets,
  validateForkReleaseVersion,
} from "./fork-release.ts";

describe("fork-release", () => {
  it("orders release versions numerically, not lexically", () => {
    assert.equal(compareReleaseVersions("0.1.9", "0.1.10"), -1);
    assert.equal(compareReleaseVersions("0.1.100", "0.1.13"), 1);
    assert.equal(compareReleaseVersions("0.10.0", "0.2.0"), 1);
    assert.equal(compareReleaseVersions("1.0.0", "0.999.999"), 1);
    assert.equal(compareReleaseVersions("0.1.13", "0.1.13"), 0);
  });

  it("rejects versions that are not plain X.Y.Z, force included", () => {
    assert.equal(validateForkReleaseVersion("v0.1.100")?.includes("X.Y.Z"), true);
    assert.equal(validateForkReleaseVersion("0.1.100-beta")?.includes("X.Y.Z"), true);
    assert.equal(validateForkReleaseVersion("abc")?.includes("X.Y.Z"), true);
    assert.equal(validateForkReleaseVersion("0.1")?.includes("X.Y.Z"), true);
    // The builder normalizes leading zeros, so these would build 0.1.100 while the artifacts
    // could never match the requested "0.1.0100".
    assert.equal(validateForkReleaseVersion("0.1.0100")?.includes("X.Y.Z"), true);
    assert.equal(validateForkReleaseVersion("9", { force: true })?.includes("X.Y.Z"), true);
    assert.equal(validateForkReleaseVersion("0.1.100"), undefined);
  });

  it("gates versions at or below the upstream fallback and names the 0.1.100+ rule", () => {
    assert.equal(
      validateForkReleaseVersion(FORK_RELEASE_MINIMUM_EXCLUSIVE_VERSION)?.includes("0.1.100"),
      true,
    );
    assert.equal(
      validateForkReleaseVersion("0.1.12")?.includes(FORK_RELEASE_MINIMUM_EXCLUSIVE_VERSION),
      true,
    );
    assert.equal(validateForkReleaseVersion("0.1.14"), undefined);
    assert.equal(validateForkReleaseVersion("0.2.0"), undefined);
  });

  it("force skips the monotonic gate but not the version shape", () => {
    assert.equal(validateForkReleaseVersion("0.1.13", { force: true }), undefined);
    assert.equal(validateForkReleaseVersion("0.0.1", { force: true }), undefined);
  });

  it("collects the dmg, the zip, every blockmap and the exact update manifest", () => {
    assert.deepStrictEqual(
      selectForkReleaseAssets([
        "T3-Code-0.1.100-arm64.zip",
        "T3-Code-0.1.100-arm64.dmg",
        "T3-Code-0.1.100-arm64.zip.blockmap",
        "T3-Code-0.1.100-arm64.dmg.blockmap",
        "builder-debug.yml",
        "latest-mac.yml",
      ]),
      {
        ok: true,
        files: [
          "T3-Code-0.1.100-arm64.dmg",
          "T3-Code-0.1.100-arm64.zip",
          "T3-Code-0.1.100-arm64.dmg.blockmap",
          "T3-Code-0.1.100-arm64.zip.blockmap",
          "latest-mac.yml",
        ],
      },
    );
  });

  it("names every missing artifact kind instead of publishing a partial release", () => {
    assert.deepStrictEqual(selectForkReleaseAssets(["builder-debug.yml", "latest-mac.yml"]), {
      ok: false,
      missing: ["dmg", "zip", "zip blockmap"],
    });
    assert.deepStrictEqual(
      selectForkReleaseAssets([
        "T3-Code-0.1.100-arm64.dmg",
        "T3-Code-0.1.100-arm64.dmg.blockmap",
        "T3-Code-0.1.100-arm64.zip",
        "T3-Code-0.1.100-arm64.zip.blockmap",
      ]),
      { ok: false, missing: ["latest-mac.yml"] },
    );
  });

  it("ignores artifacts left in release/ by an earlier version", () => {
    const stale = [
      "T3-Code-0.1.100-arm64.dmg",
      "T3-Code-0.1.100-arm64.dmg.blockmap",
      "T3-Code-0.1.100-arm64.zip",
      "T3-Code-0.1.100-arm64.zip.blockmap",
      "builder-debug.yml",
      "latest-mac.yml",
    ];
    assert.deepStrictEqual(selectForkReleaseAssets(stale, "0.1.101"), {
      ok: false,
      missing: ["dmg", "zip", "zip blockmap"],
    });
    assert.deepStrictEqual(
      selectForkReleaseAssets(
        [
          ...stale,
          "T3-Code-0.1.101-arm64.dmg",
          "T3-Code-0.1.101-arm64.dmg.blockmap",
          "T3-Code-0.1.101-arm64.zip",
          "T3-Code-0.1.101-arm64.zip.blockmap",
        ],
        "0.1.101",
      ),
      {
        ok: true,
        files: [
          "T3-Code-0.1.101-arm64.dmg",
          "T3-Code-0.1.101-arm64.zip",
          "T3-Code-0.1.101-arm64.dmg.blockmap",
          "T3-Code-0.1.101-arm64.zip.blockmap",
          "latest-mac.yml",
        ],
      },
    );
  });

  it("matches versions on token boundaries, not substrings", () => {
    assert.deepStrictEqual(
      selectForkReleaseAssets(
        [
          "T3-Code-0.1.145-arm64.dmg",
          "T3-Code-0.1.145-arm64.zip",
          "T3-Code-0.1.145-arm64.zip.blockmap",
          "latest-mac.yml",
        ],
        "0.1.14",
      ),
      { ok: false, missing: ["dmg", "zip", "zip blockmap"] },
    );
  });

  it("reads the version the update manifest declares", () => {
    assert.equal(parseManifestVersion("version: 0.1.100\nfiles:\n  - url: x\n"), "0.1.100");
    assert.equal(parseManifestVersion('version: "0.1.100"\n'), "0.1.100");
    assert.equal(parseManifestVersion("files:\n  - url: x\n"), undefined);
  });

  it("finds the highest published tag, ignoring anything that is not vX.Y.Z", () => {
    assert.equal(maxPublishedVersion(["v0.1.100", "v0.1.145", "v0.1.9", "nightly"]), "0.1.145");
    assert.equal(maxPublishedVersion(["v0.1.100"]), "0.1.100");
    assert.equal(maxPublishedVersion([]), undefined);
    assert.equal(maxPublishedVersion(["nightly"]), undefined);
  });
});
