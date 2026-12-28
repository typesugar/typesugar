/** As cli-watch-errors.test.ts, after edits that change what a macro or a label means elsewhere. */

import { afterEach, describe, expect, it } from "vitest";
import * as fs from "fs";
import * as path from "path";
import { hasBuild } from "./cli-project.js";
import {
  GUARD,
  type Report,
  begin,
  check,
  cleanUp,
  codes,
  dir,
  startWatch,
  write,
} from "./watched-project.js";

/** A macro package in the project's folder, for a label `ten` whose block is worth 10. */
function writeLabelPackage(name: string): void {
  const folder = path.join(dir, name);
  fs.mkdirSync(folder);
  const macros = { macros: "./macros.cjs" };
  const texts = {
    "package.json": JSON.stringify({ name, types: "./index.d.ts", typesugar: macros }),
    "index.d.ts": `/** @syntax-labels ten */
export declare const marker: true;
export declare const ten: 1;
`,
    "macros.cjs": `const expandExpression = ({ factory }) => factory.createNumericLiteral(10);
exports.__typesugar_macros__ = [{ kind: "labeled-block", name: "ten", module: "${name}", label: "ten", syntaxModule: "${name}", description: "", expandExpression }];
`,
  };
  for (const [file, text] of Object.entries(texts)) fs.writeFileSync(path.join(folder, file), text);
}

