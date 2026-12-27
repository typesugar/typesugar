/** scripts/build-cached.mjs, on a small workspace whose builds write what they read. */
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const scripts = path.resolve(__dirname, "../scripts");
let home: string;

const write = (checkout: string, file: string, text: string) => {
  const full = path.join(home, checkout, file);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, text);
};
const read = (checkout: string, file: string) =>
  fs.readFileSync(path.join(home, checkout, file), "utf-8");

/** A checkout in which `app` depends on `lib`. A build adds a line to `runs`, which git ignores. */
function checkout(name: string) {
  const build = (from: string) =>
    `const fs = require("fs"); fs.appendFileSync("runs", "x"); fs.mkdirSync("dist", { recursive: true });
     fs.writeFileSync("dist/index.js", ${from});`;
  write(name, ".gitignore", "dist/\nnode_modules/\nruns\n");
  write(name, "package.json", "{}");
  write(name, "node_modules/.pnpm/lock.yaml", "installed");
  write(name, "packages/lib/package.json", '{"name":"lib"}');
  write(name, "packages/lib/src.txt", "one");
  write(name, "packages/lib/build.js", build('fs.readFileSync("src.txt", "utf-8")'));
  write(name, "packages/app/package.json", '{"name":"app","dependencies":{"lib":"workspace:*"}}');
  write(
    name,
    "packages/app/build.js",
    build('"app of " + fs.readFileSync("../lib/dist/index.js", "utf-8")')
  );
  fs.mkdirSync(path.join(home, name, "scripts"));
  for (const file of ["build-cached.mjs", "source-stamp.mjs"])
    fs.copyFileSync(path.join(scripts, file), path.join(home, name, "scripts", file));
  spawnSync("git", ["init", "-q"], { cwd: path.join(home, name) });
}

function build(
  name: string,
  pkg: string,
  env: Record<string, string> = {},
  command = "node build.js"
) {
  const { CI: _ci, ...outer } = process.env;
  return spawnSync(process.execPath, ["../../scripts/build-cached.mjs", command], {
    cwd: path.join(home, name, "packages", pkg),
    env: { ...outer, TYPESUGAR_BUILD_CACHE_DIR: path.join(home, "cache"), ...env },
    encoding: "utf-8",
  });
}
const runs = (name: string, pkg: string) => {
  const file = path.join(home, name, "packages", pkg, "runs");
  return fs.existsSync(file) ? fs.readFileSync(file, "utf-8").length : 0;
};

describe("the build cache that checkouts share", () => {
  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "build-cached-"));
    checkout("a");
    checkout("b");
  });
  afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

  it("a build says which sources it had, also from the cache, but not in CI", () => {
    const oldBuilds = (name: string) =>
      spawnSync(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          'import { oldBuilds } from "./scripts/source-stamp.mjs"; console.log(oldBuilds().join());',
        ],
        { cwd: path.join(home, name), encoding: "utf-8" }
      ).stdout.trim();
    for (const name of ["a", "b"]) {
      write(name, "packages/lib/src/index.ts", "one");
      expect(build(name, "lib").status).toBe(0);
      expect(oldBuilds(name)).toBe("");
      write(name, "packages/lib/src/index.ts", "two");
      expect(oldBuilds(name)).toBe("lib");
    }
    expect(runs("b", "lib")).toBe(0);
    expect(build("a", "lib", { CI: "true" }).status).toBe(0);
    write("a", "packages/lib/src/index.ts", "three");
    expect(oldBuilds("a")).toBe("");
  });

  it("a second checkout with the same files doesn't build", () => {
    for (const name of ["a", "b"])
      for (const pkg of ["lib", "app"]) expect(build(name, pkg).status).toBe(0);
    expect([runs("a", "lib"), runs("a", "app"), runs("b", "lib"), runs("b", "app")]).toEqual([
      1, 1, 0, 0,
    ]);
    expect(read("b", "packages/app/dist/index.js")).toBe("app of one");
  });

  it("builds after a change to the package, tracked by git or not, and to what it depends on", () => {
    build("a", "lib");
    build("a", "app");
    write("a", "packages/lib/new.txt", "");
    build("a", "lib");
    expect(runs("a", "lib")).toBe(2);
    write("a", "packages/lib/src.txt", "two");
    build("a", "lib");
    build("a", "app");
    expect(read("a", "packages/app/dist/index.js")).toBe("app of two");
  });

  it("a dependency's old dist gives another key than its new one", () => {
    build("a", "lib");
    build("a", "app");
    // b's sources are the same, but its lib was built from something else.
    write("b", "packages/lib/dist/index.js", "stale");
    build("b", "app");
    expect(read("b", "packages/app/dist/index.js")).toBe("app of stale");
  });

  it("builds again for another variable, command or lockfile", () => {
    build("a", "lib");
    build("a", "lib", { TYPESUGAR_CONTRACTS_MODE: "none" });
    build("a", "lib", {}, "node ./build.js");
    write("a", "pnpm-lock.yaml", "changed");
    build("a", "lib");
    expect(runs("a", "lib")).toBe(4);
  });

  it("builds when something else is installed, though the root lockfile is the same", () => {
    for (const name of ["a", "b"]) write(name, "pnpm-lock.yaml", "new");
    write("b", "node_modules/.pnpm/lock.yaml", "not installed again yet");
    build("a", "lib");
    build("b", "lib");
    expect(runs("b", "lib")).toBe(1);
  });

  it("doesn't use the cache when what is installed isn't known", () => {
    build("a", "lib");
    fs.rmSync(path.join(home, "b/node_modules"), { recursive: true });
    const { status, stderr } = build("b", "lib");
    expect([status, runs("b", "lib")]).toEqual([0, 1]);
    expect(stderr).toContain("Built without the build cache");
  });

  it("says that the cache can't be written, and the build still succeeds", () => {
    write(".", "file", "");
    const { status, stderr } = build("a", "lib", {
      TYPESUGAR_BUILD_CACHE_DIR: path.join(home, "file/cache"),
    });
    expect([status, read("a", "packages/lib/dist/index.js")]).toEqual([0, "one"]);
    expect(stderr).toMatch(/^The build cache in .* doesn't work: .+\n$/);
  });

  it("removes files that the kept build doesn't have", () => {
    build("a", "lib");
    write("a", "packages/lib/dist/left/over.js", "");
    build("a", "lib");
    expect(fs.readdirSync(path.join(home, "a/packages/lib/dist"))).toEqual(["index.js"]);
  });

  it("keeps neither a failed build nor one whose files changed meanwhile", () => {
    expect(build("a", "lib", {}, "node build.js && exit 3").status).toBe(3);
    build("a", "lib", {}, "node build.js && echo changed > src.txt");
    expect(
      fs.existsSync(path.join(home, "cache")) ? fs.readdirSync(path.join(home, "cache")) : []
    ).toEqual([]);
  });

  it("is off in CI and with TYPESUGAR_BUILD_CACHE=0", () => {
    build("a", "lib");
    build("a", "lib", { CI: "true" });
    build("a", "lib", { TYPESUGAR_BUILD_CACHE: "0" });
    expect(runs("a", "lib")).toBe(3);
  });
});
