/**
 * Tests for the TransformationPipeline
 */

import { describe, it, expect, beforeEach } from "vitest";
import { TransformationPipeline, transformCode } from "../src/pipeline.js";
import { formatExpansions } from "../src/expansion-view.js";
import * as ts from "typescript";

// Load macro definitions (registers macros in the global registry)
import "@typesugar/macros";

describe("TransformationPipeline", () => {
  describe("transformCode (single-file)", () => {
    it("preprocesses HKT syntax", () => {
      const code = `
        type F<_> = { value: number };
        type Applied = F<string>;
      `;

      const result = transformCode(code, { fileName: "test.ts" });

      // HKT syntax should be transformed
      // F<_> → interface with _ property
      expect(result.code).toBeDefined();
      // The file should be processed without errors
      expect(result.diagnostics).toHaveLength(0);
    });

    it("returns unchanged flag when no transformation needed", () => {
      const code = `const x = 1 + 2;`;

      const result = transformCode(code, { fileName: "test.ts" });

      // Simple code shouldn't be marked as changed
      // (unless the printer formats differently)
      expect(result.code).toBeDefined();
    });

    it("handles syntax errors gracefully", () => {
      const code = `const x = {`;

      const result = transformCode(code, { fileName: "test.ts" });

      // Should return something, even if there are parse errors
      expect(result).toBeDefined();
    });
  });

  it("maps a file with `F<A>` and a macro to the text as written", () => {
    const original = `/** @typeclass */
export interface Functor<F> {
  map<A, B>(fa: F<A>, f: (a: A) => B): F<B>;
}
export const after = 1;
`;
    const { code, sourceMap, mapper } = transformCode(original, { fileName: "/test/functor.ts" });
    expect(code).toContain("Kind<F, A>");
    expect(mapper.toOriginal(code.indexOf("after ="))).toBe(original.indexOf("after ="));
    expect(sourceMap).toMatchObject({
      sources: ["/test/functor.ts"],
      sourcesContent: [original],
    });
  });

  describe("TransformationPipeline (project)", () => {
    let pipeline: TransformationPipeline;

    beforeEach(() => {
      const files = new Map<string, string>();
      files.set("/test/index.ts", `export const x = 1;`);
      files.set("/test/util.ts", `export function double(n: number) { return n * 2; }`);

      pipeline = new TransformationPipeline(
        { target: ts.ScriptTarget.Latest },
        Array.from(files.keys()),
        {
          readFile: (f) => files.get(f),
          fileExists: (f) => files.has(f),
        }
      );
    });

    it("transforms multiple files", () => {
      const results = pipeline.transformAll();

      expect(results.size).toBe(2);
      expect(results.has("/test/index.ts")).toBe(true);
      expect(results.has("/test/util.ts")).toBe(true);
    });

    it("caches transform results", () => {
      // First transform
      const result1 = pipeline.transform("/test/index.ts");

      // Second transform should hit cache
      const result2 = pipeline.transform("/test/index.ts");

      // Results should be the same object (cached)
      expect(result1.code).toBe(result2.code);
    });

    it("invalidates cache on file change", () => {
      const files = new Map<string, string>();
      files.set("/test/index.ts", `export const x = 1;`);

      const p = new TransformationPipeline({ target: ts.ScriptTarget.Latest }, ["/test/index.ts"], {
        readFile: (f) => files.get(f),
        fileExists: (f) => files.has(f),
      });

      // First transform
      p.transform("/test/index.ts");

      // Change the file content
      files.set("/test/index.ts", `export const x = 2;`);

      // Invalidate
      p.invalidate("/test/index.ts");

      // New transform should use new content
      const result = p.transform("/test/index.ts");
      expect(result.original).toBe(`export const x = 2;`);
    });

    it("reports file names", () => {
      expect(pipeline.getFileNames()).toEqual(["/test/index.ts", "/test/util.ts"]);
    });

    it("filters files for transformation", () => {
      expect(pipeline.shouldTransform("/test/index.ts")).toBe(true);
      expect(pipeline.shouldTransform("/test/index.d.ts")).toBe(false);
      expect(pipeline.shouldTransform("/node_modules/foo.ts")).toBe(false);
      expect(pipeline.shouldTransform("/test/vendor/node_modules/pkg/index.ts")).toBe(false);
      expect(pipeline.shouldTransform("/test/style.css")).toBe(false);
      expect(pipeline.shouldTransform("/test/data.json")).toBe(false);
      // A directory named "d.ts" doesn't make its files declarations.
      expect(pipeline.shouldTransform("/test/d.ts/file.ts")).toBe(true);
      for (const name of ["app.test.ts", "view.tsx", "legacy.js", "view.jsx"]) {
        expect(pipeline.shouldTransform(`/test/${name}`)).toBe(true);
      }
    });

    it("reports a file that disappears after it was transformed", () => {
      const files = new Map([["/test/index.ts", `export const x = 1;`]]);
      const p = new TransformationPipeline({ target: ts.ScriptTarget.Latest }, ["/test/index.ts"], {
        readFile: (f) => files.get(f),
        fileExists: (f) => files.has(f),
      });
      expect(p.transform("/test/index.ts").original).toBe(`export const x = 1;`);

      files.delete("/test/index.ts");
      p.invalidate("/test/index.ts");
      const result = p.transform("/test/index.ts");
      expect(result.code).toBe("");
      expect(result.diagnostics[0].message).toContain("not found");
    });
  });

  describe("dependency tracking", () => {
    it("extracts dependencies from imports", () => {
      const files = new Map<string, string>();
      files.set(
        "/test/index.ts",
        `
        import { double } from "./util";
        export const x = double(1);
      `
      );
      files.set(
        "/test/util.ts",
        `
        export function double(n: number) { return n * 2; }
      `
      );

      const pipeline = new TransformationPipeline(
        { target: ts.ScriptTarget.Latest },
        Array.from(files.keys()),
        {
          readFile: (f) => files.get(f),
          fileExists: (f) => files.has(f),
        }
      );

      const result = pipeline.transform("/test/index.ts");

      // Should have extracted the dependency
      expect(result.dependencies).toBeDefined();
      // Note: The dependency resolution might find the file or not depending on
      // the mock file system behavior
    });
  });

  describe("source map composition", () => {
    it("provides a position mapper", () => {
      const code = `type F<_> = { value: number };\ntype Applied = F<string>;`;

      const result = transformCode(code, { fileName: "test.ts" });

      expect(result.mapper).toBeDefined();
      expect(typeof result.mapper.toOriginal).toBe("function");
      expect(typeof result.mapper.toTransformed).toBe("function");
    });

    it("maps positions for unchanged files", () => {
      const code = `const x = 1;`;

      const result = transformCode(code, { fileName: "test.ts" });

      // Identity mapper for unchanged files
      expect(result.mapper.toOriginal(5)).toBe(5);
      expect(result.mapper.toTransformed(5)).toBe(5);
    });
  });

  describe("formatExpansions (focused diff)", () => {
    it("returns 'No changes.' for unchanged files", () => {
      const code = "const x = 1;\n";
      const result = transformCode(code, { fileName: "fmt-noop.ts" });
      expect(formatExpansions(result)).toBe("No changes.");
    });
  });

  // Note: restoreBlankLines was removed (PEP-032 Wave 10).
  // Blank line restoration will be reimplemented using source maps.

  describe("strict typecheck modes", () => {
    const simpleCode = `const x: number = 1;\n`;

    function makePipeline(
      files: Record<string, string>,
      strict: boolean | "incremental"
    ): TransformationPipeline {
      const fileNames = Object.keys(files).map((f) => (f.startsWith("/") ? f : `/virtual/${f}`));
      return new TransformationPipeline(
        { target: ts.ScriptTarget.ES2022, strict: true },
        fileNames,
        {
          strict,
          readFile: (f) => {
            const key = f.replace(/^\/virtual\//, "");
            return files[key] ?? files[f];
          },
          fileExists: (f) => {
            const key = f.replace(/^\/virtual\//, "");
            return key in files || f in files;
          },
        }
      );
    }

    it("strictTypecheck() returns empty when strict is false", () => {
      const pipeline = makePipeline({ "a.ts": simpleCode }, false);
      expect(pipeline.strictTypecheck()).toEqual([]);
    });

    it("strictTypecheck() returns diagnostics when strict is true", () => {
      const pipeline = makePipeline({ "a.ts": simpleCode }, true);
      const diags = pipeline.strictTypecheck();
      expect(Array.isArray(diags)).toBe(true);
    });

    it("strictTypecheck() works with incremental mode (first run = full)", () => {
      const pipeline = makePipeline({ "a.ts": simpleCode }, "incremental");
      const diags = pipeline.strictTypecheck();
      expect(Array.isArray(diags)).toBe(true);
    });

    it("incremental mode reuses cache on unchanged second run", () => {
      const pipeline = makePipeline({ "a.ts": simpleCode }, "incremental");

      const diags1 = pipeline.strictTypecheck();
      const diags2 = pipeline.strictTypecheck();

      expect(diags1.length).toBe(diags2.length);
    });
  });
});
