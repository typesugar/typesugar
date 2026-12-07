/**
 * Tests for PEP-052 syntax-activation marker discovery in scanImportsForScope.
 *
 * A marker module is a tiny file whose first statement carries a module-level
 * JSDoc tag (`@syntax-operators <TC>` / `@syntax-methods <TC>`). Importing it as
 * a side-effect import activates that typeclass's operator/method syntax in the
 * importing file. Operators imply methods. The `<TC>` is resolved in the
 * marker module, so activation is by the typeclass's declaration (PEP-060
 * item 13).
 */

import { describe, it, expect, afterEach } from "vitest";
import * as ts from "typescript";
import * as fs from "fs";
import * as path from "path";
import * as os from "os";
import { ResolutionScopeTracker, scanImportsForScope } from "./resolution-scope.js";
import type { TypeclassRef } from "./typeclass-ref.js";
import {
  registerSyntaxMarkerFallback,
  clearSyntaxMarkerFallbackRegistry,
} from "./syntax-marker-fallback.js";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups) fn();
  cleanups.length = 0;
});

/**
 * Write a set of files to a temp dir and build a program over the entry file.
 * Re-parses every fixture with setParentNodes=true so JSDoc tags are visible.
 */
function createProject(files: Record<string, string>, entry: string) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "scope-test-"));
  const paths: Record<string, string> = {};
  for (const [name, source] of Object.entries(files)) {
    const filePath = path.join(tmpDir, name);
    fs.writeFileSync(filePath, source);
    paths[name] = filePath;
  }

  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2020,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    noEmit: true,
  };

  const host = ts.createCompilerHost(options);
  const origGetSourceFile = host.getSourceFile.bind(host);
  host.getSourceFile = (fn, languageVersion, onError, shouldCreate) => {
    const sf = origGetSourceFile(fn, languageVersion, onError, shouldCreate);
    if (sf && Object.values(paths).includes(fn)) {
      return ts.createSourceFile(fn, sf.text, languageVersion, true);
    }
    return sf;
  };

  const program = ts.createProgram(Object.values(paths), options, host);
  cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  return { program, entryFile: program.getSourceFile(paths[entry])!, paths };
}

const EQ_DECL = `export interface Eq<A> { equals(x: A, y: A): boolean; }\n`;
const EQ_OPS_MARKER = `/** @syntax-operators Eq */\nexport const __m = true;\n${EQ_DECL}`;
const EQ_METHODS_MARKER = `/** @syntax-methods Eq */\nexport const __m = true;\n${EQ_DECL}`;

/** The declaring file's base name of each activated typeclass, as `Name@file`. */
function activated(tracker: ResolutionScopeTracker, fileName: string, tier: "ops" | "methods") {
  const set =
    tier === "ops"
      ? tracker.getActivatedOperatorSyntax(fileName)
      : tracker.getActivatedMethodSyntax(fileName);
  return [...set].map((r: TypeclassRef) =>
    r.symbol
      ? `${r.name}@${path.basename(r.symbol.declarations![0].getSourceFile().fileName)}`
      : `${r.name}@${r.module}`
  );
}

const STD_EQ = { module: "@typesugar/std", name: "Eq" };
const STD_ORD = { module: "@typesugar/std", name: "Ord" };

