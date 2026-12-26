import { describe, it, expect } from "vitest";
import * as ts from "typescript";
import { FileBindingCache } from "./hygiene.js";

function cacheFor(source: string): FileBindingCache {
  const sf = ts.createSourceFile("test.ts", source, ts.ScriptTarget.Latest, true);
  return new FileBindingCache(sf);
}

function printImports(cache: FileBindingCache): string[] {
  const printer = ts.createPrinter();
  const sf = ts.createSourceFile("out.ts", "", ts.ScriptTarget.Latest, false);
  return cache
    .getPendingImports()
    .map((imp) => printer.printNode(ts.EmitHint.Unspecified, imp, sf));
}

describe("FileBindingCache.ensureImport", () => {
  it("registers a plain pending import for a symbol not in scope (the PEP-033 2H MatchError case)", () => {
    // Source imports `match` (a macro that gets stripped) but NOT MatchError.
    const cache = cacheFor(`import { match } from "@typesugar/std";\n`);

    const ref = cache.ensureImport("MatchError", "@typesugar/std");
    expect(ref.text).toBe("MatchError"); // bare — no conflict to alias around

    const imports = printImports(cache);
    expect(imports).toContain(`import { MatchError } from "@typesugar/std";`);
    // plain specifier, not `MatchError as MatchError`
    expect(imports.join("\n")).not.toContain(" as ");
  });

  it("does not add an import when the symbol is already imported from the same module", () => {
    const cache = cacheFor(`import { MatchError } from "@typesugar/std";\n`);
    const ref = cache.ensureImport("MatchError", "@typesugar/std");
    expect(ref.text).toBe("MatchError");
    expect(cache.getPendingImports()).toHaveLength(0);
  });

  it("aliases when a local declaration would shadow the symbol", () => {
    const cache = cacheFor(`class MatchError {}\n`);
    const ref = cache.ensureImport("MatchError", "@typesugar/std");
    expect(ref.text).not.toBe("MatchError"); // aliased to avoid the local class
    const imports = printImports(cache);
    expect(imports.join("\n")).toContain(
      `import { MatchError as ${ref.text} } from "@typesugar/std";`
    );
  });

  it("gives no alias that the file has, as an import of an earlier pass", () => {
    const cache = cacheFor(
      `import { has as __has_ts0__ } from "./bag.js";\nconst has = 1, __has_ts1__ = 2;\n`
    );
    expect(cache.ensureImport("has", "./box.js").text).toBe("__has_ts2__");
  });

  it("imports a module export even when its name matches a known global (core #27)", () => {
    // ensureImport is always asked for a MODULE's export; resolving it to the
    // runtime global would reference the wrong value.
    const cache = cacheFor(``);
    const ref = cache.ensureImport("Error", "@typesugar/std");
    expect(ref.text).toBe("Error");
    expect(printImports(cache)).toEqual([`import { Error } from "@typesugar/std";`]);
  });

  it("safeRef returns a known global bare when the file does not rebind it", () => {
    const cache = cacheFor(``);
    expect(cache.safeRef("Error", "@typesugar/std").text).toBe("Error");
    expect(cache.getPendingImports()).toHaveLength(0);
  });

  it("dedupes repeated ensureImport calls for the same symbol", () => {
    const cache = cacheFor(``);
    cache.ensureImport("MatchError", "@typesugar/std");
    cache.ensureImport("MatchError", "@typesugar/std");
    const imports = printImports(cache);
    expect(imports).toHaveLength(1);
    expect(imports[0]).toBe(`import { MatchError } from "@typesugar/std";`);
  });
});

describe("FileBindingCache.safeRef", () => {
  it("keeps its bare name when ensureImport asks for the same name from another module", () => {
    const cache = cacheFor(``);
    const fromA = cache.safeRef("Eq", "@a/x");
    const fromB = cache.ensureImport("Eq", "@b/y");
    expect(fromA.text).toBe("Eq");
    expect(fromB.text).not.toBe("Eq");
    expect(printImports(cache)).toEqual([`import { Eq as ${fromB.text} } from "@b/y";`]);
  });

  it("does not hand the same bare name to two modules", () => {
    const cache = cacheFor(``);
    expect(cache.safeRef("Eq", "@a/x").text).toBe("Eq");
    expect(cache.safeRef("Eq", "@b/y").text).not.toBe("Eq");
  });

  it("then ensureImport from the same module imports the bare name", () => {
    const cache = cacheFor(``);
    cache.safeRef("Eq", "@a/x");
    expect(cache.ensureImport("Eq", "@a/x").text).toBe("Eq");
    expect(cache.safeRef("Eq", "@a/x").text).toBe("Eq");
    expect(printImports(cache)).toEqual([`import { Eq } from "@a/x";`]);
  });

  it("a global it returned is not captured by a later import of that name", () => {
    const cache = cacheFor(``);
    expect(cache.safeRef("Error", "@a/x").text).toBe("Error");
    const imported = cache.ensureImport("Error", "@b/y");
    expect(imported.text).not.toBe("Error");
    expect(cache.safeRef("Error", "@a/x").text).toBe("Error");
    expect(printImports(cache)).toEqual([`import { Error as ${imported.text} } from "@b/y";`]);
  });

  it("an export named like a global, then imported from the same module, keeps the bare name", () => {
    const cache = cacheFor(``);
    expect(cache.safeRef("File", "./models").text).toBe("File");
    expect(cache.ensureImport("File", "./models").text).toBe("File");
    expect(cache.safeRef("File", "./models").text).toBe("File");
    expect(printImports(cache)).toEqual([`import { File } from "./models";`]);
  });

  it("a global two modules asked for is captured by neither", () => {
    const cache = cacheFor(``);
    expect(cache.safeRef("Error", "@a/x").text).toBe("Error");
    expect(cache.safeRef("Error", "@b/y").text).toBe("Error");
    expect(cache.ensureImport("Error", "@b/y").text).not.toBe("Error");
  });

  it("a bare name it returned counts as bound", () => {
    const cache = cacheFor(``);
    cache.safeRef("Eq", "@a/x");
    cache.safeRef("Error", "@a/x");
    expect(cache.isNameBound("Eq")).toBe(true);
    expect(cache.isNameBound("Error")).toBe(true);
  });
});
