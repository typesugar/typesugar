/** `--cache` keeps transformed files for the next `run`. The commands that check the program don't use it. */

import { describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import { CLI_TIMEOUT, cliProjects, hasBuild } from "./cli-project.js";

const project = cliProjects();
const FILES = {
  "a.ts": `import "typesugar/required";
import { comptime } from "typesugar";
console.log("got", comptime(() => 1 + 1));
`,
};

describe.runIf(hasBuild).concurrent("--cache", { timeout: CLI_TIMEOUT }, () => {
  it("is read by the next `run`", async () => {
    const { cli } = project("run", FILES);
    const run = async () => (await cli("run", "a.ts", "--cache", "--verbose")).output;
    const [first, second] = [await run(), await run()];
    expect(first).not.toContain("Disk cache hit");
    expect(second).toContain("Disk cache hit");
    for (const output of [first, second]) expect(output).toContain("got 2");
  });

  it.each(["build", "check"])("does nothing on `%s`, which says so", async (command) => {
    const { cli, dir } = project(command, FILES);
    const { output } = await cli(command, "--cache");
    expect(output).toContain(`--cache has no effect on \`typesugar ${command}\``);
    expect(fs.existsSync(path.join(dir, ".typesugar-cache"))).toBe(false);
    expect(fs.existsSync(path.join(dir, "out/a.js"))).toBe(command === "build");
  });
});
