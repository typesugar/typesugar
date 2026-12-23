/**
 * The TypeScript version guard (PEP-060 item 1, PEP-071 Wave 1).
 *
 * TypeScript 7 ships only `version`/`versionMajorMinor` from its root entry.
 * Without a guard, the first `ts.factory` access throws an opaque "Cannot read
 * properties of undefined". These tests use modules of other versions' shapes;
 * scripts/check-beside-typescript-7.mjs installs the real ones.
 */

import { describe, it, expect } from "vitest";
import * as ts from "typescript";
import {
  assertSupportedTypeScript,
  getUnsupportedTypeScriptReason,
  UnsupportedTypeScriptError,
  TYPESCRIPT_SUPPORT_URL,
} from "@typesugar/core";

const ts7 = () => ({ version: "7.1.2", versionMajorMinor: "7.1" });
const withApi = (version: string) => ({
  version,
  versionMajorMinor: version.split(".").slice(0, 2).join("."),
  factory: {},
  createProgram: () => undefined,
});

describe("TypeScript version guard", () => {
  it("says what replaced typesugar's own TypeScript 6", () => {
    expect(() => assertSupportedTypeScript(ts7())).toThrow(UnsupportedTypeScriptError);
    expect(() => assertSupportedTypeScript(ts7())).toThrow(
      "[typesugar] typesugar needs its own TypeScript 6 but got TypeScript 7.1.2. An " +
        '"overrides" or "resolutions" entry for "typescript" in your package.json replaces it ' +
        `for every package; see ${TYPESCRIPT_SUPPORT_URL}`
    );
  });

  it("says which program runs another version", () => {
    expect(() => assertSupportedTypeScript(withApi("5.9.3"), "The editor")).toThrow(
      "[typesugar] The editor runs TypeScript 5.9.3, and typesugar needs TypeScript 6 there: " +
        `npm install --save-dev typescript@6; see ${TYPESCRIPT_SUPPORT_URL}`
    );
  });

  it("links to a troubleshooting anchor that exists in the docs", async () => {
    const fs = await import("node:fs");
    expect(TYPESCRIPT_SUPPORT_URL).toBe(
      "https://typesugar.org/getting-started/troubleshooting#typescript-7"
    );
    const doc = fs.readFileSync(
      new URL("../../../docs/getting-started/troubleshooting.md", import.meta.url),
      "utf8"
    );
    expect(doc).toContain("{#typescript-7}");
  });

  it.each(["4.9.5", "5.8.3", "5.9.3", "7.1.2", "16.0.0"])("rejects %s", (version) => {
    // By its version, whatever API it has.
    expect(getUnsupportedTypeScriptReason(withApi(version))).toContain(`TypeScript ${version}`);
  });

  it("rejects a module of a supported version that has no compiler API", () => {
    expect(getUnsupportedTypeScriptReason({ version: "6.0.3", versionMajorMinor: "6.0" })).toMatch(
      /TypeScript 6\.0\.3 without its compiler API/
    );
  });

  it.each(["6.0.3", "6.1.0"])("accepts %s", (version) => {
    expect(getUnsupportedTypeScriptReason(withApi(version))).toBeUndefined();
    expect(() => assertSupportedTypeScript(withApi(version))).not.toThrow();
  });

  it("looks through an ESM-interop `default` wrapper", () => {
    expect(getUnsupportedTypeScriptReason({ default: withApi("6.0.3") })).toBeUndefined();
    expect(getUnsupportedTypeScriptReason({ default: ts7() })).toMatch(/7\.1\.2/);
  });

  it("accepts the TypeScript this package depends on (default argument)", () => {
    expect(() => assertSupportedTypeScript()).not.toThrow();
    expect(() => assertSupportedTypeScript(ts)).not.toThrow();
  });
});