describe("scanImportsForScope — PEP-052 activation markers", () => {
  it("activates operator syntax (and methods, since operators imply methods) from a /ops marker", () => {
    const { program, entryFile } = createProject(
      {
        "eq-ops.ts": EQ_OPS_MARKER,
        "consumer.ts": `import "./eq-ops";\nexport const x = 1;\n`,
      },
      "consumer.ts"
    );

    const tracker = new ResolutionScopeTracker();
    scanImportsForScope(entryFile, tracker, program);

    expect(activated(tracker, entryFile.fileName, "ops")).toEqual(["Eq@eq-ops.ts"]);
    // operators imply methods
    expect(activated(tracker, entryFile.fileName, "methods")).toEqual(["Eq@eq-ops.ts"]);
  });

  it("activates only method syntax from a methods-only marker", () => {
    const { program, entryFile } = createProject(
      {
        "eq.ts": EQ_METHODS_MARKER,
        "consumer.ts": `import "./eq";\nexport const x = 1;\n`,
      },
      "consumer.ts"
    );

    const tracker = new ResolutionScopeTracker();
    scanImportsForScope(entryFile, tracker, program);

    expect(activated(tracker, entryFile.fileName, "methods")).toEqual(["Eq@eq.ts"]);
    expect(activated(tracker, entryFile.fileName, "ops")).toEqual([]);
  });

  it("resolves the tag's name in the marker module: a re-export names the declaration", () => {
    const { program, entryFile } = createProject(
      {
        "typeclasses.ts": EQ_DECL,
        "eq-ops.ts": `/** @syntax-operators Eq */\nexport const __m = true;\nexport type { Eq } from "./typeclasses";\n`,
        "consumer.ts": `import "./eq-ops";\nexport const x = 1;\n`,
      },
      "consumer.ts"
    );

    const tracker = new ResolutionScopeTracker();
    scanImportsForScope(entryFile, tracker, program);

    expect(activated(tracker, entryFile.fileName, "ops")).toEqual(["Eq@typeclasses.ts"]);
  });

  it("keeps two modules' same-named typeclasses apart", () => {
    const { program, entryFile } = createProject(
      {
        "a.ts": EQ_OPS_MARKER,
        "b.ts": EQ_OPS_MARKER,
        "consumer.ts": `import "./a";\nimport "./b";\nexport const x = 1;\n`,
      },
      "consumer.ts"
    );

    const tracker = new ResolutionScopeTracker();
    scanImportsForScope(entryFile, tracker, program);

    expect(activated(tracker, entryFile.fileName, "ops")).toEqual(["Eq@a.ts", "Eq@b.ts"]);
  });

  it("activates nothing for a tag naming no type in the marker module, and records it", () => {
    const { program, entryFile } = createProject(
      {
        "eq-ops.ts": `/** @syntax-operators Eq */\nexport const __m = true;\n`,
        "consumer.ts": `import "./eq-ops";\nexport const x = 1;\n`,
      },
      "consumer.ts"
    );

    const tracker = new ResolutionScopeTracker();
    scanImportsForScope(entryFile, tracker, program);

    expect(activated(tracker, entryFile.fileName, "ops")).toEqual([]);
    expect(
      tracker.getUnresolvedSyntaxMarkers(entryFile.fileName).map((u) => [u.tag, u.name])
    ).toEqual([["syntax-operators", "Eq"]]);
  });

  // Review of PEP-060 item 13: `resolveName` falls through to globals, so a
  // re-exported `Range` resolved to lib.dom's, and an unexported one did too.
  it("prefers the marker module's export over a lib global of the same name", () => {
    const { program, entryFile } = createProject(
      {
        "tc.ts": `export interface Range<A> { lo(a: A): number; }\n`,
        "range-ops.ts": `/** @syntax-operators Range */\nexport const __m = true;\nexport type { Range } from "./tc";\n`,
        "consumer.ts": `import "./range-ops";\nexport const x = 1;\n`,
      },
      "consumer.ts"
    );
    const tracker = new ResolutionScopeTracker();
    scanImportsForScope(entryFile, tracker, program);
    expect(activated(tracker, entryFile.fileName, "ops")).toEqual(["Range@tc.ts"]);
  });

  it("treats a tag naming only a lib global as unresolved", () => {
    const { program, entryFile } = createProject(
      {
        "range-ops.ts": `/** @syntax-operators Range */\nexport const __m = true;\n`,
        "consumer.ts": `import "./range-ops";\nexport const x = 1;\n`,
      },
      "consumer.ts"
    );
    const tracker = new ResolutionScopeTracker();
    scanImportsForScope(entryFile, tracker, program);
    expect(activated(tracker, entryFile.fileName, "ops")).toEqual([]);
    expect(
      tracker.getUnresolvedSyntaxMarkers(entryFile.fileName).map((u) => [u.name, u.reason])
    ).toEqual([["Range", "unresolved"]]);
  });

  // A `.d.ts` bundler drops the comment on an `export … from` statement, so a
  // tag there works in source and silently activates nothing once published.
  it("records a tag on an export-from statement (it activates, with a warning)", () => {
    const { program, entryFile } = createProject(
      {
        "typeclasses.ts": EQ_DECL,
        "eq-ops.ts": `/** @syntax-operators Eq */\nexport type { Eq } from "./typeclasses";\n`,
        "consumer.ts": `import "./eq-ops";\nexport const x = 1;\n`,
      },
      "consumer.ts"
    );
    const tracker = new ResolutionScopeTracker();
    scanImportsForScope(entryFile, tracker, program);
    expect(activated(tracker, entryFile.fileName, "ops")).toEqual(["Eq@typeclasses.ts"]);
    expect(
      tracker.getUnresolvedSyntaxMarkers(entryFile.fileName).map((u) => [u.name, u.reason])
    ).toEqual([["Eq", "export-declaration"]]);
  });

  it("activates nothing when no marker is imported", () => {
    const { program, entryFile } = createProject(
      {
        "eq-ops.ts": EQ_OPS_MARKER,
        "consumer.ts": `export const x = 1;\n`,
      },
      "consumer.ts"
    );

    const tracker = new ResolutionScopeTracker();
    scanImportsForScope(entryFile, tracker, program);

    expect(activated(tracker, entryFile.fileName, "ops")).toEqual([]);
    expect(activated(tracker, entryFile.fileName, "methods")).toEqual([]);
  });

  it("does not discover markers without a program (registry-only callers)", () => {
    const { entryFile } = createProject(
      {
        "eq-ops.ts": EQ_OPS_MARKER,
        "consumer.ts": `import "./eq-ops";\nexport const x = 1;\n`,
      },
      "consumer.ts"
    );

    const tracker = new ResolutionScopeTracker();
    scanImportsForScope(entryFile, tracker); // no program

    expect(activated(tracker, entryFile.fileName, "ops")).toEqual([]);
  });

  it("respects file-level opt-out", () => {
    const { program, entryFile } = createProject(
      {
        "eq-ops.ts": EQ_OPS_MARKER,
        "consumer.ts": `"use no typesugar";\nimport "./eq-ops";\nexport const x = 1;\n`,
      },
      "consumer.ts"
    );

    const tracker = new ResolutionScopeTracker();
    scanImportsForScope(entryFile, tracker, program);

    const [eq] = tracker.getActivatedOperatorSyntax(entryFile.fileName);
    expect(tracker.isOperatorSyntaxActivated(entryFile.fileName, eq)).toBe(false);
    expect(tracker.isMethodSyntaxActivated(entryFile.fileName, eq)).toBe(false);
  });
});

