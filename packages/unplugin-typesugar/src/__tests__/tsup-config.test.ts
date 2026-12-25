/**
 * What `withTypesugar` gives tsup's declaration step: the entries, tsconfig and
 * directory it picks. Calls the config function the way tsup does.
 */

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import type { Options } from "tsup";
import { withTypesugar } from "../tsup.js";

const TSCONFIG = {
  compilerOptions: {
    target: "ES2022",
    module: "ESNext",
    moduleResolution: "Bundler",
    lib: ["ES2022"],
    strict: true,
    skipLibCheck: true,
    types: [],
  },
  include: ["src"],
};

let dir: string;
const cwd = process.cwd();
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "typesugar-tsup-config-"));
  write("tsconfig.json", JSON.stringify(TSCONFIG));
  write("src/index.ts", `export const one: number = 1;\n`);
  write("src/other.ts", `export const two: number = 2;\n`);
  write("src/a.test.ts", `export const test: number = 3;\n`);
  process.chdir(dir);
});
afterEach(() => {
  process.chdir(cwd);
  fs.rmSync(dir, { recursive: true, force: true });
});

function write(rel: string, text: string): void {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), text);
}

function dtsEntry(config: Options): Record<string, string> {
  return (config.dts as { entry: Record<string, string> }).entry;
}

describe("withTypesugar declarations", () => {
  it("leave out the files a negated entry excludes, as tsup does", async () => {
    const config = withTypesugar({ entry: ["src/**/*.ts", "!src/**/*.test.ts"], dts: true });
    expect(Object.keys(dtsEntry(await config())).sort()).toEqual(["index", "other"]);
  });

  it("leave out what a negated directory holds", async () => {
    write("src/tests/b.ts", `export const b: number = 4;\n`);
    const config = withTypesugar({ entry: ["src/**/*.ts", "!src/tests", "!src/a.*"], dts: true });
    expect(Object.keys(dtsEntry(await config())).sort()).toEqual(["index", "other"]);
  });

  it("use the plugin options' tsconfig, as the JavaScript does", async () => {
    const paths = { "@/*": ["./src/*"] };
    write(
      "tsconfig.build.json",
      JSON.stringify({ ...TSCONFIG, compilerOptions: { ...TSCONFIG.compilerOptions, paths } })
    );
    write("src/index.ts", `import { two } from "@/other";\nexport const one = two;\n`);
    const config = withTypesugar(
      { entry: ["src/index.ts"], dts: true },
      { tsconfig: "tsconfig.build.json" }
    );
    const { index } = dtsEntry(await config());
    expect(fs.readFileSync(index, "utf8")).toContain("one: number");
  });

  it("take an array of configs, each with a directory of its own", async () => {
    const config = withTypesugar([
      { entry: ["src/index.ts"], dts: true },
      { entry: ["src/other.ts"], dts: true },
      { entry: ["src/other.ts"], dts: true, format: "cjs" },
    ]);
    const entries = (await config()).map(dtsEntry);
    expect(entries.map((entry) => Object.keys(entry))).toEqual([["index"], ["other"], ["other"]]);
    expect(new Set(entries.flatMap((entry) => Object.values(entry))).size).toBe(3);
    // Emitting the second set of declarations left the first in place.
    for (const entry of entries) {
      for (const file of Object.values(entry)) expect(fs.existsSync(file)).toBe(true);
    }
  });

  it("warn once about tags that removeComments drops", async () => {
    const compilerOptions = { ...TSCONFIG.compilerOptions, removeComments: true };
    write("tsconfig.json", JSON.stringify({ ...TSCONFIG, compilerOptions }));
    write("src/index.ts", `/** @impl */\nexport const setOfOne: ReadonlySet<1> = new Set();\n`);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const config = withTypesugar([
        { entry: ["src/index.ts"], dts: true },
        { entry: ["src/other.ts"], dts: true },
      ]);
      await config({});
      expect(warn.mock.calls.map(([text]) => text)).toEqual([expect.stringContaining("TS9013")]);
    } finally {
      warn.mockRestore();
    }
  });
});
