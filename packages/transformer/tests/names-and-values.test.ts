/**
 * What the transformer decides from the text of a file, before it asks the checker, against what
 * the values and types there really are. `project-checker.test.ts` compares the same files with
 * TypeScript 7.1's checker.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { CLI_TIMEOUT, cliProjects, hasBuild } from "./cli-project.js";

const project = cliProjects();
const folder = path.join(__dirname, "fixtures/names");
const texts = Object.fromEntries(
  fs.readdirSync(folder).map((name) => [name, fs.readFileSync(path.join(folder, name), "utf-8")])
);

describe.skipIf(!hasBuild)("a name and the value it has", { timeout: CLI_TIMEOUT }, () => {
  it("is expanded where a macro is reached through any value, and copied where an instance is", async () => {
    const options = { module: "ESNext", moduleResolution: "Bundler" };
    const { cli, dir } = project("names", texts, { options });
    const { output } = await cli("build");
    const read = (file: string) => fs.readFileSync(path.join(dir, file), "utf-8");

    const modules = read("out/modules.js");
    expect(modules.match(/\b42\b/g)).toHaveLength(7);
    expect(modules.match(/comptime\(/g)).toHaveLength(1);

    const instances = read("out/instances.js");
    expect(instances).not.toMatch(/= twice\(/);

    // The value beside `import type { Rng }`, not the type: its method is an extension's, and one
    // that it doesn't have is an error.
    expect(output).toMatch(/type-import\.ts.*'nosuch'/);
    expect(output.match(/: error TS/g)).toHaveLength(1);
    expect(read("out/type-import.js")).toContain("toArray(Rng)");
  });
});