describe("scanImportsForScope — PEP-052 Wave 6 operator/method marker fallback", () => {
  afterEach(() => {
    clearSyntaxMarkerFallbackRegistry();
  });

  it("activates operator (and, by implication, method) syntax with NO program at all — the in-memory-host case the fallback exists for", () => {
    registerSyntaxMarkerFallback("@typesugar/std/syntax/eq/ops", { operators: [STD_EQ] });

    const { entryFile } = createProject(
      {
        "consumer.ts": `import "@typesugar/std/syntax/eq/ops";\nexport const x = 1;\n`,
      },
      "consumer.ts"
    );

    const tracker = new ResolutionScopeTracker();
    scanImportsForScope(entryFile, tracker); // no program — checker path can't run at all

    expect(tracker.isOperatorSyntaxActivated(entryFile.fileName, STD_EQ)).toBe(true);
    expect(tracker.isMethodSyntaxActivated(entryFile.fileName, STD_EQ)).toBe(true);
    // Another module's `Eq` is not std's.
    expect(
      tracker.isOperatorSyntaxActivated(entryFile.fileName, { module: "other", name: "Eq" })
    ).toBe(false);
  });

  it("activates method-only syntax with no program when only registered as a method fallback", () => {
    registerSyntaxMarkerFallback("@typesugar/std/syntax/eq", { methods: [STD_EQ] });

    const { entryFile } = createProject(
      {
        "consumer.ts": `import "@typesugar/std/syntax/eq";\nexport const x = 1;\n`,
      },
      "consumer.ts"
    );

    const tracker = new ResolutionScopeTracker();
    scanImportsForScope(entryFile, tracker);

    expect(tracker.isMethodSyntaxActivated(entryFile.fileName, STD_EQ)).toBe(true);
    expect(tracker.isOperatorSyntaxActivated(entryFile.fileName, STD_EQ)).toBe(false);
  });

  it("activates nothing for an unregistered specifier (no false positives)", () => {
    registerSyntaxMarkerFallback("@typesugar/std/syntax/eq/ops", { operators: [STD_EQ] });

    const { entryFile } = createProject(
      {
        "consumer.ts": `import "@typesugar/std/syntax/ord/ops";\nexport const x = 1;\n`,
      },
      "consumer.ts"
    );

    const tracker = new ResolutionScopeTracker();
    scanImportsForScope(entryFile, tracker);

    expect(tracker.isOperatorSyntaxActivated(entryFile.fileName, STD_EQ)).toBe(false);
    expect(tracker.isOperatorSyntaxActivated(entryFile.fileName, STD_ORD)).toBe(false);
  });

  it("fills in only imports the checker could not resolve; a resolved module's own tags decide", () => {
    // A fallback for a specifier that resolves is ignored (its tags decide);
    // one for a specifier that doesn't resolve applies.
    registerSyntaxMarkerFallback("./eq-ops", { operators: [STD_ORD] });
    registerSyntaxMarkerFallback("@typesugar/std/syntax/ord/ops", { operators: [STD_ORD] });

    const { program, entryFile } = createProject(
      {
        "eq-ops.ts": EQ_OPS_MARKER,
        "consumer.ts": `import "./eq-ops";\nimport "@typesugar/std/syntax/ord/ops";\nexport const x = 1;\n`,
      },
      "consumer.ts"
    );

    const tracker = new ResolutionScopeTracker();
    scanImportsForScope(entryFile, tracker, program);

    expect(activated(tracker, entryFile.fileName, "ops")).toEqual([
      "Eq@eq-ops.ts", // checker-found, by declaration
      "Ord@@typesugar/std", // fallback, for the import that didn't resolve
    ]);
  });

  it("respects file-level opt-out even when only the fallback would have activated", () => {
    registerSyntaxMarkerFallback("@typesugar/std/syntax/eq/ops", { operators: [STD_EQ] });

    const { entryFile } = createProject(
      {
        "consumer.ts": `"use no typesugar";\nimport "@typesugar/std/syntax/eq/ops";\nexport const x = 1;\n`,
      },
      "consumer.ts"
    );

    const tracker = new ResolutionScopeTracker();
    scanImportsForScope(entryFile, tracker);

    expect(tracker.isOperatorSyntaxActivated(entryFile.fileName, STD_EQ)).toBe(false);
  });
});
