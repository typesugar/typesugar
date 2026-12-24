/**
 * `// @ts-expect-error` accepts a call that breaks a `requires` on purpose
 * (PEP-069 Wave 6), and TypeScript's "unused directive" error about it (TS2578)
 * is not shown: by the pipeline's check of the expanded code, with and without a
 * cache, by declaration emit, and in the editor. `cli-expected-errors.test.ts`
 * in the transformer has `typesugar build`, `check` and `watch`.
 */

import { describe, it, expect, afterAll, beforeAll } from "vitest";
import * as fs from "fs";
import * as path from "path";
import * as ts from "typescript";
import * as contracts from "@typesugar/contracts";
import { ContractProject } from "./helpers/contract-project.js";
import { TransformationPipeline } from "../../transformer/src/pipeline.js";
import { emitDeclarations } from "../../transformer/src/declarations.js";
import init from "../../transformer/src/language-service.js";

const IMPORT = `import { half, percent } from "./lib.js";\n`;

/** Each has one directive that is needed, and one that is not. */
const FILES = {
  // No macro changes this one.
  "plain.ts": `${IMPORT}
export const fails = (): number => {
  // @ts-expect-error: the check must catch this
  return percent(-1);
};
// @ts-expect-error: nothing is wrong here
export const holds = (): number => percent(1);
`,
  // This one is printed again: with an import and checks of its own.
  "expanded.ts": `import "@typesugar/contracts/syntax";
${IMPORT}
export function checked(n: number): number { requires: { n > 0; } return n; }
export const fails = (): Array<() => number> => [
  () =>
    // @ts-expect-error
    percent(-1),
];
// @ts-expect-error
export const holds = (): number => percent(1);
export function inner(n: number): number {
  requires: { n > 0; }
  // @ts-expect-error: a second reason
  return half(3);
}
`,
  // The text is rewritten before TypeScript reads it, so its positions move.
  "rewritten.ts": `${IMPORT}
export interface Mapped<F> { map<A, B>(fa: F<A>, f: (a: A) => B): F<B> }
export const fails = (): number => {
  // @ts-expect-error
  return percent(-1);
};
// @ts-expect-error
export const holds = (): number => percent(1);
`,
};
/** As written, TypeScript reads what follows the label as a part of the template. */
const TEMPLATE = `import "@typesugar/std/syntax/do";
${IMPORT}
export const label = \`total \${let: { a << [1, 2] } yield: { a + 1 }} items\`;
export const fails = (): number => {
  // @ts-expect-error
  return percent(-1);
};
// @ts-expect-error
export const holds = (): number => percent(1);
`;
const LIB = `import "@typesugar/contracts/syntax";
export function percent(n: number): number { requires: { n >= 0 && n <= 100; } return n / 100; }
export function half(n: number): number { requires: { n % 2 === 0; } return n / 2; }
`;

const project = new ContractProject(
  { "lib.ts": LIB, "template.ts": TEMPLATE, ...FILES },
  { lib: ["lib.es2022.d.ts"] }
);
const inProject = (names: string[]) => names.map((name) => path.join(project.dir, name));
const fileNames = inProject(["lib.ts", ...Object.keys(FILES)]);

beforeAll(() => {
  contracts.setContractConfig({ mode: "full", proveAtCompileTime: true });
  // The editor and the declaration build read the project's own configuration.
  const write = (name: string, json: object): void =>
    fs.writeFileSync(path.join(project.dir, name), JSON.stringify(json));
  write(".typesugarrc.json", { contracts: { proveAtCompileTime: true } });
  write("tsconfig.json", {
    compilerOptions: {
      ...{ target: "es2022", module: "esnext", moduleResolution: "bundler", strict: true },
      ...{ skipLibCheck: true, types: [], declaration: true, outDir: "out" },
    },
    files: ["lib.ts", ...Object.keys(FILES)],
  });
});
afterAll(() => {
  contracts.setContractConfig({ mode: "full", proveAtCompileTime: false });
  project.dispose();
});

/** Is it about a broken call or an unused directive, in a file other than `lib.ts`? */
const inFiles = ({ file, code }: ts.Diagnostic): boolean =>
  path.basename(file?.fileName ?? "lib.ts") !== "lib.ts" && (code === 2578 || code === 9901);

/** `file:line code` of each of those. */
const shown = (diagnostics: readonly ts.Diagnostic[]): string[] =>
  diagnostics
    .filter(inFiles)
    .map(({ file, start, code }) => {
      const line = file ? file.getLineAndCharacterOfPosition(start!).line + 1 : 0;
      return `${path.basename(file?.fileName ?? "")}:${line} ${code}`;
    })
    .sort();

