/**
 * Which files the editor's expansion knows of, in a REAL tsserver with the BUILT plugin. A
 * stand-in host can't show this: tsserver asks for a project's files while it makes the first
 * program, before its project can list them.
 *
 * Build first: `pnpm --filter @typesugar/transformer build`.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import {
  hasPluginBuild,
  TsServer,
  writeMacroPackage,
  writePluginProbe,
} from "./tsserver-harness.js";

const COMPILER_OPTIONS = {
  target: "ES2022",
  module: "ESNext",
  moduleResolution: "Bundler",
  strict: true,
  skipLibCheck: true,
  types: [],
};
const tsconfig = (rest: object, options: object = { noEmit: true }) =>
  JSON.stringify({ compilerOptions: { ...COMPILER_OPTIONS, ...options }, ...rest });

/** `typeText(x)` becomes the text of the type of `x`, as a literal type. */
const IMPORT = `import { typeText } from "type-text";\n`;

describe.skipIf(!hasPluginBuild)("tsserver: the files of a project", () => {
  let root: string;
  let server: TsServer;
  const write = (name: string, text: string): string => {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    return file;
  };

  beforeAll(() => {
    // Outside packages/transformer, whose projects the plugin skips.
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "typesugar-tss-files-")));
    writeMacroPackage(root, {
      name: "type-text",
      macro: "typeText",
      types: "export declare function typeText(value: unknown): string;\n",
      expand: `expand(ctx, call, [value]) {
        const text = ctx.typeChecker.typeToString(ctx.typeChecker.getTypeAtLocation(value));
        const literal = () => ctx.factory.createStringLiteral(text);
        return ctx.factory.createAsExpression(literal(), ctx.factory.createLiteralTypeNode(literal()));
      }`,
    });
    write("tsconfig.json", tsconfig({ include: ["src"] }));
    server = new TsServer(root, writePluginProbe(root));
  });
  afterAll(async () => {
    await server.exit();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const errors = async (file: string) =>
    (await server.semanticDiagnostics(file))
      .filter((d) => d.category === "error")
      .map((d) => d.text);
  it("a declaration that no file imports counts, also one that is added later", async () => {
    write("src/level.d.ts", "declare const level: 1;\n");
    const main = write(
      "src/main.ts",
      `${IMPORT}export const one: "1" = typeText(level);\nexport const two: "2" = typeText(later);\n`
    );
    server.open(main);
    expect(await errors(main)).toEqual([`Type '"any"' is not assignable to type '"2"'.`]);
    write("src/later.d.ts", "declare const later: 2;\n");
    // tsserver notices a new file a moment later.
    while ((await errors(main)).length > 0) await new Promise((resolve) => setTimeout(resolve, 20));
  }, 60_000);

  it.each<[string, Record<string, string>]>([
    [
      "a file that tsconfig doesn't name",
      {
        "src/imports-outside.ts": `import { made } from "../outside/made";\nexport const a: "1" = made;\n`,
        "outside/made.ts": `${IMPORT}export const made = typeText(1 as const);\n`,
      },
    ],
    [
      "the source of a referenced project",
      {
        "app/main.ts": `import { made } from "../lib/made";\nexport const a: "1" = made;\n`,
        "lib/made.ts": `${IMPORT}export const made: "1" = typeText(1 as const);\n`,
        "app/tsconfig.json": tsconfig({ references: [{ path: "../lib" }] }),
        "lib/tsconfig.json": tsconfig({}, { composite: true, outDir: "out" }),
      },
    ],
  ])(
    "%s is expanded",
    async (_, files) => {
      const [main, made] = Object.entries(files).map(([name, text]) => write(name, text));
      server.open(main);
      expect(await errors(main)).toEqual([]);
      server.open(made);
      expect(await errors(made)).toEqual([]);
    },
    60_000
  );

  it("the source of a linked package is expanded", async () => {
    write("packages/linked/package.json", `{ "name": "linked", "exports": "./src/made.ts" }`);
    write("packages/linked/src/made.ts", `${IMPORT}export const made = typeText(1 as const);\n`);
    fs.symlinkSync(
      path.join(root, "packages/linked"),
      path.join(root, "node_modules/linked"),
      "junction"
    );
    const main = write(
      "src/imports-linked.ts",
      `import { made } from "linked";\nexport const a: "1" = made;\n`
    );
    server.open(main);
    expect(await errors(main)).toEqual([]);
  }, 60_000);
});
