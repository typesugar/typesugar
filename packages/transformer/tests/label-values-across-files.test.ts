/**
 * A labeled block in an expression (`const r = seq: {…}`) doesn't parse as written. Its value has
 * its type in every other file, in whatever order a bundler or an editor asks for the files, and
 * when its own file comes from the disk cache.
 */

import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import * as ts from "typescript";
import { createPipeline, type PipelineOptions } from "../src/pipeline.js";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "typesugar-label-values-")));
fs.symlinkSync(path.resolve(pkgRoot, "../../node_modules"), path.join(dir, "node_modules"));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const HEADER = `import "typesugar/required";
import "@typesugar/std/syntax/do";
`;
const LIST = "export const values = seq: { a << [1, 2] } yield: { a + 1 };\n";
const PROMISE = "export const values = seq: { a << Promise.resolve(1) } yield: { a + 1 };\n";
const PLAIN = "export const values = [1, 2];\n";

const values = path.join(dir, "values.ts");
const user = path.join(dir, "user.ts");

describe("the value of a labeled block in another file", () => {
  beforeEach(() => {
    fs.writeFileSync(path.join(dir, "package.json"), `{"type":"module","private":true}`);
    fs.writeFileSync(
      path.join(dir, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          target: "ES2022",
          module: "NodeNext",
          strict: true,
          types: [],
          skipLibCheck: true,
          noEmit: true,
        },
        files: ["user.ts", "values.ts"],
      })
    );
    fs.writeFileSync(values, HEADER + LIST);
    fs.writeFileSync(
      user,
      `${HEADER}import { values } from "./values.js";
export const doubled = seq: { v << values } yield: { v * 2 };
`
    );
  });

  const pipelineWith = (options: PipelineOptions = {}) =>
    createPipeline(path.join(dir, "tsconfig.json"), { strict: true, ...options });
  type Pipeline = ReturnType<typeof pipelineWith>;
  const doubled = (pipeline: Pipeline) => {
    const { code, diagnostics } = pipeline.transform(user);
    expect(diagnostics).toEqual([]);
    return /doubled = (.*);/.exec(code)?.[1];
  };
  const errors = (pipeline: Pipeline) => pipeline.strictTypecheck().map((d) => d.messageText);

  it("has its type before its own file is expanded", () => {
    const pipeline = pipelineWith();
    expect(doubled(pipeline)).toBe("values.map(v => v * 2)");
    expect(errors(pipeline)).toEqual([]);
  });

  it.each([true, false])("has its new type after an edit (reported: %j)", (isReported) => {
    const pipeline = pipelineWith();
    doubled(pipeline);
    for (const [text, expected] of [
      [HEADER + PROMISE, "values.then(v => v * 2)"],
      [PLAIN, "values.map(v => v * 2)"],
      [HEADER + PROMISE, "values.then(v => v * 2)"],
    ]) {
      fs.writeFileSync(values, text);
      if (isReported) pipeline.invalidate(values);
      expect(doubled(pipeline)).toBe(expected);
      expect(errors(pipeline)).toEqual([]);
    }
  });

  it("has its type in a file that TypeScript finds only behind another block", () => {
    // As written, the import below the block is a part of the template.
    const text = `${HEADER}export const label = \`\${seq: { a << [1] } yield: { a }}\`;
import { doubled } from "./user.js";
export const total: number[] = doubled;
`;
    fs.writeFileSync(path.join(dir, "entry.ts"), text);
    const config = path.join(dir, "tsconfig.entry.json");
    fs.writeFileSync(config, `{ "extends": "./tsconfig.json", "files": ["entry.ts"] }`);
    const pipeline = createPipeline(config, { strict: true });
    pipeline.transform(path.join(dir, "entry.ts"));
    expect(doubled(pipeline)).toBe("values.map(v => v * 2)");
  });

  it("follows a label that its file imports from where another file re-exports it", () => {
    const labels = path.join(dir, "labels.ts");
    const reExport = `export { seq as bind } from "@typesugar/std/syntax/do";\n`;
    const bound = `${HEADER}import { bind } from "./labels.js";\n${LIST.replace("seq:", "bind:")}`;
    fs.writeFileSync(labels, reExport);
    fs.writeFileSync(values, bound);
    const pipeline = pipelineWith();
    for (const [text, isLabel] of [
      [reExport, true],
      ["export {};\n", false],
      [reExport, true],
    ] as const) {
      fs.writeFileSync(labels, text);
      pipeline.invalidate(labels);
      const { code } = pipeline.transform(values);
      expect(code.includes("values = [1, 2].map(a => a + 1)")).toBe(isLabel);
      expect(pipeline.getProgram().getSourceFile(values)!.text === bound).toBe(!isLabel);
    }
    expect(doubled(pipeline)).toBe("values.map(v => v * 2)");
    expect(errors(pipeline)).toEqual([]);
  });

  it("does not loop over a file that its reader doesn't know", () => {
    const readFile = (name: string) =>
      path.basename(name) === "values.ts" ? undefined : ts.sys.readFile(name);
    expect(errors(pipelineWith({ readFile })).length).toBeGreaterThan(0);
  });

  it("is checked when its file comes from the disk cache", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const check = () => {
      log.mockClear();
      const pipeline = pipelineWith({ diskCache: path.join(dir, "cache"), verbose: true });
      const found = errors(pipeline);
      pipeline.cleanup();
      return { found, hits: log.mock.calls.filter(([m]) => /Disk cache hit/.test(m)).length };
    };
    expect(check()).toEqual({ found: [], hits: 0 });
    expect(check()).toEqual({ found: [], hits: 2 });
    log.mockRestore();
  });
});