const lineOf = (name: keyof typeof FILES, text: string): number =>
  FILES[name].split("\n").findIndex((line) => line.startsWith(text)) + 1;
/** The directive that nothing needs, in each file. */
const UNUSED = {
  "expanded.ts": `expanded.ts:${lineOf("expanded.ts", "// @ts-expect-error")} 2578`,
  "plain.ts": `plain.ts:${lineOf("plain.ts", "// @ts-expect-error")} 2578`,
  "rewritten.ts": `rewritten.ts:${lineOf("rewritten.ts", "// @ts-expect-error")} 2578`,
};

describe("a directive that accepts a broken requires is not an unused one", () => {
  it("for the call itself", () => {
    for (const name of Object.keys(FILES)) expect(project.transform(name).errors).toEqual([]);
  });

  it.each([true, "incremental"] as const)("in the expanded check, strict: %o", (strict) => {
    const pipeline = new TransformationPipeline(project.options, fileNames, { strict });
    expect(shown(pipeline.strictTypecheck())).toEqual(Object.values(UNUSED));
    // Again, from the expansions it has.
    pipeline.invalidate(path.join(project.dir, "lib.ts"));
    expect(shown(pipeline.strictTypecheck())).toEqual(Object.values(UNUSED));
  });

  it("in the expanded check, with expansions from the disk cache", () => {
    const diskCache = path.join(project.dir, "cache");
    for (let run = 0; run < 2; run++) {
      const pipeline = new TransformationPipeline(project.options, fileNames, {
        strict: true,
        diskCache,
      });
      expect(shown(pipeline.strictTypecheck())).toEqual(Object.values(UNUSED));
      pipeline.cleanup();
    }
    expect(fs.readdirSync(diskCache).length).toBeGreaterThan(1);
  });

  /** What the editor shows in `name`, whose text is `written`, in a project of `rootNames`. */
  const inEditor = (name: string, written: string, rootNames: readonly string[]): string[] => {
    const host: ts.LanguageServiceHost = {
      getCompilationSettings: () => project.options,
      getScriptFileNames: () => [...rootNames],
      getScriptVersion: () => "1",
      getScriptSnapshot: (file) => {
        const text = ts.sys.readFile(file);
        return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text);
      },
      getCurrentDirectory: () => project.dir,
      getDefaultLibFileName: ts.getDefaultLibFilePath,
      fileExists: ts.sys.fileExists,
      readFile: ts.sys.readFile,
      directoryExists: ts.sys.directoryExists,
      getDirectories: ts.sys.getDirectories,
    };
    const log = (): void => {};
    const service = init({ typescript: ts }).create({
      languageService: ts.createLanguageService(host),
      languageServiceHost: host,
      project: {
        getProjectName: () => path.join(project.dir, "tsconfig.json"),
        getCompilerOptions: () => project.options,
        getFileNames: () => rootNames,
        projectService: { logger: { info: log, msg: log } },
      } as unknown as ts.server.Project,
      serverHost: {} as ts.server.ServerHost,
      config: {},
    });
    const file = path.join(project.dir, name);
    // The positions are those of the source as written.
    const text = ts.createSourceFile(file, written, ts.ScriptTarget.Latest);
    return shown(service.getSemanticDiagnostics(file).map((d) => ({ ...d, file: text })));
  };

  it.each(Object.keys(FILES) as Array<keyof typeof FILES>)("in the editor: %s", (name) => {
    // A comment that the printer moved has no position of its own: it is shown on the line it covers.
    const at = name === "expanded.ts" ? lineOf(name, "export const holds") : undefined;
    expect(inEditor(name, FILES[name], fileNames)).toEqual([
      at ? `${name}:${at} 2578` : UNUSED[name],
    ]);
  });

  it("below a labeled block in a template", () => {
    const names = inProject(["lib.ts", "template.ts"]);
    const pipeline = new TransformationPipeline(project.options, names, { strict: true });
    expect(shown(pipeline.strictTypecheck())).toEqual(["template.ts:9 2578"]);
    expect(inEditor("template.ts", TEMPLATE, names)).toEqual(["template.ts:10 2578"]);
  });

  it("in a build of the declarations", () => {
    const { diagnostics } = emitDeclarations({ cwd: project.dir });
    const errors = diagnostics.filter(inFiles);
    // Its lines are those of the preprocessed text, so look at the line below each.
    const below = errors.map(({ file, start, code }) => {
      const line = file!.text.slice(start).split("\n")[1];
      return `${path.basename(file!.fileName)} ${code} ${line.slice(0, 18)}`;
    });
    expect(below.sort()).toEqual(
      Object.keys(FILES)
        .map((name) => `${name} 2578 export const holds`)
        .sort()
    );
  });
});