describe.runIf(hasBuild)("typesugar watch reports what check would", () => {
  afterEach(cleanUp);

  it.each([{}, { with7: true as const }, { asks7: true as const }])(
    "after an edit behind a module that only an @impl tag names: %j",
    async (typescript) => {
      begin({}, { ...typescript, files: {} });
      const base = (
        more: string
      ): string => `${GUARD}import type { Kind } from "@typesugar/type-system";
/** @typeclass */
export interface Base<F> {
  of<A>(a: A): Kind<F, A>;${more}
}
`;
      write("base.ts", base(""));
      write(
        "boxes.ts",
        `${GUARD}import type { Base } from "./base.js";
/** @typeclass */
export interface Boxes<F> extends Base<F> {}
`
      );
      write(
        "arrays.ts",
        `${GUARD}/** @impl import("./boxes.js").Boxes<Array> */
export const arrays = { of: <A>(a: A): A[] => [a] };
`
      );
      const watch = startWatch();
      await watch.expect([]);
      write("base.ts", base("\n  size<A>(xs: Kind<F, A>): number;"));
      await watch.expect(["arrays.ts TS1360"]);
      write("base.ts", base(""));
      await watch.expect([]);
    },
    60_000
  );

  // What was found in a module's exports is kept while neither it nor what it sees changes.
  it("after edits beside and in a module with an instance", async () => {
    begin({}, { asks7: true, files: {} });
    write(
      "show.ts",
      `${GUARD}/** @typeclass */\nexport interface Show<A> { show(a: A): string }\n`
    );
    const shapes = (tag: string): string => `${GUARD}import type { Show } from "./show.js";
export interface Dot { x: number }
export const origin: Dot = { x: 0 };
/** ${tag} */
export const showDot = { show: (d: Dot): string => String(d.x) };
`;
    write("shapes.ts", shapes("@impl Show<Dot>"));
    const use = (more: string): string => `${GUARD}import { summon } from "typesugar";
import type { Show } from "./show.js";
import { origin, showDot, type Dot } from "./shapes.js";
export const text = summon<Show<Dot>>().show(origin);
export const other = showDot;${more}
`;
    write("use.ts", use(""));
    const watch = startWatch();
    await watch.expect([]);
    write("use.ts", use("\nexport const one = 1;"));
    await watch.expect([]);
    write("shapes.ts", shapes("Shows a dot."));
    await watch.expect(["use.ts TS9001"]);
    write("use.ts", use(""));
    await watch.expect(["use.ts TS9001"]);
    write("shapes.ts", shapes("@impl Show<Dot>"));
    await watch.expect([]);
  }, 60_000);

  // Which files have such a call is kept while nothing they see changes.
  it("after edits that decide whether a method left in the expansion is an extension's", async () => {
    begin({}, { asks7: true, files: {} });
    const kind = (type: string): string => `export const kind: ${type} = null!;\n`;
    write("kind.ts", kind("{ told(): string }"));
    write(
      "told.ts",
      `declare global { interface String { told(): string } }
/** @extension */
export function told(self: string): string { return self; }
`
    );
    write(
      "use.ts",
      `${GUARD}import "@typesugar/std/syntax/do";
import { kind } from "./kind.js";
import { told } from "./told.js";
const list = seq: { a << [kind] } yield: { a };
export const texts = list.map((a) => a.told());
export const text = told("a");
`
    );
    write("beside.ts", "export const beside = 1;\n");
    const watch = startWatch();
    await watch.expect([]);
    write("beside.ts", "export const beside = 2;\n");
    await watch.expect([]);
    write("kind.ts", kind("string"));
    await watch.expect(["use.ts TS2339"]);
    write("beside.ts", "export const beside = 3;\n");
    await watch.expect(["use.ts TS2339"]);
    write("kind.ts", kind("{ told(): string }"));
    await watch.expect([]);
  }, 60_000);

  // The contracts package stays loaded, and only a name that some macro has would say so.
  it("after an edit that drops the import of a macro an inlined method uses", async () => {
    begin({}, { files: {} });
    const rest = `/** @typeclass */
interface Add<A> {
  add(a: A, b: A): A;
}
class Money {
  constructor(readonly cents: number) {}
}
/** @impl Add<Money> */
const addMoney: Add<Money> = {
  add: (a, b) => {
    requires(b.cents > 0, "nothing to add");
    return new Money(a.cents + b.cents);
  },
};
export const total = (a: Money, b: Money) => addMoney.add(a, b);
`;
    write("money.ts", `${GUARD}import { requires } from "@typesugar/contracts";\n${rest}`);
    const watch = startWatch();
    expect(codes(await watch.settled())).toEqual([]);
    write("money.ts", `${GUARD}${rest}`);
    await watch.expect(["money.ts TS2552"]);
  }, 60_000);

  it.each([{}, { with7: true as const }, { asks7: true as const }])(
    "after an edit to a typeclass that only an @impl tag elsewhere names: %j",
    async (typescript) => {
      begin({}, { ...typescript, files: {} });
      const typeclass = (name: string): string =>
        `${GUARD}/** @typeclass */\nexport interface ${name}<A> { show(a: A): string }\n`;
      write("tc.ts", typeclass("Show"));
      write(
        "shapes.ts",
        `${GUARD}export interface Dot { x: number }
export const origin: Dot = { x: 0 };
/** @impl import("./tc.js").Show<Dot> */
export const showDot = { show: (d: Dot) => "dot " + d.x };
`
      );
      write(
        "use.ts",
        `${GUARD}import { origin, showDot } from "./shapes.js";\nexport const text = origin.show();\nexport { showDot };\n`
      );
      const watch = startWatch();
      const step = async (expected: string[]): Promise<void> => {
        // Without the warnings that the instance is skipped: `check` prints one of them otherwise.
        const errors = (report: Report) => codes(report).filter((c) => !c.endsWith("TS9999"));
        const [report, fresh] = await Promise.all([watch.settled(), check()]);
        expect(errors(report)).toEqual(expected);
        expect(errors(fresh)).toEqual(expected);
      };
      await step([]);
      write("tc.ts", typeclass("Display"));
      await step(["use.ts TS2339"]);
      write("tc.ts", typeclass("Show"));
      await step([]);
    },
    60_000
  );

  it("after a module gives a label another name", async () => {
    begin({}, { files: {} });
    const labels = (name: string): void =>
      write(
        "labels.ts",
        `export { ${name}, flatMapArray, parCombineArray } from "@typesugar/std/syntax/do";\n`
      );
    labels("seq");
    write(
      "use.ts",
      `${GUARD}import { seq, flatMapArray, parCombineArray } from "./labels.js";
export const list = seq: { a << [1, 2] } yield: { a + 1 };
export const plain: string = 1;
`
    );
    const watch = startWatch();
    await watch.expect(["use.ts TS2322"]);
    labels("par as seq");
    await watch.expect(["use.ts TS2322"]);
    labels("seq as other");
    // Without the label the text doesn't parse, and then TypeScript's watch says only that.
    expect(codes(await watch.settled())).toContain("use.ts TS1005");
    labels("seq");
    await watch.expect(["use.ts TS2322"]);
  }, 60_000);

  it("after a module gives the label of a macro package that nothing has loaded yet", async () => {
    begin({}, { files: {} });
    writeLabelPackage("one");
    writeLabelPackage("two");
    write("labels.ts", `export { ten } from "../one/index.js";\n`);
    write(
      "use.ts",
      `${GUARD}import { ten } from "./labels.js";\nexport const n = ten: { 1; };\nexport const plain: string = 1;\n`
    );
    const watch = startWatch();
    await watch.expect(["use.ts TS2322"]);
    write("labels.ts", `export { ten } from "../two/index.js";\n`);
    await watch.expect(["use.ts TS2322"]);
  }, 60_000);

  it("after an edit behind a syntax module of the project", async () => {
    begin({}, { files: {} });
    const more = (label: string): void =>
      write(
        "more.ts",
        `export { ${label}, flatMapArray, parCombineArray } from "@typesugar/std/syntax/do";\n`
      );
    more("seq");
    write(
      "syntax.ts",
      `/** @syntax-labels letYield */\nexport const marker = true;\nexport * from "./more.js";\n`
    );
    write(
      "use.ts",
      `${GUARD}import "./syntax.js";\nexport const list = seq: { a << [1] } yield: { a };\nexport const plain: string = 1;\n`
    );
    const watch = startWatch();
    await watch.expect(["use.ts TS2322"]);
    more("par");
    expect(codes(await watch.settled())).toContain("use.ts TS1005");
    more("seq");
    await watch.expect(["use.ts TS2322"]);
  }, 60_000);

  // What is below such a block in a template only shows in the program with the rewritten text.
  const IN_TEMPLATE = `${GUARD}import { seq, flatMapArray, parCombineArray } from "@typesugar/std/syntax/do";
export const text = \`a\${seq: { a << [1, 2] } yield: { a }}b\`;
`;

  it("in a file whose import of a label only shows once another label is rewritten", async () => {
    begin({}, { files: {} });
    write(
      "use.ts",
      `${IN_TEMPLATE}import { seq as again } from "@typesugar/std/syntax/do";
export const list = again: { a << [1] } yield: { a };
export const plain: string = 1;
`
    );
    write("plain.ts", "export const n: string = 1;\n");
    const watch = startWatch();
    await watch.expect(["plain.ts TS2322", "use.ts TS2322"]);
    write("plain.ts", "export const n = 1;\n");
    await watch.expect(["use.ts TS2322"]);
  }, 60_000);

  it("in a file that only a rewritten text imports, after an edit of that one", async () => {
    begin({ rootDir: "." }, { files: {} });
    write(
      "../lib.ts",
      `${GUARD}import { seq, flatMapArray, parCombineArray } from "@typesugar/std/syntax/do";
export const list = [seq: { a << [1, 2] } yield: { a }], plain: string = 1;
`
    );
    const use = `${IN_TEMPLATE}export * from "../lib.js";\n`;
    write("use.ts", use);
    const watch = startWatch();
    await watch.expect(["lib.ts TS2322"]);
    write("use.ts", `${use}export const more = 1;\n`);
    await watch.expect(["lib.ts TS2322"]);
  }, 60_000);

  it("with a macro package that only a rewritten text imports", async () => {
    begin({ rootDir: "." }, { files: {} });
    writeLabelPackage("one");
    write("../lib.ts", `export { ten } from "./one/index.js";\n`);
    write("labels.ts", `${IN_TEMPLATE}export * from "../lib.js";\n`);
    write(
      "use.ts",
      `${GUARD}import { ten } from "./labels.js";\nexport const n = ten: { 1; };\nexport const plain: string = 1;\n`
    );
    write("plain.ts", "export const n = 1;\n");
    const watch = startWatch();
    await watch.expect(["use.ts TS2322"]);
    write("plain.ts", "export const n: string = 1;\n");
    await watch.expect(["plain.ts TS2322", "use.ts TS2322"]);
  }, 60_000);

  it.each([{ asks7: false }, { asks7: true }])(
    "after a setting that decides how a file with a label is parsed: %j",
    async (typescript) => {
      begin({ jsx: "react" }, { files: {}, ...typescript });
      write(
        "list.tsx",
        `${GUARD}import { seq } from "@typesugar/std/syntax/do";
declare const React: any;
declare global { namespace JSX { interface IntrinsicElements { div: object } } }
export const list = seq: { a << [1, 2] } yield: { a + 1 };
export const div = <div />;
export const plain: string = 1;
`
      );
      const watch = startWatch();
      await watch.expect(["list.tsx TS2322"]);
      const config = path.join(dir, "tsconfig.json");
      const text = fs.readFileSync(config, "utf8");
      fs.writeFileSync(config, text.replace('"react"', '"react-jsx"'));
      expect(codes(await watch.asCheck())).not.toEqual([]);
      write("plain.ts", "export const n: string = 1;\n");
      expect(codes(await watch.asCheck())).toContain("plain.ts TS2322");
    },
    60_000
  );
});
