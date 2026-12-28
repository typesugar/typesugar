/** As cli-watch-errors.test.ts, with TypeScript 7.1 in the project or answering the macros. */

import { afterEach, describe, expect, it } from "vitest";
import * as fs from "fs";
import { hasBuild } from "./cli-project.js";
import {
  GUARD,
  IMPURE,
  type Mode,
  NAME,
  at,
  begin,
  check,
  cleanUp,
  codes,
  editsAreReported,
  outputs,
  startWatch,
  write,
} from "./watched-project.js";

const MODES: Mode[] = [
  ["with TypeScript 7.1", { declaration: true }, [], { with7: true }],
  ["with TypeScript 7.1 and noEmit", { noEmit: true }, [], { with7: true }],
  ["with TypeScript 7.1 and noEmitOnError", { noEmitOnError: true }, [], { with7: true }],
  ["whose macros ask TypeScript 7.1", { declaration: true, types: ["node"] }, [], { asks7: true }],
  ["whose macros ask TypeScript 7.1, with noEmit", { noEmit: true }, [], { asks7: true }],
  [
    "whose macros ask TypeScript 7.1, going on from a .tsbuildinfo",
    { incremental: true, tsBuildInfoFile: "info.json" },
    [],
    { asks7: true },
  ],
];

describe.runIf(hasBuild)("typesugar watch reports what check would", () => {
  afterEach(cleanUp);

  it.each(MODES)("in a project %s", editsAreReported, 180_000);

  /** What an edit can change in files that it isn't in: the answers kept for those have to go. */
  it.each([{ with7: true as const }, { asks7: true as const }])(
    "after edits that other files see: %j",
    async (typescript) => {
      begin({ noEmit: true, lib: ["ES2022"] }, { ...typescript, files: {} });
      const app = `${GUARD}import { summon, type Eq } from "typesugar";
import type { Shape } from "./shape";
export const same = summon<Eq<Shape>>();
`;
      const shape = `${GUARD}import type { Eq } from "typesugar";\n/** @derive(Eq) */\nexport interface Shape { x: number }\n`;
      write("app.ts", app);
      write("alone.ts", `export const when = new Date(0).stamp;\nexport const all = [1].newest;\n`);
      fs.mkdirSync(at("shape"));
      write("shape/index.ts", shape);
      const watch = startWatch();
      const STAMP = "alone.ts TS2339";
      await watch.expect([STAMP, STAMP]);

      // A script's globals, and those that a module adds.
      write("script.ts", "interface Date { stamp: number }\n");
      await watch.expect(["alone.ts TS2339"]);
      write("adds.ts", "export {};\ndeclare global { interface Array<T> { newest: T } }\n");
      await watch.expect([]);
      write("script.ts", "interface Date { stamp: number; stamp: string }\n");
      await watch.expect(["script.ts TS2300", "script.ts TS2300", "script.ts TS2717"]);
      fs.rmSync(at("script.ts"));
      await watch.expect([STAMP]);

      // `./shape` leads to another file, whose type has no instance.
      write("shape.ts", `export interface Shape { f: () => void; g: symbol }\n`);
      await watch.expect([STAMP, "app.ts TS9001"]);
      fs.rmSync(at("shape.ts"));
      await watch.expect([STAMP]);
      // The instance goes, and comes back.
      write("shape/index.ts", "export interface Shape { x: RegExp }\n");
      await watch.expect([STAMP, "app.ts TS9001"]);
      write("shape/index.ts", shape);
      await watch.expect([STAMP]);

      // Syntax that needs a global type the project's `lib` doesn't have.
      write("uses.ts", "export {};\n");
      await watch.expect([STAMP]);
      write(
        "uses.ts",
        "export function f(x: { [Symbol.dispose](): void }) { using é = x; return é; }\n"
      );
      await watch.expect(["TS2318", STAMP, "uses.ts TS2550"]);
    },
    90_000
  );

  it("only that TypeScript 7.1 couldn't answer a macro, and writes nothing, until an edit mends it", async () => {
    begin({}, { asks7: true });
    const spread = (result: string) => `${GUARD}import "@typesugar/contracts/syntax";
export function all(x: Set<number>): Set<number> {
  ensures: { [...${result}].every((v) => v > 0); }
  return x;
}
`;
    write("spread.ts", spread("result"));
    const watch = startWatch();
    expect(await watch.settled()).toEqual({ found: ["TS9706"], errors: 1 });
    expect(outputs()).toEqual({});
    // Nor after an edit elsewhere: what the macro made without its answer isn't right by then.
    write("plain.ts", "export const plain = 2;\n");
    expect(await watch.settled()).toEqual({ found: ["TS9706"], errors: 1 });
    expect(outputs()).toEqual({});

    write("spread.ts", spread("(result as Set<number>)"));
    const mended = await watch.settled();
    expect(codes(mended)).toEqual(expect.arrayContaining([IMPURE, NAME]));
    expect(mended).toEqual(await check());
    expect(Object.keys(outputs())).toContain("spread.js");
  }, 60_000);
});
