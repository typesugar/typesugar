/** `run` keeps transformed files for the next `run`. No other command does. */

import { describe, expect, it } from "vitest";
import nodeFs, * as fs from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { spawn } from "node:child_process";
import * as path from "node:path";
import { DiskTransformCache } from "../src/cache.js";
import { buildInCheckout, computeCacheConfigKey } from "../src/result-record.js";
import { CLI_TIMEOUT, cliPath, cliProjects, hasBuild } from "./cli-project.js";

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
    expect(fs.readFileSync(path.join(dir, ".typesugar-cache/.gitignore"), "utf-8")).toBe("*\n");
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

  it("is of one TypeScript: 6, or the 7 that the project has", async () => {
    const { cli, dir } = project("typescript", FILES);
    const run = async () => (await cli("run", "a.ts", "--verbose")).output.includes(HIT);
    await run();
    expect(await run()).toBe(true);

    // Put there without a package manager, whose list of what is installed would show it.
    const seven = createRequire(import.meta.url).resolve("typescript-7/package.json");
    const manifest = JSON.parse(fs.readFileSync(seven, "utf-8"));
    const own = path.join(dir, "node_modules/typescript");
    const platform = `@typescript/typescript-${process.platform}-${process.arch}`;
    const real = path.dirname(createRequire(seven).resolve(`${platform}/package.json`));
    fs.mkdirSync(own, { recursive: true });
    fs.mkdirSync(path.join(dir, "node_modules/@typescript"));
    fs.symlinkSync(real, path.join(dir, "node_modules", platform), "junction");
    for (const version of ["7.1.90", "7.1.91"]) {
      fs.writeFileSync(path.join(own, "package.json"), JSON.stringify({ ...manifest, version }));
      expect(await run(), version).toBe(false);
      expect(await run(), version).toBe(true);
    }
  });

  it("is where --cache says", async () => {
    const { cli, dir } = project("elsewhere", FILES);
    await cli("run", "a.ts", "--cache", "mine");
    expect(fs.existsSync(kept(dir))).toBe(false);
    const { output } = await cli("run", "a.ts", "--cache", "mine", "--verbose");
    expect(output).toContain(HIT);
  });

  it("is out of git again after CI restored only the entries", async () => {
    const { cli, dir } = project("restored", { "src.ts": FILES["a.ts"] });
    fs.mkdirSync(path.join(dir, "src"));
    fs.renameSync(path.join(dir, "src.ts"), path.join(dir, "src/a.ts"));
    await cli("run", "src/a.ts");
    const ignore = path.join(dir, ".typesugar-cache/.gitignore");
    fs.rmSync(ignore);
    expect((await cli("run", "src/a.ts", "--verbose")).output).toContain(HIT);
    expect(fs.existsSync(ignore)).toBe(true);
  });

  it("is replaced where it is damaged", async () => {
    const { cli, dir } = project("damaged", FILES);
    await cli("run", "a.ts");
    for (const name of fs.readdirSync(kept(dir))) {
      const file = path.join(kept(dir), name);
      const [, json] = fs.readFileSync(file, "utf-8").split("\n");
      fs.writeFileSync(file, `0123456789abcdef\n${json.replace(/"(imports|libraries)"/g, '"x"')}`);
    }
    const again = (await cli("run", "a.ts", "--verbose")).output;
    expect(again).toContain("got 2");
    expect(again).not.toContain(HIT);
    expect((await cli("run", "a.ts", "--verbose")).output).toContain(HIT);
  });

  it("has room for one script that runs several times at once", async () => {
    const { cli, dir } = project("same", FILES);
    const runs = await Promise.all([1, 2, 3].map(() => cli("run", "a.ts")));
    for (const { output } of runs) expect(output).toBe("got 2\n");
    // Nothing is left beside the source, and no bundle.
    expect(fs.readdirSync(dir).filter((f) => f.startsWith(".typesugar"))).toEqual([
      ".typesugar-cache",
    ]);
    expect(fs.readdirSync(path.join(dir, ".typesugar-cache")).sort()).toEqual([
      ".gitignore",
      "transforms",
    ]);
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
    for (const { dir } of [same, other]) {
      fs.cpSync(saved, kept(dir), { recursive: true });
      // A checkout gives every file a new time.
      fs.utimesSync(path.join(dir, "a.ts"), new Date(0), new Date(0));
    }
    const restored = await same.cli("run", "a.ts", "--verbose");
    expect(restored.output).toContain(HIT);
    expect(restored.output).toContain("got 2");
    const elsewhere = await other.cli("run", "a.ts", "--verbose");
    expect(elsewhere.output).not.toContain(HIT);
    expect(elsewhere.output).toContain("got 2");
  });

  it.skipIf(process.platform === "win32").each(["SIGINT", "SIGTERM"] as const)(
    "leaves no bundle after %s",
    async (signal) => {
      const { dir } = project(signal, {
        "a.ts": `import "typesugar/required";\nconsole.log("up");\nsetInterval(() => {}, 1000);\n`,
      });
      // A group of its own, which the signal goes to as from a terminal.
      const child = spawn(process.execPath, [cliPath, "run", "a.ts"], { cwd: dir, detached: true });
      const ended = new Promise((resolve) => child.on("close", (_, by) => resolve(by)));
      await new Promise((resolve) => child.stdout.once("data", resolve));
      const bundles = () =>
        fs.readdirSync(path.join(dir, ".typesugar-cache")).filter((f) => f.startsWith("run-"));
      expect(bundles()).toHaveLength(1);
      process.kill(-child.pid!, signal);
      expect(await ended).toBe(signal);
      expect(bundles()).toEqual([]);
    }
  );

  it("isn't needed: a run goes on where it can't be written", async () => {
    const { cli, dir, write } = project("unwritable", FILES);
    write("file", "");
    // `file` is no folder, so nothing can be made in it, whoever runs this.
    const { output } = await cli("run", "a.ts", "--cache", "file/cache", "--verbose");
    expect(output).toContain("got 2");
    expect(output).toContain("0 writes");
    if (process.platform === "win32" || process.getuid?.() === 0) return;
    const folder = path.join(dir, "read-only");
    fs.mkdirSync(folder, { mode: 0o555 });
    expect((await cli("run", "a.ts", "--cache", "read-only")).output).toContain("got 2");
    expect(fs.readdirSync(folder)).toEqual([]);
  });

  it.each(["build", "check"])("does nothing on `%s`, which says so", async (command) => {
    const { cli, dir } = project(command, FILES);
    const { output } = await cli(command, "--cache");
    expect(output).toContain(`--cache has no effect on \`typesugar ${command}\``);
    expect(fs.existsSync(path.join(dir, ".typesugar-cache"))).toBe(false);
    expect(fs.existsSync(path.join(dir, "out/a.js"))).toBe(command === "build");
  });
});

