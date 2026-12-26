/**
 * What `typesugar check` prints is whole when it goes into a pipe that is read slowly, and is longer
 * than the pipe takes at once: `process.exit` doesn't wait for a write that isn't done, which is
 * how Node writes to a pipe on macOS and Windows.
 *
 * Spawns the BUILT CLI (`pnpm --filter @typesugar/transformer build`).
 */

import { describe, it, expect } from "vitest";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { CLI_TIMEOUT, cliPath, cliProjects, found, hasBuild } from "./cli-project.js";

const ERRORS = 3000;

describe.skipIf(!hasBuild)("a long output in a pipe", { timeout: CLI_TIMEOUT }, () => {
  it("has every error, and their number at the end", async () => {
    const lines = Array.from({ length: ERRORS }, (_, i) => `export const a${i}: string = ${i};\n`);
    const { dir } = cliProjects()("long", { "main.ts": lines.join("") });
    const stdio = ["ignore", "ignore", "pipe"] as const;
    const child = spawn(process.execPath, [cliPath, "check"], { cwd: dir, stdio: [...stdio] });
    const errors = child.stderr!;
    const ended = once(child, "close");
    // The rest waits for a reader, or is lost if the process ends without one.
    await once(errors, "readable");
    await new Promise((resolve) => setTimeout(resolve, 1000));
    let output = "";
    errors.setEncoding("utf-8").on("data", (text) => (output += text));
    await ended;
    expect(found(output)).toHaveLength(ERRORS);
    expect(output).toContain(`Found ${ERRORS} errors`);
  });
});
