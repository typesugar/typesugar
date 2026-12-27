/** A test must not run on a package's old build (scripts/source-stamp.mjs, scripts/stop-on-old-build.mjs). */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawnSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { sourceStamp } from "../scripts/source-stamp.mjs";

let root: string;
const write = (name: string, text: string): string => {
  const file = path.join(root, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
};

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "typesugar-old-build-"));
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe("the stamp of a package's sources", () => {
  let source: string;
  const stamp = () => sourceStamp(path.join(root, "packages/a"));
  beforeEach(() => {
    write("packages/a/tsup.config.ts", "export default {};\n");
    source = write("packages/a/src/index.ts", "export const a = 1;\n");
  });

  it("changes with their text, their names and the build's settings", () => {
    const stamps = [stamp()];
    write("packages/a/src/index.ts", "export const a = 2;\n");
    stamps.push(stamp());
    fs.renameSync(source, path.join(root, "packages/a/src/other.ts"));
    stamps.push(stamp());
    write("packages/a/tsup.config.ts", "export default { dts: true };\n");
    stamps.push(stamp());
    expect(new Set(stamps).size).toBe(4);
  });

  it("stays when only a file's time or a test changes", () => {
    const before = stamp();
    fs.utimesSync(source, new Date(0), new Date(0));
    write("packages/a/src/index.test.ts", "");
    write("packages/a/src/__tests__/helper.ts", "");
    expect(stamp()).toBe(before);
  });
});

describe("a process that loads an old build", () => {
  const hook = path.resolve(__dirname, "../scripts/stop-on-old-build.mjs");
  const run = (code: string) =>
    spawnSync(process.execPath, ["--import", hook, "--input-type=module", "-e", code], {
      cwd: root,
      encoding: "utf-8",
      env: { ...process.env, OLD_BUILDS: "a" },
    });
  beforeEach(() => {
    write("packages/a/dist/index.mjs", "console.log('a ran');\n");
    write("packages/a/dist/index.cjs", "console.log('a ran');\n");
    write("packages/b/dist/index.mjs", "console.log('b ran');\n");
  });

  it.each([
    ["import", `await import("./packages/a/dist/index.mjs");`],
    [
      "require",
      `import { createRequire } from "node:module"; createRequire(process.cwd() + "/x.js")("./packages/a/dist/index.cjs");`,
    ],
  ])("stops, with %s", (_, code) => {
    const { status, stdout, stderr } = run(code);
    expect(stderr).toContain("The build of packages/a is older than its source: run `pnpm build`");
    expect(stdout).toBe("");
    expect(status).not.toBe(0);
  });

  it("loads the other packages", () => {
    expect(run(`await import("./packages/b/dist/index.mjs");`).stdout).toBe("b ran\n");
  });
});
