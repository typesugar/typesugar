/**
 * `"module": "commonjs"` under bundler resolution, its default: TypeScript reads a package's
 * `require` types, so typesugar has to look there too for what an erased method becomes.
 */
import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { CLI_TIMEOUT, cliProjects, hasBuild } from "./cli-project.js";

const project = cliProjects();

describe.skipIf(!hasBuild)("a CommonJS project outside node16", () => {
  it(
    "erases the methods of an @opaque type from a package with import and require types",
    async () => {
      const { cli, dir, write } = project(
        "commonjs",
        {
          "a.ts": `import "typesugar/required";
import { None, Some, type Option } from "@typesugar/fp";
const next = (o: Option<number>) => o.map((v) => v + 1).getOrElse(() => 0);
console.log(next(Some(1)), next(None));
`,
        },
        { options: { module: "commonjs" } }
      );
      write("package.json", "{}");
      const { output } = await cli("build");
      expect(output).not.toContain("error");
      const built = path.join(dir, "out", "a.js");
      expect(fs.readFileSync(built, "utf8")).toContain("require(");
      expect(execFileSync(process.execPath, [built], { encoding: "utf8" })).toBe("2 0\n");
    },
    CLI_TIMEOUT
  );
});
