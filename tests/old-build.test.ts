/** A test must not run on a package's old build (scripts/source-stamp.mjs, scripts/stop-on-old-build.mjs). */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawnSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { oldBuilds, sourceStamp, writeStamp } from "../scripts/source-stamp.mjs";

let root: string;
const at = (name: string) => path.join(root, "packages", name);
const write = (name: string, text: string): void => {
  fs.mkdirSync(path.dirname(at(name)), { recursive: true });
  fs.writeFileSync(at(name), text);
};
const old = () => oldBuilds(root).map((dir: string) => path.basename(dir));

/** Packages `a` and `b`, both built. */
beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "typesugar-old-build-")));
  spawnSync("git", ["init", "-q"], { cwd: root });
  fs.writeFileSync(path.join(root, ".gitignore"), "dist/\n.DS_Store\n");
  for (const name of ["a", "b"]) {
    write(`${name}/tsup.config.ts`, "export default {};\n");
    write(`${name}/src/index.ts`, "export const x = 1;\n");
    write(`${name}/dist/index.mjs`, `console.log("${name} ran");\n`);
    write(`${name}/dist/index.cjs`, `console.log("${name} ran");\n`);
    writeStamp(at(name), sourceStamp(at(name)));
  }
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe("a build is old", () => {
  it.each([
    ["the text of a source", () => write("a/src/index.ts", "export const x = 2;\n")],
    ["a source's name", () => fs.renameSync(at("a/src/index.ts"), at("a/src/other.ts"))],
    ["the build's settings", () => write("a/tsup.config.ts", "export default { dts: true };\n")],
  ])("after a change of %s, until that is undone", (_, change) => {
    expect(old()).toEqual([]);
    const text = fs.readFileSync(at("a/src/index.ts"), "utf-8");
    change();
    expect(old()).toEqual(["a"]);
    fs.rmSync(at("a/src/other.ts"), { force: true });
    write("a/src/index.ts", text);
    write("a/tsup.config.ts", "export default {};\n");
    expect(old()).toEqual([]);
  });

  it("not after a change of a file's time, a test or a file that git ignores", () => {
    fs.utimesSync(at("a/src/index.ts"), new Date(0), new Date(0));
    write("a/src/index.test.ts", "");
    write("a/src/__tests__/helper.ts", "");
    write("a/src/.DS_Store", "");
    expect(old()).toEqual([]);
  });

  it("not when it says nothing of its sources, as after a build that tsup watches", () => {
    write("a/src/index.ts", "export const x = 2;\n");
    fs.rmSync(at("a/dist/source-stamp"));
    expect(old()).toEqual([]);
  });
});

describe("a process that loads an old build", () => {
  const hook = path.resolve(__dirname, "../scripts/stop-on-old-build.mjs");
  const run = (code: string) =>
    spawnSync(process.execPath, ["--import", hook, "--input-type=module", "-e", code], {
      cwd: root,
      encoding: "utf-8",
      env: { ...process.env, OLD_BUILDS: at("a") },
    });
  const importOf = (name: string) => `await import("./packages/${name}/dist/index.mjs");`;
  beforeEach(() => write("a/src/index.ts", "export const x = 2;\n"));

  it.each([
    ["import", importOf("a")],
    [
      "require",
      `import { createRequire } from "node:module";
       createRequire(process.cwd() + "/x.js")("./packages/a/dist/index.cjs");`,
    ],
  ])("stops, with %s", (_, code) => {
    const { status, stdout, stderr } = run(code);
    expect(stderr).toContain("The build of packages/a is older than its source: run `pnpm build`");
    expect(stdout).toBe("");
    expect(status).not.toBe(0);
  });

  it("loads the other packages", () => {
    expect(run(importOf("b")).stdout).toBe("b ran\n");
  });

  it("goes on when the package was built meanwhile", () => {
    writeStamp(at("a"), sourceStamp(at("a")));
    expect(run(importOf("a")).stdout).toBe("a ran\n");
  });
});
