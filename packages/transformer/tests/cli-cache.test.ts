/** `run` keeps transformed files for the next `run`. No other command does. */

import { describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import { DiskTransformCache } from "../src/cache.js";
import { buildInCheckout } from "../src/result-record.js";
import { CLI_TIMEOUT, cliProjects, hasBuild } from "./cli-project.js";

const project = cliProjects();
const FILES = {
  "a.ts": `import "typesugar/required";
import { comptime } from "typesugar";
console.log("got", comptime(() => 1 + 1));
`,
};
const HIT = "Disk cache hit";
const kept = (dir: string) => path.join(dir, ".typesugar-cache/transforms");

describe.runIf(hasBuild).concurrent("the cache of `run`", { timeout: CLI_TIMEOUT }, () => {
  it("is read by the next `run`", async () => {
    const { cli, dir } = project("run", FILES);
    const run = async () => (await cli("run", "a.ts", "--verbose")).output;
    const [first, second] = [await run(), await run()];
    expect(first).not.toContain(HIT);
    expect(second).toContain(HIT);
    for (const output of [first, second]) expect(output).toContain("got 2");
    // Expanded code can hold what `comptime` read: git and npm leave it out.
    expect(fs.readFileSync(path.join(kept(dir), ".gitignore"), "utf-8")).toBe("*\n");
  });

  it("is neither written nor read with --no-cache", async () => {
    const { cli, dir } = project("off", FILES);
    await cli("run", "a.ts", "--no-cache");
    expect(fs.existsSync(kept(dir))).toBe(false);
    await cli("run", "a.ts");
    const { output } = await cli("run", "a.ts", "--no-cache", "--verbose");
    expect(output).toContain("got 2");
    expect(output).not.toContain(HIT);
  });

  it("is where --cache says", async () => {
    const { cli, dir } = project("elsewhere", FILES);
    await cli("run", "a.ts", "--cache", "mine");
    expect(fs.existsSync(kept(dir))).toBe(false);
    const { output } = await cli("run", "a.ts", "--cache", "mine", "--verbose");
    expect(output).toContain(HIT);
  });

  it("has every file after runs at the same time", async () => {
    const names = ["b.ts", "c.ts", "d.ts"];
    const { cli } = project(
      "together",
      Object.fromEntries(names.map((name) => [name, FILES["a.ts"]]))
    );
    await Promise.all(names.map((name) => cli("run", name)));
    const again = await Promise.all(names.map((name) => cli("run", name, "--verbose")));
    for (const { output } of again) expect(output).toContain(HIT);
  });

  it("is used in a fresh checkout at the same path, as in CI, and not at another", async () => {
    const checkOut = () => project("checkout", FILES);
    const { cli, dir } = checkOut();
    await cli("run", "a.ts");
    const saved = `${dir}-saved`;
    fs.renameSync(kept(dir), saved);
    fs.rmSync(dir, { recursive: true });
    const same = checkOut();
    const other = project("checkout-elsewhere", FILES);
    for (const { dir } of [same, other]) fs.cpSync(saved, kept(dir), { recursive: true });
    const restored = await same.cli("run", "a.ts", "--verbose");
    expect(restored.output).toContain(HIT);
    expect(restored.output).toContain("got 2");
    const elsewhere = await other.cli("run", "a.ts", "--verbose");
    expect(elsewhere.output).not.toContain(HIT);
    expect(elsewhere.output).toContain("got 2");
  });

  it.each(["build", "check"])("does nothing on `%s`, which says so", async (command) => {
    const { cli, dir } = project(command, FILES);
    const { output } = await cli(command, "--cache");
    expect(output).toContain(`--cache has no effect on \`typesugar ${command}\``);
    expect(fs.existsSync(path.join(dir, ".typesugar-cache"))).toBe(false);
    expect(fs.existsSync(path.join(dir, "out/a.js"))).toBe(command === "build");
  });
});

it("of 0.5.0 goes, and nothing else in the folder", () => {
  const { dir, write } = project("indexed", {});
  const [old, foreign] = ["0123456789abcdef.json", "data.json"];
  write(old, "{}");
  write(foreign, "{}");
  const index = (value: unknown) => write("manifest.json", JSON.stringify(value));
  const there = () =>
    fs.readdirSync(dir).filter((f) => ["manifest.json", old, foreign].includes(f));
  index({ name: "a web app", icons: [] });
  new DiskTransformCache(dir);
  expect(there()).toHaveLength(3);
  index({ "/a.ts": { contentHash: "h", cacheKey: "0123456789abcdef", lastAccess: 1 } });
  new DiskTransformCache(dir);
  expect(there()).toEqual([foreign]);
});

it("tells a rebuilt typesugar in a checkout, or a package it depends on, from the one before", () => {
  const { dir, write } = project("checkout-of-typesugar", {});
  const core = path.join(dir, "core");
  fs.mkdirSync(path.join(dir, "dist"));
  fs.mkdirSync(path.join(core, "dist"), { recursive: true });
  fs.mkdirSync(path.join(dir, "node_modules/@typesugar"), { recursive: true });
  fs.symlinkSync(core, path.join(dir, "node_modules/@typesugar/core"));
  write("package.json", JSON.stringify({ dependencies: { "@typesugar/core": "workspace:*" } }));
  write("core/package.json", "{}");
  write("dist/index.js", "1");
  write("core/dist/index.js", "1");
  const first = buildInCheckout(dir);
  expect(first).not.toBe("");
  expect(buildInCheckout(dir)).toBe(first);
  write("core/dist/index.js", "22");
  const second = buildInCheckout(dir);
  expect(second).not.toBe(first);
  write("dist/index.js", "22");
  expect(buildInCheckout(dir)).not.toBe(second);

  const installed = path.join(dir, "node_modules/typesugar");
  fs.mkdirSync(path.join(installed, "dist"), { recursive: true });
  write("node_modules/typesugar/package.json", "{}");
  write("node_modules/typesugar/dist/index.js", "1");
  expect(buildInCheckout(installed)).toBe("");
});
