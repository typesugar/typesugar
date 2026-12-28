/**
 * `typesugar watch` reports in every cycle what `typesugar check` would report
 * then: a macro's error stays until it is fixed, in its own file or in another,
 * and goes when it is. Agents and people read "Found 0 errors" as done.
 *
 * Each step edits a small project and compares the last cycle with a `check`
 * that starts afresh. Here under each way of emitting; the other
 * `cli-watch-errors-*` files have the rest, split so that CI can run them side by side.
 *
 * Build first: `pnpm --filter @typesugar/transformer build`.
 */

import { afterEach, describe, expect, it } from "vitest";
import * as fs from "fs";
import * as path from "path";
import { hasBuild } from "./cli-project.js";
import {
  CALL,
  FILES,
  IMPURE,
  type Mode,
  NAME,
  at,
  begin,
  check,
  cleanUp,
  codes,
  dir,
  editsAreReported,
  startWatch,
  write,
} from "./watched-project.js";

const MODES: Mode[] = [
  ["that emits", {}, []],
  ["with isolatedModules", { isolatedModules: true }, []],
  ["with noEmit", { noEmit: true }, []],
  ["with emitDeclarationOnly", { declaration: true, emitDeclarationOnly: true }, []],
  ["with noEmitOnError", { noEmitOnError: true }, []],
  ["with incremental", { incremental: true, tsBuildInfoFile: "info.json" }, []],
  ["with --check=expanded", {}, ["--check=expanded"]],
  ["with --check=expanded and noEmitOnError", { noEmitOnError: true }, ["--check=expanded"]],
];

describe.runIf(hasBuild)("typesugar watch reports what check would", () => {
  afterEach(cleanUp);

  it("after files are gone or back, when the system says nothing of their folder", async () => {
    begin({ noEmit: true });
    // macOS can lose that, for a folder that is watched while the watchers of others begin or stop.
    const silent = path.join(dir, "silent.cjs");
    const text = `const fs = require("node:fs"), { watch } = fs;
fs.watch = (at, options, ...rest) =>
  fs.statSync(at).isDirectory() ? watch(at, options, () => {}) : watch(at, options, ...rest);`;
    fs.writeFileSync(silent, text);
    const watch = startWatch([], ["--require", silent]);
    expect(codes(await watch.settled())).toEqual([CALL, IMPURE, NAME]);
    fs.renameSync(at("call.ts"), at("again.ts"));
    expect(codes(await watch.settled())).toEqual(["again.ts TS9901", IMPURE, NAME]);
    fs.rmSync(at("again.ts"));
    fs.rmSync(at("name.ts"));
    expect(codes(await watch.settled())).toEqual([IMPURE]);
    write("name.ts", FILES["name.ts"]);
    expect(codes(await watch.settled())).toEqual([IMPURE, NAME]);
  }, 120_000);

  it.each(MODES)("in a project %s", editsAreReported, 180_000);

  it.each([true, false])(
    "in a process that goes on from a .tsbuildinfo (contracts proved: %s)",
    async (proved) => {
      begin({ incremental: true, tsBuildInfoFile: "info.json" }, { proveAtCompileTime: proved });
      for (const _ of [1, 2]) {
        const watch = startWatch();
        const report = await watch.settled();
        expect(codes(report)).toEqual(expect.arrayContaining([IMPURE, NAME]));
        expect(report).toEqual(await check());
        await watch.stop();
      }
    },
    60_000
  );
});