describe("a labeled block that needs its own file's types or project", () => {
  const install = (project: string, name: string, files: Record<string, string>) => {
    for (const [file, text] of Object.entries(files)) {
      const target = path.join(project, "node_modules", name, file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, text);
    }
  };
  const projectOf = (name: string, files: Record<string, string>, packageJson = {}) => {
    const project = path.join(dir, name);
    fs.mkdirSync(path.join(project, "node_modules"), { recursive: true });
    for (const linked of ["typesugar", "@typesugar"]) {
      const link = path.join(project, "node_modules", linked);
      fs.symlinkSync(path.resolve(pkgRoot, "../../node_modules", linked), link);
    }
    const compilerOptions = { target: "ES2022", module: "NodeNext", strict: true, types: [] };
    for (const [file, text] of Object.entries({
      ...files,
      "package.json": JSON.stringify({ type: "module", private: true, ...packageJson }),
      "tsconfig.json": JSON.stringify({ compilerOptions, files: Object.keys(files) }),
    })) {
      fs.writeFileSync(path.join(project, file), text);
    }
    return project;
  };

  it("has the types of its file after a bare `return`, where it parses as written", () => {
    const project = projectOf("bare-return", {
      "a.ts": `${HEADER}export function f(xs: number[]) {
  return
  seq: { a << xs }
  yield: { a + 1 }
}
`,
    });
    const pipeline = createPipeline(path.join(project, "tsconfig.json"));
    const { code, diagnostics } = pipeline.transform(path.join(project, "a.ts"));
    expect(diagnostics).toEqual([]);
    expect(code).toContain("return xs.map(a => a + 1)");
  });

  it("has the types of its file, and gives its own, in the source of a linked package", () => {
    const project = projectOf("linked", {
      "entry.ts": `${HEADER}import { values } from "lib";
export const doubled = seq: { v << values } yield: { v * 2 };
`,
    });
    const lib = path.join(dir, "lib");
    fs.mkdirSync(lib);
    fs.writeFileSync(
      path.join(lib, "package.json"),
      `{ "name": "lib", "type": "module", "exports": "./index.ts" }`
    );
    const base = "const base: number[] = [1, 2];\n";
    fs.writeFileSync(path.join(lib, "index.ts"), HEADER + base + LIST.replace("[1, 2]", "base"));
    fs.symlinkSync(lib, path.join(project, "node_modules", "lib"));
    const pipeline = createPipeline(path.join(project, "tsconfig.json"));
    for (const [file, expected] of [
      [path.join(project, "entry.ts"), "doubled = values.map(v => v * 2)"],
      [path.join(lib, "index.ts"), "values = base.map(a => a + 1)"],
    ]) {
      const { code, diagnostics } = pipeline.transform(file);
      expect(diagnostics).toEqual([]);
      expect(code).toContain(expected);
    }
  });

  it("is looked up with its own project's approved macro packages", () => {
    const ran = `label-values-ran-${process.pid}`;
    const globals = globalThis as unknown as Record<string, string[] | undefined>;
    globals[ran] = [];
    const project = (name: string, allowedMacroPackages: string[]) => {
      const files = { "a.ts": `import { x } from "their-macros";\n${HEADER}${LIST}x;\n` };
      const made = projectOf(name, files, { typesugar: { security: { allowedMacroPackages } } });
      install(made, "their-macros", {
        "package.json": `{ "name": "their-macros", "version": "1.0.0", "main": "./index.js",
          "types": "./index.d.ts", "typesugar": { "macros": "./macros.cjs" } }`,
        "index.js": "exports.x = 1;",
        "index.d.ts": "export declare const x: number;",
        "macros.cjs": `globalThis[${JSON.stringify(ran)}].push(${JSON.stringify(name)});`,
      });
      return () => createPipeline(path.join(made, "tsconfig.json"));
    };
    const approved = project("approved", ["their-macros"]);
    const unapproved = project("unapproved", []);

    // The config that was loaded last is the other project's, each time.
    const second = unapproved();
    const first = approved();
    expect(second.getProgram()).toBeDefined();
    expect(globals[ran]).toEqual([]);
    expect(() => second.transform(path.join(dir, "unapproved/a.ts"))).toThrow(/their-macros/);
    unapproved();
    expect(first.getProgram()).toBeDefined();
    expect(globals[ran]).toEqual(["approved"]);
    delete globals[ran];
  });
});
