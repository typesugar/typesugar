/**
 * An import that a macro's output needs is in the text that the expanded check reads, and so is the
 * macro's call as written, which has no use for it. With `noUnusedLocals` that isn't an error.
 *
 * Build first: `pnpm --filter @typesugar/transformer build`.
 */

import { describe, it, expect } from "vitest";
import * as path from "node:path";
import * as ts from "typescript";
import { createPipeline } from "../src/pipeline.js";
import { CLI_TIMEOUT, cliProjects, hasBuild } from "./cli-project.js";

describe.skipIf(!hasBuild)("an import that a macro added", { timeout: CLI_TIMEOUT }, () => {
  const { cli, dir } = cliProjects()(
    "added",
    {
      "main.ts": `import "typesugar/required";
import { assert, is } from "@typesugar/validate";
export const toUser = assert<{ name: string }>();
`,
    },
    { options: { noUnusedLocals: true } }
  );
  const ownUnused = ["'is' is declared but its value is never read."];

  it("is not an unused one for `check --check=expanded`, and one of the user's own is", async () => {
    const { output } = await cli("check", "--check=expanded");
    expect([...output.matchAll(/error TS\d+: (.*)/g)].map((m) => m[1])).toEqual(ownUnused);
  });

  it("nor for the strict check of a bundler plugin", () => {
    const errors = createPipeline(path.join(dir, "tsconfig.json"), {
      strict: true,
    }).strictTypecheck();
    expect(errors.map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n"))).toEqual(
      ownUnused
    );
  });
});