const made = {
  code: "code",
  sourceMap: null,
  record: {
    contentHash: "h",
    key: "k",
    dependencies: {},
    imports: [],
    forAll: "",
    installed: "",
    answers: [],
    notCacheable: [],
  },
};
const now = {
  key: "k",
  hashOf: () => undefined,
  leadsTo: () => null,
  project: () => ({ forAll: "", installed: "", texts: "" }),
  answer: () => "",
};

it("keeps no part of an entry when the disk is full", () => {
  const { dir } = project("full", {});
  const cache = new DiskTransformCache(path.join(dir, "cache"));
  cache.set("/a.ts", made);
  const { writeFileSync } = nodeFs;
  nodeFs.writeFileSync = ((file: string, text: string) => {
    writeFileSync(file, text.slice(0, 5));
    throw Object.assign(new Error("no space left on device"), { code: "ENOSPC" });
  }) as typeof writeFileSync;
  syncBuiltinESMExports();
  try {
    cache.set("/a.ts", { ...made, code: "new" });
    cache.set("/b.ts", made);
  } finally {
    nodeFs.writeFileSync = writeFileSync;
    syncBuiltinESMExports();
  }
  expect(cache.stats.writes).toBe(1);
  expect(cache.get("/a.ts", "h", now)?.code).toBe("code");
  expect(cache.get("/b.ts", "h", now)).toBeUndefined();
  expect(fs.readdirSync(path.join(dir, "cache"))).toHaveLength(2); // `.gitignore` too
});

it("keeps a folder out of git that has only entries, and leaves the user's own alone", () => {
  const { dir } = project("ignored", {});
  const isIgnored = (name: string, holds: string[]) => {
    const folder = path.join(dir, name);
    fs.mkdirSync(folder);
    for (const file of holds) fs.writeFileSync(path.join(folder, file), "");
    new DiskTransformCache(folder).set("/a.ts", made);
    return fs.existsSync(path.join(folder, ".gitignore"));
  };
  expect(isIgnored("empty", [])).toBe(true);
  expect(isIgnored("entries", ["0123456789abcdef.entry", "files.entry"])).toBe(true);
  expect(isIgnored("own", ["data.json"])).toBe(false);
});

it("drops an entry that no run has used for 30 days, and no file that isn't its own", () => {
  const { dir } = project("unused", {});
  const folder = path.join(dir, "cache");
  const cache = new DiskTransformCache(folder);
  cache.set("/used.ts", made);
  cache.set("/gone.ts", made);
  const killed = "0123456789abcdef.entry.42.tmp";
  for (const name of ["data.json", killed]) fs.writeFileSync(path.join(folder, name), "{}");
  const old = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000);
  for (const name of fs.readdirSync(folder)) fs.utimesSync(path.join(folder, name), old, old);

  const next = new DiskTransformCache(folder);
  expect(next.get("/used.ts", "h", now)).toBeDefined();
  next.removeUnused();
  expect(fs.readdirSync(folder)).toHaveLength(5); // Nothing was written.
  next.set("/new.ts", made);
  next.removeUnused();
  expect(next.get("/used.ts", "h", now)).toBeDefined();
  expect(next.get("/new.ts", "h", now)).toBeDefined();
  expect(next.get("/gone.ts", "h", now)).toBeUndefined();
  const left = fs.readdirSync(folder);
  expect(left).toHaveLength(4);
  expect(left).toEqual(expect.arrayContaining([".gitignore", "data.json"]));
});

it("is of one platform and one version of Node", () => {
  const key = () => computeCacheConfigKey({});
  const here = key();
  for (const [name, other] of [
    ["platform", "other"],
    ["arch", "other"],
    ["version", "v0.0.1"],
  ] as const) {
    const real = Object.getOwnPropertyDescriptor(process, name)!;
    Object.defineProperty(process, name, { ...real, value: other });
    try {
      expect(key(), name).not.toBe(here);
    } finally {
      Object.defineProperty(process, name, real);
    }
  }
  expect(key()).toBe(here);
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
