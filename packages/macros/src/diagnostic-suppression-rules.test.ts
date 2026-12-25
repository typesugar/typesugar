import { describe, it, expect, beforeAll } from "vitest";
import * as ts from "typescript";
import * as path from "path";
import { fileURLToPath } from "url";
import {
  createMacroCallChainRule,
  createExtensionMethodCallRule,
  createMatchSwitchRule,
  createContractBlockRule,
  createComprehensionBlockRule,
  createJSDocDeriveImportRule,
  createExtensionImportRule,
  createDerivedDeclarationReferenceRule,
} from "./diagnostic-suppression-rules.js";
import { registerTypeclassMacros } from "./typeclass.js";
import {
  globalRegistry,
  globalResolutionScope,
  defineLabeledBlockMacro,
  defineAttributeMacro,
  type DiagnosticSuppressionRule,
} from "@typesugar/core";

// PEP-066 §6: a label means a macro only through the file's imports, resolved
// to a REGISTERED label macro (by package and export name). @typesugar/macros
// can't import @typesugar/std or @typesugar/contracts (they depend on it), so
// register stand-ins with the real macros' names, labels and syntax modules;
// the rules key on those, never on expansion.
for (const def of [
  defineLabeledBlockMacro({
    name: "matchSwitch",
    label: "match",
    statement: "switch",
    syntaxModule: "@typesugar/std/syntax/match",
    expand: (_ctx, main) => main,
  }),
  defineLabeledBlockMacro({
    name: "letYield",
    label: ["let", "seq"],
    continuationLabels: ["yield", "pure", "return"],
    syntaxModule: "@typesugar/std/syntax/do",
    expand: (_ctx, main) => main,
  }),
  defineLabeledBlockMacro({
    name: "parYield",
    label: ["par", "all"],
    continuationLabels: ["yield", "pure"],
    syntaxModule: "@typesugar/std/syntax/do",
    expand: (_ctx, main) => main,
  }),
  defineAttributeMacro({
    name: "contract",
    module: "@typesugar/contracts",
    validTargets: ["function", "method"],
    triggerLabels: ["requires", "ensures", "assert"],
    syntaxModule: "@typesugar/contracts/syntax",
    expand: (_ctx, _decorator, target) => target,
  }),
]) {
  globalRegistry.register(def);
}

/**
 * Build an in-memory Program for `code` and return its semantic diagnostics.
 * `noLib`/`noResolve` keep it self-contained. The MacroCallChain rule accepts an
 * unresolvable `match` import when its specifier is `@typesugar/std`.
 */
function diagnose(code: string, fileName = "t.ts") {
  const sf = ts.createSourceFile(fileName, code, ts.ScriptTarget.Latest, true);
  const host: ts.CompilerHost = {
    getSourceFile: (fn) => (fn === fileName ? sf : undefined),
    getDefaultLibFileName: () => "lib.d.ts",
    writeFile: () => {},
    getCurrentDirectory: () => "",
    getCanonicalFileName: (fn) => fn,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => "\n",
    fileExists: (fn) => fn === fileName,
    readFile: (fn) => (fn === fileName ? code : undefined),
  };
  const program = ts.createProgram([fileName], { noLib: true, noResolve: true }, host);
  return {
    sf,
    program,
    checker: program.getTypeChecker(),
    diags: program.getSemanticDiagnostics(sf),
  };
}

describe("ExtensionMethodCall diagnostic suppression rule — typeclass instance method sugar (PEP-033 N3)", () => {
  const rule = createExtensionMethodCallRule();

  beforeAll(() => {
    // Populate the typeclass registry so getTypeclassesForMethod("equals") finds Eq.
    registerTypeclassMacros();
    // The transformer rewrites `p.equals(q)` only where Eq method syntax is
    // activated (an `@typesugar/std/syntax/eq` import), so the rule does too.
    globalResolutionScope.activateMethodSyntax("t.ts", { name: "Eq" });
  });

  function ts2339(code: string, fileName?: string) {
    const { sf, checker, diags } = diagnose(code, fileName);
    return {
      sf,
      checker,
      diags: diags.filter(
        (d) =>
          d.code === 2339 &&
          /Property '([^']+)' does not exist/.test(
            typeof d.messageText === "string" ? d.messageText : d.messageText.messageText
          )
      ),
    };
  }

  it("suppresses TS2339 for `.equals` on a @derive(Eq)-decorated class", () => {
    const code = [
      `import type { Eq } from "typesugar";`,
      `@derive(Eq)`,
      `class Point { constructor(public x: number) {} }`,
      `declare const p1: Point, p2: Point;`,
      `const r = p1.equals(p2);`,
    ].join("\n");
    const { sf, checker, diags } = ts2339(code);
    const equalsDiag = diags.find((d) =>
      (typeof d.messageText === "string" ? d.messageText : d.messageText.messageText).includes(
        "'equals'"
      )
    );
    expect(equalsDiag).toBeDefined();
    expect(rule.shouldSuppress(equalsDiag!, checker, sf)).toBe(true);
  });

  it("suppresses TS2339 for `.equals` on a JSDoc @derive(Eq) interface", () => {
    const code = [
      `import type { Eq } from "typesugar";`,
      `/** @derive(Eq) */`,
      `interface User { id: number }`,
      `declare const u1: User, u2: User;`,
      `const r = u1.equals(u2);`,
    ].join("\n");
    const { sf, checker, diags } = ts2339(code);
    const equalsDiag = diags.find((d) =>
      (typeof d.messageText === "string" ? d.messageText : d.messageText.messageText).includes(
        "'equals'"
      )
    );
    expect(equalsDiag).toBeDefined();
    expect(rule.shouldSuppress(equalsDiag!, checker, sf)).toBe(true);
  });

  it("does NOT suppress `.equals` on a @derive(Eq) type where Eq method syntax isn't activated", () => {
    // No `@typesugar/std/syntax/eq` import: the transformer leaves
    // `u1.equals(u2)` as written (a TypeError at run time), so the error stays.
    const code = [
      `import type { Eq } from "typesugar";`,
      `/** @derive(Eq) */`,
      `interface User { id: number }`,
      `declare const u1: User, u2: User;`,
      `const r = u1.equals(u2);`,
    ].join("\n");
    const { sf, checker, diags } = ts2339(code, "derive-eq-not-activated.ts");
    const equalsDiag = diags.find((d) =>
      (typeof d.messageText === "string" ? d.messageText : d.messageText.messageText).includes(
        "'equals'"
      )
    );
    expect(equalsDiag).toBeDefined();
    expect(rule.shouldSuppress(equalsDiag!, checker, sf)).toBe(false);
  });

  it("does NOT suppress `.equals` on a type that doesn't derive Eq", () => {
    const code = [
      `class Plain { constructor(public x: number) {} }`,
      `declare const p: Plain;`,
      `const r = p.equals(p);`,
    ].join("\n");
    const { sf, checker, diags } = ts2339(code);
    const equalsDiag = diags.find((d) =>
      (typeof d.messageText === "string" ? d.messageText : d.messageText.messageText).includes(
        "'equals'"
      )
    );
    expect(equalsDiag).toBeDefined();
    expect(rule.shouldSuppress(equalsDiag!, checker, sf)).toBe(false);
  });
});

describe("ExtensionMethodCall: method-syntax activation read from the program (typesugar check)", () => {
  // `typesugar check` filters diagnostics BEFORE it runs the transform, so
  // the global activation scope has no entry for the file yet; the rule
  // reads the activation from the file's imports as the transform does.
  const rule = createExtensionMethodCallRule();
  beforeAll(() => registerTypeclassMacros());

  function realProgram(code: string, name: string) {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const fileName = path.join(here, `__${name}__.ts`);
    const options: ts.CompilerOptions = {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      strict: true,
      skipLibCheck: true,
      types: [],
    };
    const host = ts.createCompilerHost(options);
    const readFile = host.readFile.bind(host);
    const fileExists = host.fileExists.bind(host);
    const getSourceFile = host.getSourceFile.bind(host);
    host.readFile = (f) => (f === fileName ? code : readFile(f));
    host.fileExists = (f) => f === fileName || fileExists(f);
    host.getSourceFile = (f, v, ...rest) =>
      f === fileName ? ts.createSourceFile(f, code, v, true) : getSourceFile(f, v, ...rest);
    const program = ts.createProgram([fileName], options, host);
    const sf = program.getSourceFile(fileName)!;
    const diags = program
      .getSemanticDiagnostics(sf)
      .filter(
        (d) =>
          d.code === 2339 && ts.flattenDiagnosticMessageText(d.messageText, "").includes("'equals'")
      );
    return { program, sf, checker: program.getTypeChecker(), diags };
  }

  const derived = [
    `import type { Eq } from "typesugar";`,
    `/** @derive(Eq) */`,
    `interface P { x: number }`,
    `declare const p: P;`,
    `export const r = p.equals(p);`,
  ];

  it("suppresses with the activation import, nothing in the global scope", () => {
    const { program, sf, checker, diags } = realProgram(
      [`import "@typesugar/std/syntax/eq";`, ...derived].join("\n"),
      "activated-by-import"
    );
    expect(globalResolutionScope.isMethodSyntaxActivated(sf.fileName, { name: "Eq" })).toBe(false);
    expect(diags).toHaveLength(1);
    expect(rule.shouldSuppress(diags[0], checker, sf, { program })).toBe(true);
  });

  it("does not suppress without it", () => {
    const { program, sf, checker, diags } = realProgram(derived.join("\n"), "not-activated");
    expect(diags).toHaveLength(1);
    expect(rule.shouldSuppress(diags[0], checker, sf, { program })).toBe(false);
  });
});

describe("ExtensionMethodCall: a typeclass the file itself defines (typesugar check)", () => {
  // The rule mapped a method name to typeclasses through the standard
  // definitions only, so `.show()` for a `/** @typeclass */ interface Show`
  // declared in the file was a TS2339 under `typesugar check` (typeclass
  // package example), although the transform rewrites it.
  const rule = createExtensionMethodCallRule();
  beforeAll(() => registerTypeclassMacros());

  function realProgram(code: string, name: string) {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const fileName = path.join(here, `__${name}__.ts`);
    const options: ts.CompilerOptions = {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      strict: true,
      skipLibCheck: true,
      types: [],
    };
    const host = ts.createCompilerHost(options);
    const readFile = host.readFile.bind(host);
    const fileExists = host.fileExists.bind(host);
    const getSourceFile = host.getSourceFile.bind(host);
    host.readFile = (f) => (f === fileName ? code : readFile(f));
    host.fileExists = (f) => f === fileName || fileExists(f);
    host.getSourceFile = (f, v, ...rest) =>
      f === fileName ? ts.createSourceFile(f, code, v, true) : getSourceFile(f, v, ...rest);
    const program = ts.createProgram([fileName], options, host);
    const sf = program.getSourceFile(fileName)!;
    const diags = program
      .getSemanticDiagnostics(sf)
      .filter(
        (d) =>
          d.code === 2339 && ts.flattenDiagnosticMessageText(d.messageText, "").includes("'show'")
      );
    return { program, sf, checker: program.getTypeChecker(), diags };
  }

  const showTc = [`/** @typeclass */`, `interface Show<A> { show(a: A): string; }`];

  it("suppresses on a type deriving the file's own typeclass", () => {
    const { program, sf, checker, diags } = realProgram(
      [
        ...showTc,
        `/** @derive(Show) */`,
        `interface User { id: number }`,
        `declare const u: User;`,
        `export const r = u.show();`,
      ].join("\n"),
      "own-tc-derived"
    );
    expect(diags).toHaveLength(1);
    expect(rule.shouldSuppress(diags[0], checker, sf, { program })).toBe(true);
  });

  it("suppresses on a primitive with an @impl of the file's own typeclass", () => {
    const { program, sf, checker, diags } = realProgram(
      [
        ...showTc,
        `/** @impl Show<number> */`,
        `const numberShow: Show<number> = { show: (n) => String(n) };`,
        `const seven: number = 7;`,
        `export const r = seven.show();`,
      ].join("\n"),
      "own-tc-primitive"
    );
    expect(diags).toHaveLength(1);
    expect(rule.shouldSuppress(diags[0], checker, sf, { program })).toBe(true);
  });

  it("does not suppress when nothing provides it", () => {
    const { program, sf, checker, diags } = realProgram(
      [
        ...showTc,
        `interface User { id: number }`,
        `declare const u: User;`,
        `export const r = u.show();`,
      ].join("\n"),
      "own-tc-none"
    );
    expect(diags).toHaveLength(1);
    expect(rule.shouldSuppress(diags[0], checker, sf, { program })).toBe(false);
  });
});

describe("ExtensionMethodCall diagnostic suppression rule — typeclass method sugar over primitives (PEP-052)", () => {
  const rule = createExtensionMethodCallRule();

  beforeAll(() => {
    registerTypeclassMacros();
  });

  function ts2339(code: string, fileName: string) {
    const fs2339Code = code;
    const sf = ts.createSourceFile(fileName, fs2339Code, ts.ScriptTarget.Latest, true);
    const host: ts.CompilerHost = {
      getSourceFile: (fn) => (fn === fileName ? sf : undefined),
      getDefaultLibFileName: () => "lib.d.ts",
      writeFile: () => {},
      getCurrentDirectory: () => "",
      getCanonicalFileName: (fn) => fn,
      useCaseSensitiveFileNames: () => true,
      getNewLine: () => "\n",
      fileExists: (fn) => fn === fileName,
      readFile: (fn) => (fn === fileName ? fs2339Code : undefined),
    };
    const program = ts.createProgram([fileName], { noLib: true, noResolve: true }, host);
    const diags = program
      .getSemanticDiagnostics(sf)
      .filter(
        (d) =>
          d.code === 2339 &&
          /Property '([^']+)' does not exist/.test(
            typeof d.messageText === "string" ? d.messageText : d.messageText.messageText
          )
      );
    return { sf, program, checker: program.getTypeChecker(), diags };
  }

  it("suppresses TS2339 for `.equals` on a number when Eq method syntax is activated and an Eq<number> is in scope", () => {
    const fileName = "primitive-eq-on.ts";
    globalResolutionScope.activateMethodSyntax(fileName, { name: "Eq" });

    const code = [
      `/** @typeclass */`,
      `interface Eq<A> { equals(a: A, b: A): boolean }`,
      `/** @impl Eq<number> */`,
      `const eqNum = { equals: (a: number, b: number) => a === b };`,
      `declare const n: number;`,
      `const r = n.equals(5);`,
      `const lit = (7).equals(7);`,
    ].join("\n");
    const { sf, checker, diags, program } = ts2339(code, fileName);
    const equalsDiags = diags.filter((d) =>
      (typeof d.messageText === "string" ? d.messageText : d.messageText.messageText).includes(
        "'equals'"
      )
    );
    expect(equalsDiags).toHaveLength(2);
    for (const d of equalsDiags) {
      expect(rule.shouldSuppress(d, checker, sf, { program })).toBe(true);
    }
  });

  it("does NOT suppress `.equals` on a number with Eq method syntax activated but no Eq<number> in scope", () => {
    // `import "@typesugar/std/syntax/eq"` without importing an instance: the
    // transformer finds none and leaves `n.equals(5)` as written, so `build`
    // emitted a TypeError at run time while `check` reported TS2339. The
    // rule now resolves the instance as the rewrite does.
    const fileName = "primitive-eq-no-instance.ts";
    globalResolutionScope.activateMethodSyntax(fileName, { name: "Eq" });

    const code = `declare const n: number;\nconst r = n.equals(5);`;
    const { sf, checker, diags, program } = ts2339(code, fileName);
    const equalsDiag = diags.find((d) =>
      (typeof d.messageText === "string" ? d.messageText : d.messageText.messageText).includes(
        "'equals'"
      )
    );
    expect(equalsDiag).toBeDefined();
    expect(rule.shouldSuppress(equalsDiag!, checker, sf, { program })).toBe(false);
  });

  it("does NOT suppress `.equals` on a number without the Eq syntax-activation import", () => {
    const fileName = "primitive-eq-off.ts";
    // Deliberately not calling activateMethodSyntax — mirrors a file that
    // never imported @typesugar/std/syntax/eq.

    const code = `declare const n: number;\nconst r = n.equals(5);`;
    const { sf, checker, diags } = ts2339(code, fileName);
    const equalsDiag = diags.find((d) =>
      (typeof d.messageText === "string" ? d.messageText : d.messageText.messageText).includes(
        "'equals'"
      )
    );
    expect(equalsDiag).toBeDefined();
    expect(rule.shouldSuppress(equalsDiag!, checker, sf)).toBe(false);
  });
});

describe("MacroCallChain diagnostic suppression rule — TS18004 (PEP-033 N2)", () => {
  const rule = createMacroCallChainRule();

  it("includes 18004 in its error codes", () => {
    expect(rule.errorCodes).toContain(18004);
  });

  it("suppresses TS18004 on pattern-binding shorthand inside a match() chain", () => {
    // noResolve: the import stays unresolved, so the rule decides by the
    // import specifier — as the transformer's name-and-import fallback does.
    const code = [
      `import { match } from "@typesugar/std";`,
      `type Shape = { kind: "circle"; r: number } | { kind: "square"; s: number };`,
      `function area(sh: Shape): number {`,
      `  return match(sh)`,
      `    .case({ kind: "circle", r }).then(Math.PI * r ** 2)`,
      `    .case({ kind: "square", s }).then(s ** 2)`,
      `    .else(0);`,
      `}`,
    ].join("\n");

    const { sf, checker, diags } = diagnose(code);
    const shorthand18004 = diags.filter((d) => d.code === 18004);
    expect(shorthand18004.length).toBeGreaterThan(0); // sanity: the source really triggers it
    for (const d of shorthand18004) {
      expect(rule.shouldSuppress(d, checker, sf)).toBe(true);
    }
  });

  it("does NOT suppress a genuine TS18004 outside any match chain", () => {
    const code = `const obj = { kind: "circle", r };`;
    const { sf, checker, diags } = diagnose(code);
    const shorthand18004 = diags.filter((d) => d.code === 18004);
    expect(shorthand18004.length).toBeGreaterThan(0);
    for (const d of shorthand18004) {
      expect(rule.shouldSuppress(d, checker, sf)).toBe(false);
    }
  });

  it("does NOT suppress TS18004 inside a chain whose match is a local function", () => {
    const code = [
      `declare function match(x: unknown): any;`,
      `type Shape = { kind: "circle"; r: number };`,
      `function area(sh: Shape): number {`,
      `  return match(sh).case({ kind: "circle", r }).then(r).else(0);`,
      `}`,
    ].join("\n");
    const { sf, checker, diags } = diagnose(code);
    const shorthand18004 = diags.filter((d) => d.code === 18004);
    expect(shorthand18004.length).toBeGreaterThan(0);
    for (const d of shorthand18004) {
      expect(rule.shouldSuppress(d, checker, sf)).toBe(false);
    }
  });
});

describe("@typesugar/type-system newtypes need no diagnostic suppression", () => {
  // A NewtypeAssignment suppression rule used to hide a spurious TS2345 on
  // `wrap<UserId>(42)` that the OLD
  // `UnwrapNewtype<T> = T extends Newtype<infer Base, string> ? Base : T`
  // produced. Since 6a99751a the real type reads a phantom `[__base]` slot, so
  // TypeScript itself accepts every constructor call, and the rule was
  // removed (2026-10). With NO suppression rule registered, the real library
  // produces no spurious TS2345 and still reports the real errors.
  const newtypeModule = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../type-system/src/newtype.ts"
  );
  const code = `
import { wrap, unwrap, newtypeCtor, validatedNewtype, type Newtype } from ${JSON.stringify(newtypeModule)};
type UserId = Newtype<number, "UserId">;
type Email = Newtype<string, "Email">;
export const a: UserId = wrap<UserId>(42);
const U = newtypeCtor<UserId>();
export const b: UserId = U(7);
const E = validatedNewtype<Email>((s) => s.includes("@"));
export const e: Email = E("a@b");
export const n: number = unwrap(a);
export const bad1: UserId = 42;
export const bad2 = U("x");
`;

  function check() {
    const fileName = path.join(path.dirname(newtypeModule), "__newtype_rule_probe__.ts");
    const options: ts.CompilerOptions = {
      strict: true,
      noEmit: true,
      skipLibCheck: true,
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      allowImportingTsExtensions: true,
    };
    const host = ts.createCompilerHost(options);
    const orig = { getSourceFile: host.getSourceFile, fileExists: host.fileExists };
    host.getSourceFile = (fn, lv, ...rest) =>
      fn === fileName
        ? ts.createSourceFile(fn, code, lv, true)
        : orig.getSourceFile.call(host, fn, lv, ...rest);
    host.fileExists = (fn) => fn === fileName || orig.fileExists.call(host, fn);
    const program = ts.createProgram([fileName], options, host);
    const sf = program.getSourceFile(fileName)!;
    const diags = ts.getPreEmitDiagnostics(program, sf);
    const line = (d: ts.Diagnostic) =>
      code.split("\n")[sf.getLineAndCharacterOfPosition(d.start!).line];
    return { diags, checker: program.getTypeChecker(), sf, line };
  }

  it("wrap / newtypeCtor / validatedNewtype type-check with no rule registered", () => {
    // Raw checker output: no suppression rule is consulted at all.
    const { diags, line } = check();
    const summary = diags.map((d) => `TS${d.code}: ${line(d).trim()}`);
    // Exactly the two real errors, and no TS2345 on any constructor argument.
    expect(summary).toEqual([
      "TS2322: export const bad1: UserId = 42;",
      'TS2345: export const bad2 = U("x");',
    ]);
  });
});

describe("a bound name that TypeScript has more to say about than TS2304", () => {
  // "Cannot find name" has a form for each thing the name resembles: `progress`
  // is TS2552 ("Did you mean 'onprogress'?") with the DOM's types, `module` and
  // `test` are TS2591 and TS2593 without Node's and a test runner's. Only the
  // plain form was known, so `.case({ progress })` failed the check.
  it("covers every form this TypeScript has, but the one about `await`", () => {
    const messages = (ts as unknown as { Diagnostics: Record<string, ts.DiagnosticMessage> })
      .Diagnostics;
    const forms = Object.values(messages)
      .filter((m) => m.message.startsWith("Cannot find name '{0}'"))
      .map((m) => m.code)
      .filter((code) => code !== 2311);
    expect(forms.length).toBeGreaterThan(10);
    for (const rule of [
      createMacroCallChainRule(),
      createMatchSwitchRule(),
      createContractBlockRule(),
      createComprehensionBlockRule(),
      createDerivedDeclarationReferenceRule(),
    ]) {
      expect(rule.errorCodes, rule.name).toEqual(expect.arrayContaining(forms));
    }
  });

  const here = path.dirname(fileURLToPath(import.meta.url));
  const std = path.resolve(here, "../../std/src");

  /**
   * The errors of `code`, written next to `std/src/index.ts`, whose message has
   * `about` in it: their codes, and the text of those `rule` lets through.
   */
  function check(rule: DiagnosticSuppressionRule, code: string, about = /find name/) {
    const fileName = path.join(std, "__resembling_name_probe__.ts");
    const options: ts.CompilerOptions = {
      strict: true,
      noEmit: true,
      skipLibCheck: true,
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      types: [],
    };
    const host = ts.createCompilerHost(options);
    const orig = { getSourceFile: host.getSourceFile, fileExists: host.fileExists };
    host.getSourceFile = (fn, lv, ...rest) =>
      fn === fileName
        ? ts.createSourceFile(fn, code, lv, true)
        : orig.getSourceFile.call(host, fn, lv, ...rest);
    host.fileExists = (fn) => fn === fileName || orig.fileExists.call(host, fn);
    const program = ts.createProgram([fileName], options, host);
    const sf = program.getSourceFile(fileName)!;
    const diags = program
      .getSemanticDiagnostics(sf)
      .filter((d) => about.test(ts.flattenDiagnosticMessageText(d.messageText, "\n")));
    return {
      codes: [...new Set(diags.map((d) => d.code))].sort((a, b) => a - b),
      reported: diags
        .filter((d) => !rule.shouldSuppress(d, program.getTypeChecker(), sf, { program }))
        .map((d) => code.slice(d.start!, d.start! + d.length!)),
    };
  }

  const JOB = `type Job = { kind: "run"; progress: number; module: string; test: string } | { kind: "idle" };
`;

  it("suppresses them for the names an arm of match() binds, and no others", () => {
    expect(
      check(
        createMacroCallChainRule(),
        `import { match } from "./macros/match-runtime.js";
${JOB}export const f = (job: Job) =>
  match(job)
    .case({ kind: "run", progress, module, test })
    .then(\`\${progress} \${module} \${test}\`)
    .case({ kind: "idle" })
    .then(\`\${progress} \${module} \${test}\`);
`
      )
    ).toEqual({ codes: [2552, 2591, 2593], reported: ["progress", "module", "test"] });
  });

  it("suppresses them for the names a case of a match: switch binds, and no others", () => {
    expect(
      check(
        createMatchSwitchRule(),
        `import "./syntax/match.js";
${JOB}export function f(job: Job): string {
  match: switch (job) {
    case { kind: "run", progress, module, test }:
      return \`\${progress} \${module} \${test}\`;
    case { kind: "idle" }:
      return \`\${progress} \${module} \${test}\`;
  }
}
`
      )
    ).toEqual({ codes: [2552, 2591, 2593], reported: ["progress", "module", "test"] });
  });

  it("suppresses them for the names a comprehension binds, and no others", () => {
    expect(
      check(
        createComprehensionBlockRule(),
        `import "./syntax/do.js";
declare function load(): Promise<string>;
export function f() {
  let: {
    progress << load();
    module << load();
    test << load();
  }
  yield: progress + module + test;
}
export const g = () => progress + module + test;
`
      )
    ).toEqual({ codes: [2552, 2591, 2593], reported: ["progress", "module", "test"] });
  });

  it("suppresses them for a pattern's wildcard `_`, and nowhere else", () => {
    expect(
      check(
        createMacroCallChainRule(),
        `import { match } from "./macros/match-runtime.js";
export const f = (x: [string, number]) => match(x).case([_, n]).then(n).else(0);
export const g = (n: number) => match(n).case(0).then(_).case(_).then(1);
`
      )
    ).toEqual({ codes: [2304], reported: ["_"] });
    expect(
      check(
        createMatchSwitchRule(),
        `import "./syntax/match.js";
${JOB}export function f(job: Job): unknown {
  match: switch (job) {
    case { kind: "run", progress: _ }:
      return _;
    case _ && job.kind === "idle":
      return 0;
  }
}
`
      )
    ).toEqual({ codes: [2304], reported: ["_"] });
  });

  it("takes `_` in a shorthand property for a name, which it binds", () => {
    expect(
      check(
        createMacroCallChainRule(),
        `import { match } from "./macros/match-runtime.js";
export const f = (x: { _: number }) => match(x).case({ _ }).then(_).else(0);
export const g = _;
`,
        /find name|No value exists/
      )
    ).toEqual({ codes: [2304, 18004], reported: ["_"] });
  });

  it("suppresses what is said of a name that is a type, and nowhere else", () => {
    const types = `import type { Destructure } from "./typeclasses/destructure.js";
type Job = { number: number; string: string; Destructure: string };
`;
    const code = (rule: DiagnosticSuppressionRule, body: string) =>
      check(rule, types + body, /only refers to a type|import type|No value exists/);
    expect(
      code(
        createMacroCallChainRule(),
        `import { match } from "./macros/match-runtime.js";
export const f = (j: Job) => match(j).case({ number, string, Destructure }).then([number, string, Destructure]).else([]);
export const g = () => [number, string];
`
      )
    ).toMatchObject({ reported: ["number", "string"] });
    expect(
      code(
        createMatchSwitchRule(),
        `import "./syntax/match.js";
export function f(j: Job): unknown {
  match: switch (j) {
    case { number, string, Destructure }:
      return [number, string, Destructure];
  }
}
export const g = () => [number, string];
`
      )
    ).toMatchObject({ reported: ["number", "string"] });
  });

  const IMPLICIT = /implicitly has/;

  it("suppresses an untyped callback parameter that gets its type from a bound name, and no other", () => {
    expect(
      check(
        createComprehensionBlockRule(),
        `import { match } from "./macros/match-runtime.js";
import "./syntax/match.js";
type Block = { kind: "table"; rows: string[][] } | { kind: "text"; text: string };
declare function call(f: unknown): string[];
export const f = (b: Block) =>
  match(b)
    .case({ kind: "table", rows })
    .then(rows.map((fluent) => fluent.map((inner) => inner)))
    .case({ kind: "text", text })
    .then(call((passed) => text));
export const g = (b: Block) => match(b).case({ kind: "table" }).as(all).then(all.rows.map((whole) => whole)).else([]);
export function h(b: Block): unknown {
  match: switch (b) {
    case { kind: "table", rows }:
      return rows.map((inSwitch) => inSwitch);
    case { kind: "text" }:
      return call((other) => other);
  }
}
export function i(b: Block) {
  const found = match(b).case({ kind: "table", rows }).then(rows).else([]);
  return found.map((ofValue) => ofValue);
}
declare const loose: any;
export const j = (b: Block) =>
  match(b)
    .case({ kind: "table", rows })
    .then(call(loose.each((rows) => rows.map((shadowed) => shadowed))))
    .else([]);
`,
        IMPLICIT
      )
    ).toEqual({ codes: [7006], reported: ["passed", "other", "rows", "shadowed"] });
  });

  it("suppresses 'referenced in its own initializer' for a declaration that has a bound name", () => {
    expect(
      check(
        createMacroCallChainRule(),
        `import { match } from "./macros/match-runtime.js";
type Block = { kind: "table"; rows: string[][] } | { kind: "code"; run: () => string };
export function f(b: Block) {
  const rows = match(b).case({ kind: "table", rows }).then(rows).else([]);
  return rows.length;
}
export function run(b: Block) {
  return match(b).case({ kind: "code", run }).then(run()).else("");
}
export const circular = [circular];
`,
        IMPLICIT
      )
    ).toEqual({ codes: [7022, 7023], reported: ["circular"] });
  });

  it("suppresses it for every way the cycle can go through a bound name", () => {
    expect(
      check(
        createMacroCallChainRule(),
        `import { match } from "./macros/match-runtime.js";
import "./syntax/match.js";
type Block = { kind: "table"; rows: string[][] } | { kind: "text"; text: string };
export function pattern(b: Block) {
  const { rows } = match(b).case({ kind: "table", rows }).then({ rows }).else({ rows: [] });
  return rows;
}
export function loop(b: Block) {
  for (const rows of match(b).case({ kind: "table", rows }).then(rows).else([])) console.log(rows);
}
export function called(b: Block) {
  const describe = (block: Block) => match(block).case({ kind: "text", text }).then(text).else("");
  const text = describe(b);
  return text;
}
export function inSwitch(b: Block) {
  const text = (() => {
    match: switch (b) {
      case { kind: "text", text }:
        return text;
      default:
        return "";
    }
  })();
  return text;
}
export function real() {
  const one = () => two();
  const two = () => one();
  return one;
}
`,
        IMPLICIT
      ).reported
    ).toEqual(["one", "two"]);
  });
});

describe("MacroCallChain — 'possibly null' on a chain continued after a nullish arm (F20)", () => {
  // With the typed fluent chain in @typesugar/std (it used to be `never`), an
  // arm whose result may be null/undefined, followed by more arms, makes the
  // chain "possibly null" to the checker (the result type can't carry the
  // chain's methods on its nullish part). The macro consumes the chain, so
  // typesugar's own checks hide exactly that error, on that receiver.
  const rule = createMacroCallChainRule();
  const runtimeModule = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../std/src/macros/match-runtime.ts"
  );

  function check(code: string) {
    const fileName = path.join(path.dirname(runtimeModule), "__match_chain_probe__.ts");
    const full = `import { match } from "./match-runtime.js";\n${code}`;
    const options: ts.CompilerOptions = {
      strict: true,
      noEmit: true,
      skipLibCheck: true,
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      types: [],
    };
    const host = ts.createCompilerHost(options);
    const orig = { getSourceFile: host.getSourceFile, fileExists: host.fileExists };
    host.getSourceFile = (fn, lv, ...rest) =>
      fn === fileName
        ? ts.createSourceFile(fn, full, lv, true)
        : orig.getSourceFile.call(host, fn, lv, ...rest);
    host.fileExists = (fn) => fn === fileName || orig.fileExists.call(host, fn);
    const program = ts.createProgram([fileName], options, host);
    const sf = program.getSourceFile(fileName)!;
    return { sf, checker: program.getTypeChecker(), diags: program.getSemanticDiagnostics(sf) };
  }

  it("suppresses TS2531 on the receiver of the next .case()", () => {
    const { sf, checker, diags } = check(
      `declare const k: "a" | "b" | "c";\n` +
        `export const r = match(k).case("a").then(null).case("b").then(undefined).case("c").then(1);\n`
    );
    const nullish = diags.filter((d) => [2531, 2532, 2533, 18047, 18048, 18049].includes(d.code));
    expect(nullish.length).toBeGreaterThan(0); // sanity: the stub types really report it
    expect(rule.errorCodes).toEqual(expect.arrayContaining(nullish.map((d) => d.code)));
    for (const d of nullish) expect(rule.shouldSuppress(d, checker, sf)).toBe(true);
  });

  it("does NOT suppress a genuine 'possibly null' outside a match chain", () => {
    const { sf, checker, diags } = check(
      `declare const o: { case(): number } | null;\nexport const n = o.case();\n`
    );
    const nullish = diags.filter((d) => [2531, 18047].includes(d.code));
    expect(nullish.length).toBe(1);
    expect(rule.shouldSuppress(nullish[0], checker, sf)).toBe(false);
  });

  // A pattern name that also names an outer declaration: as written, its
  // uses in the arm resolve to THAT declaration, so TypeScript checks them
  // against its type. The macro declares the name (`const len = _s.len`), so
  // those errors are not about the code that runs; the expanded check
  // (strict-check.ts, MacroCallChain is a blind-spot rule) checks the uses
  // against the binding. Same approach as ComprehensionBlock's shadowed names.
  it("a pattern name shadowing an outer declaration: the errors from that declaration's type are hidden", () => {
    const { sf, checker, diags } =
      check(`type Seg = { kind: "dot" } | { kind: "line"; len: number; tag: string };
const tag = 5;
export function len(s: Seg): number {
  return match(s).case({ kind: "dot" }).then(0).case({ kind: "line", len }).then(len + 1);
}
export const up = (s: Seg) => match(s).case({ kind: "line", tag }).then(tag.trim()).else("");
export const outside = len + 1;
export const other = (s: Seg) => match(s).case({ kind: "line", len: n }).then(tag.trim()).else("");
`);
    const at = (d: ts.Diagnostic) =>
      `TS${d.code} ${sf.text.slice(d.start!, d.start! + d.length!)} @${sf.getLineAndCharacterOfPosition(d.start!).line}`;
    // Sanity: the source really reports them (lines count from the import).
    expect(diags.map(at)).toEqual(
      expect.arrayContaining([
        "TS2365 len + 1 @4",
        "TS2339 trim @6",
        "TS2365 len + 1 @7",
        "TS2339 trim @8",
      ])
    );
    // Outside any chain, and `tag` in an arm that binds `n` (not `tag`):
    // still reported.
    const kept = diags.filter((d) => !rule.shouldSuppress(d, checker, sf)).map(at);
    expect(kept).toEqual(["TS2365 len + 1 @7", "TS2339 trim @8"]);
  });

  it("does NOT suppress 'possibly null' inside an arm's own result expression", () => {
    const { sf, checker, diags } = check(
      `declare const k: "a" | "b";\ndeclare const o: { n: number } | null;\n` +
        `export const r = match(k).case("a").then(o.n).else(0);\n`
    );
    const nullish = diags.filter((d) => [2531, 18047].includes(d.code));
    expect(nullish.length).toBe(1);
    expect(rule.shouldSuppress(nullish[0], checker, sf)).toBe(false);
  });
});

describe("MatchSwitch — names bound by a match: switch case (F21)", () => {
  const rule = createMatchSwitchRule();
  const markerDir = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../std/src/syntax"
  );

  function check(code: string, options: ts.CompilerOptions = {}) {
    const fileName = path.join(markerDir, "__match_switch_probe__.ts");
    const compilerOptions: ts.CompilerOptions = {
      strict: true,
      noEmit: true,
      skipLibCheck: true,
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      types: [],
      ...options,
    };
    const host = ts.createCompilerHost(compilerOptions);
    const orig = { getSourceFile: host.getSourceFile, fileExists: host.fileExists };
    host.getSourceFile = (fn, lv, ...rest) =>
      fn === fileName
        ? ts.createSourceFile(fn, code, lv, true)
        : orig.getSourceFile.call(host, fn, lv, ...rest);
    host.fileExists = (fn) => fn === fileName || orig.fileExists.call(host, fn);
    const program = ts.createProgram([fileName], compilerOptions, host);
    const sf = program.getSourceFile(fileName)!;
    const diags = program.getSemanticDiagnostics(sf);
    const suppressed = (d: ts.Diagnostic) =>
      rule.shouldSuppress(d, program.getTypeChecker(), sf, { program });
    const text = (d: ts.Diagnostic) => code.slice(d.start!, d.start! + d.length!);
    return { diags, suppressed, text };
  }

  const GEOMETRY = `type Geometry =
  | { type: "Point"; coordinates: number[] }
  | { type: "LineString"; coordinates: number[][] };
`;

  it("suppresses TS2304/TS18004 for a case's own bindings, in its pattern and statements", () => {
    const { diags, suppressed, text } = check(`import "./match.js";
${GEOMETRY}
export function f(geom: Geometry): number {
  match: switch (geom) {
    case { type: "Point", coordinates: [x, y] }:
      return x + y;
    case { type: "LineString", coordinates }:
      return coordinates.length;
  }
}
`);
    const binders = diags.filter((d) => d.code === 2304 || d.code === 18004);
    expect(binders.map(text).sort()).toEqual(["coordinates", "coordinates", "x", "x", "y", "y"]);
    for (const d of binders) expect(suppressed(d)).toBe(true);
  });

  it("does NOT suppress a name bound by a different case, or an unknown value case", () => {
    const { diags, suppressed, text } = check(`import "./match.js";
${GEOMETRY}
export function f(geom: Geometry): number {
  match: switch (geom) {
    case { type: "Point", coordinates: [x] }:
      return x;
    case { type: "LineString" }:
      return x;
    case typo:
      return 0;
  }
}
`);
    const reported = diags.filter((d) => d.code === 2304 && !suppressed(d)).map(text);
    expect(reported).toEqual(["x", "typo"]);
  });

  it("does NOT suppress anything in a file that doesn't activate match:", () => {
    const { diags, suppressed } = check(`${GEOMETRY}
export function f(geom: Geometry): number {
  match: switch (geom) {
    case { type: "Point", coordinates: [x] }:
      return x;
  }
  return 0;
}
`);
    const binders = diags.filter((d) => d.code === 2304);
    expect(binders.length).toBe(2);
    for (const d of binders) expect(suppressed(d)).toBe(false);
  });

  const SHAPE = `type Shape = { kind: "circle"; r: number } | { kind: "rect"; w: number; h: number };
`;

  it("suppresses TS2366 / TS7030 when the function ends in a match: switch every case of which returns", () => {
    const { diags, suppressed, text } = check(
      `import "./match.js";
${SHAPE}
export function area(s: Shape): number {
  match: switch (s) {
    case { kind: "circle", r }:
      return Math.PI * r * r;
    case { kind: "rect", w, h }: {
      if (w < 0) throw new Error("negative");
      return w * h;
    }
  }
}
export const arrow = (s: Shape): number => {
  match: switch (s) {
    case { kind: "circle", r }:
      return r;
    case { kind: "rect" }:
      throw new Error("not a circle");
  }
};
`
    );
    const fallsOff = diags.filter((d) => d.code === 2366);
    expect(fallsOff.map(text)).toEqual(["number", "number"]);
    for (const d of fallsOff) expect(suppressed(d)).toBe(true);

    // Without strictNullChecks, noImplicitReturns reports TS7030 instead.
    const loose = check(
      `import "./match.js";
${SHAPE}
export class C {
  name(s: Shape): string {
    match: switch (s) {
      case { kind: "circle" }:
      case { kind: "rect" }:
        return s.kind;
    }
  }
}
`,
      { strict: false, noImplicitReturns: true }
    );
    const notAll = loose.diags.filter((d) => d.code === 7030);
    expect(notAll.map(loose.text)).toEqual(["string"]);
    expect(loose.suppressed(notAll[0])).toBe(true);
  });

  const BOTH = `match: switch (s) { case { kind: "circle", r }: return r; case { kind: "rect", w }: return w; }`;

  it("suppresses TS2366 when every way to the function's end goes through such a match: switch", () => {
    const { diags, suppressed } = check(`import "./match.js";
${SHAPE}
export function braces(s: Shape, c: boolean): number {
  if (c) { ${BOTH} } else return 0;
}
export function afterElse(s: Shape, c: boolean): number {
  if (!c) return 0;
  else ${BOTH}
}
export function underLabel(s: Shape): number {
  outer: ${BOTH}
}
export function inDefault(s: Shape, n: number): number {
  switch (n) { case 1: return 1; default: ${BOTH} }
}
export function inMatch(s: Shape, t: Shape): number {
  ${BOTH.replace("return w;", BOTH.replace("(s)", "(t)"))}
}
export function innerLoop(s: Shape): number {
  ${BOTH.replace("return r;", "for (;;) { if (r > 1) break; } return r;")}
}
export function innerBreaks(s: Shape, t: Shape): number {
  ${BOTH.replace("return w;", `${BOTH.replace("(s)", "(t)").replace("return r;", "break match;")} return w;`)}
}
`);
    const fallsOff = diags.filter((d) => d.code === 2366);
    expect(fallsOff.length).toBe(7);
    for (const d of fallsOff) expect(suppressed(d)).toBe(true);
  });

  it("does NOT suppress TS2366 when the match: switch can complete: a break, a case that falls off, code after it", () => {
    const { diags, suppressed } = check(`import "./match.js";
${SHAPE}
export function brk(s: Shape): number {
  match: switch (s) {
    case { kind: "circle", r }:
      if (r > 1) break;
      return r;
    case { kind: "rect", w }:
      return w;
  }
}
export function labelled(s: Shape): number {
  match: switch (s) {
    case { kind: "circle", r }:
      for (;;) {
        if (r > 1) break match;
        return r;
      }
    case { kind: "rect", w }:
      return w;
  }
}
export function fallsOff(s: Shape): number {
  match: switch (s) {
    case { kind: "circle", r }:
      return r;
    case { kind: "rect", w }:
      console.log(w);
  }
}
export function noElse(s: Shape, c: boolean): number {
  if (c) ${BOTH}
}
export function inLoop(s: Shape, c: boolean): number {
  while (c) ${BOTH}
}
export function breaksOuter(s: Shape): number {
  outer: match: switch (s) {
    case { kind: "circle", r }: if (r > 1) break outer; return r;
    case { kind: "rect", w }: return w;
  }
}
export function noDefault(s: Shape, n: number): number {
  switch (n) { case 1: ${BOTH} }
}
export function noDefaultUnderLabel(s: Shape, n: number): number {
  other: switch (n) { case 1: ${BOTH} }
}
export function breaksCase(s: Shape, n: number): number {
  switch (n) { case 1: if (s.kind === "rect") break; default: ${BOTH} }
}
export function plainSwitchInside(s: Shape, n: number): number {
  ${BOTH.replace("return w;", "switch (n) { case 1: return w; }")}
}
`);
    const fallsOff = diags.filter((d) => d.code === 2366);
    expect(fallsOff.length).toBe(10);
    for (const d of fallsOff) expect(suppressed(d)).toBe(false);
  });

  it("does NOT suppress TS2366 when no case may take the value: the macro doesn't check it", () => {
    const KINDS = `match: switch (s) { case { kind: "circle" }: return 1; case { kind: "rect" }: return 2; }`;
    const { diags, suppressed, text } = check(`import "./match.js";
${SHAPE}
declare const parse: (text: string) => any;
declare const held: { value: any };
declare namespace Config { const value: any }
import imported = Config.value;
type Id = string & { readonly brand: "Id" };
export function anyValue(s: any): number { ${KINDS} }
export function inElse(s: any, c: boolean): number { if (c) return 0; else ${KINDS} }
export function parsed(t: string): number { ${KINDS.replace("(s)", "(parse(t))")} }
export function named(t: string): number { const u = parse(t), v = (u); ${KINDS.replace("(s)", "(v)")} }
export function field(s: any): number { ${KINDS.replace("(s)", "(s.shape!)")} }
export function declaredField(): number { ${KINDS.replace("(s)", "(held.value)")} }
export function ofImport(): number { ${KINDS.replace("(s)", "(imported)")} }
export function cast(s: number): number { ${KINDS.replace("(s)", "(s as any)")} }
export function object(s: object): number { ${KINDS} }
export function unknownValue(s: unknown): number { match: switch (s) { case 1: return 1; } }
export function generic<T>(s: T): number { match: switch (s) { case 1: return 1; } }
export function text<T extends string>(s: T): number { match: switch (s) { case "a": return 1; } }
export function branded(s: Id): number { match: switch (s) { case "a": return 1; } }
export function route(s: \`/\${string}\`): number { match: switch (s) { case "/a": return 1; } }
export function sym(s: symbol): number { match: switch (s) { case Symbol.iterator: return 1; } }
`);
    const fallsOff = diags.filter((d) => d.code === 2366);
    expect(fallsOff.map(text)).toEqual(Array(15).fill("number"));
    for (const d of fallsOff) expect(suppressed(d), `at ${d.start}`).toBe(false);
  });

  it("suppresses TS2366 when a default: or extractors take it, or the macro checks its type or may do", () => {
    const { diags, suppressed } = check(`import "./match.js";
${SHAPE}
type Held = { tag: "none" } | { tag: "some"; shape: Shape };
export function other(x: any, s: Shape): number {
  match: switch (x) { case { kind: "circle" }: return 1; default: ${BOTH} }
}
declare const Some: any, None: null;
export function extracted(s: any): number { match: switch (s) { case Some(v): return v; case None: return 0; } }
export function constrained<T extends Shape>(s: T): number { ${BOTH} }
export function both(s: { kind: "circle"; r: number } & { id: string }): number {
  match: switch (s) { case { kind: "circle", r }: return r; }
}
export function bound(h: Held): number {
  match: switch (h) {
    case { tag: "none" }: return 0;
    case { tag: "some", shape }: ${BOTH.replace("(s)", "(shape)")}
  }
}
export function reported(s: string): number { match: switch (s) { case "a": return 1; } }
export function reportedUnion(s: string | null): number { match: switch (s) { case null: return 1; } }
`);
    const fallsOff = diags.filter((d) => d.code === 2366);
    expect(fallsOff.length).toBe(7);
    for (const d of fallsOff) expect(suppressed(d), `at ${d.start}`).toBe(true);
  });

  it("suppresses TS2366 for a value that is any only because a macro rewrites it", () => {
    const { diags, suppressed } = check(`import "./match.js";
${SHAPE}
export function sum(a: Shape, b: Shape): number { ${BOTH.replace("(s)", "(a + b)")} }
export function named(a: Shape, b: Shape): number { const s = a + b; ${BOTH} }
export function held(a: Shape, b: Shape): number { const o = { s: a + b }; ${BOTH.replace("(s)", "(o.s)")} }
export function field(a: Shape, b: Shape): number {
  match: switch ((a + b).kind) { case "circle": return 1; case "rect": return 2; }
}
export function inCallback(a: Shape, on: boolean): number {
  return a.via((s): number => { if (on) return 0; else ${BOTH} });
}
export function destructured(a: Shape, b: Shape): number { const { s } = a + b; ${BOTH} }
declare const same: <T>(value: T) => T;
export function passedOn(a: Shape, b: Shape): number { ${BOTH.replace("(s)", "(same(a + b))")} }
export function itself(): number { const s = s; ${BOTH} }
`);
    const fallsOff = diags.filter((d) => d.code === 2366);
    expect(fallsOff.length).toBe(8);
    for (const d of fallsOff) expect(suppressed(d), `at ${d.start}`).toBe(true);
  });

  it("suppresses nothing where macros are off", () => {
    const { diags, suppressed } = check(`import "./match.js";
${SHAPE}
export function off(s: Shape, c: boolean): number {
  "use no typesugar";
  if (c) return 0;
  else match: switch (s) {
    case { kind: "circle", r }: match: switch (s) { default: return r; }
    case { kind: "rect" }: return 2;
  }
}
export function on(s: Shape): number { ${BOTH} }
`);
    const off = diags.filter((d) => d.start! < diags.find((x) => suppressed(x))!.start!);
    expect([...new Set(off.map((d) => d.code))].sort()).toEqual([1114, 18004, 2304, 2366, 2678]);
    for (const d of off) expect(suppressed(d), `TS${d.code}`).toBe(false);
    expect(diags.filter((d) => d.code === 2366).map(suppressed)).toEqual([false, true]);
  });

  it("does NOT suppress TS2366 in a file that doesn't activate match:", () => {
    const { diags, suppressed } = check(`${SHAPE}
export function area(s: Shape): number {
  match: switch (s) {
    case { kind: "circle", r }:
      return r;
    case { kind: "rect", w }:
      return w;
  }
}
`);
    const fallsOff = diags.filter((d) => d.code === 2366);
    expect(fallsOff.length).toBe(1);
    expect(suppressed(fallsOff[0])).toBe(false);
  });

  it("suppresses names and the label in a match: switch inside another's case", () => {
    const { diags, suppressed, text } = check(`import "./match.js";
${SHAPE}
export function f(s: Shape, t: Shape): number {
  match: switch (s) {
    case { kind: "circle", r }: {
      match: switch (r > 1 ? t : s) {
        case { kind: "circle", r: q }: return q + r;
        default: return r + w;
      }
    }
    case { kind: "rect", w }: return w + r + q;
  }
}
`);
    expect(diags.filter((d) => d.code === 1114).map((d) => [text(d), suppressed(d)])).toEqual([
      ["match", true],
    ]);
    const reported = diags.filter((d) => d.code === 2304 && !suppressed(d)).map(text);
    expect(reported).toEqual(["w", "r", "q"]);

    const inLoop = check(`import "./match.js";
${SHAPE}
export function f(s: Shape): void {
  outer: for (;;) match: switch (s) { default: match: switch (s) { default: break outer; } }
}
`);
    const duplicates = inLoop.diags.filter((d) => d.code === 1114);
    expect(duplicates.map(inLoop.suppressed)).toEqual([true]);
  });

  it("does NOT suppress TS1114 when a label that stays has the same name", () => {
    const { diags, suppressed } = check(`import "./match.js";
${SHAPE}
export function f(s: Shape): void {
  match: for (;;) match: switch (s) { case { kind: "circle" }: break match; default: }
  match: for (;;) match: switch (s) { default: match: for (;;) break match; }
  other: for (;;) match: switch (s) { default: other: for (;;) break other; }
}
`);
    const duplicates = diags.filter((d) => d.code === 1114);
    expect(duplicates.map(suppressed)).toEqual([false, false, false, false]);
  });

  it("suppresses TS7028 (unused label) on the match label only", () => {
    const { diags, suppressed, text } = check(
      `import "./match.js";
export function f(t: "a" | "b"): number {
  match: switch (t) {
    case "a":
      return 1;
    case "b":
      return 2;
  }
}
export function g(): void {
  other: switch (1) {
    case 1:
      break;
  }
}
`,
      { allowUnusedLabels: false }
    );
    const unused = diags.filter((d) => d.code === 7028);
    expect(unused.map(text)).toEqual(["match", "other"]);
    expect(unused.map(suppressed)).toEqual([true, false]);
  });
});

describe("ContractBlock diagnostic suppression rule (contracts' requires:/ensures: labels)", () => {
  // The contracts guide writes `ensures: { result >= 0; }` (an implicit
  // `result`) and `ensures: (result) => { ... }`. The macro binds both, but
  // `typesugar check` and the IDE reported TS2304 "Cannot find name 'result'"
  // and TS7006 "Parameter 'result' implicitly has an 'any' type".
  const rule = createContractBlockRule();

  function realProgram(code: string, name: string) {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const fileName = path.join(here, `__${name}__.ts`);
    const options: ts.CompilerOptions = {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      strict: true,
      skipLibCheck: true,
      types: [],
    };
    const host = ts.createCompilerHost(options);
    const readFile = host.readFile.bind(host);
    const fileExists = host.fileExists.bind(host);
    const getSourceFile = host.getSourceFile.bind(host);
    host.readFile = (f) => (f === fileName ? code : readFile(f));
    host.fileExists = (f) => f === fileName || fileExists(f);
    host.getSourceFile = (f, v, ...rest) =>
      f === fileName ? ts.createSourceFile(f, code, v, true) : getSourceFile(f, v, ...rest);
    const program = ts.createProgram([fileName], options, host);
    const sf = program.getSourceFile(fileName)!;
    const diags = program
      .getSemanticDiagnostics(sf)
      .filter((d) => [2304, 2448, 2454, 7006, 7031, 2695].includes(d.code));
    return { program, sf, checker: program.getTypeChecker(), diags };
  }

  const body = [
    `export function abs(n: number): number {`,
    `  ensures: { result >= 0; }`,
    `  return n < 0 ? -n : n;`,
    `}`,
    `export function dbl(n: number): number {`,
    `  ensures: (r) => { r === n * 2; }`,
    `  return n * 2;`,
    `}`,
  ];

  it("suppresses the implicit result and the arrow's parameter when contracts syntax is active", () => {
    const { program, sf, checker, diags } = realProgram(
      [`import "@typesugar/contracts/syntax";`, ...body].join("\n"),
      "contract-active"
    );
    expect(diags.map((d) => d.code).sort()).toEqual([2304, 7006]);
    for (const d of diags) expect(rule.shouldSuppress(d, checker, sf, { program })).toBe(true);
  });

  it("suppresses nothing without the activation import", () => {
    const { program, sf, checker, diags } = realProgram(body.join("\n"), "contract-inactive");
    expect(diags).toHaveLength(2);
    for (const d of diags) expect(rule.shouldSuppress(d, checker, sf, { program })).toBe(false);
  });

  it("does not suppress another unknown name in an ensures block, or result outside one", () => {
    const { program, sf, checker, diags } = realProgram(
      [
        `import "@typesugar/contracts/syntax";`,
        `export function f(n: number): number {`,
        `  ensures: { result >= missing; }`,
        `  return result;`,
        `}`,
      ].join("\n"),
      "contract-real-errors"
    );
    const flagged = diags.map((d) => ({
      text: sf.text.slice(d.start!, d.start! + d.length!),
      suppressed: rule.shouldSuppress(d, checker, sf, { program }),
    }));
    expect(flagged).toEqual([
      { text: "result", suppressed: true },
      { text: "missing", suppressed: false },
      { text: "result", suppressed: false },
    ]);
  });

  it("suppresses an untyped parameter that gets its type from the result, and no other", () => {
    const { program, sf, checker, diags } = realProgram(
      [
        `import "@typesugar/contracts/syntax";`,
        `interface Row { readonly cells: number[]; readonly size: number }`,
        `declare function call(f: unknown): boolean;`,
        `declare const loose: any;`,
        `export function f(): Row[] {`,
        `  ensures: { result.every((own) => own.size > 0); }`,
        `  ensures: { result.every((outer) => outer.cells.every((inner, at) => inner >= at)); }`,
        `  ensures: { result.every(({ size }) => size > 0); }`,
        `  ensures: { result[0]!.cells.slice(1).every(function (sliced) { return sliced > 0; }); }`,
        `  ensures: (r) => { r.every((ofArrow) => ofArrow.size > 0); }`,
        `  ensures: { call((passed) => passed); }`,
        `  ensures: { loose.every((elsewhere) => elsewhere.cells.every((within) => within)); }`,
        `  requires: { loose.every((required) => required); }`,
        `  return loose.map((later) => later);`,
        `}`,
        `export function g(): Row[] {`,
        `  ensures: (r) => { result.every((notBound) => notBound); }`,
        `  return [];`,
        `}`,
      ].join("\n"),
      "contract-callbacks"
    );
    const flagged = diags
      .filter((d) => d.code === 7006 || d.code === 7031)
      .map((d) => [
        sf.text.slice(d.start!, d.start! + d.length!),
        rule.shouldSuppress(d, checker, sf, { program }),
      ]);
    const ofResult = ["own", "outer", "inner", "at", "size", "sliced", "r", "ofArrow"];
    const others = ["passed", "elsewhere", "within", "required", "later", "notBound"];
    expect(Object.fromEntries(flagged)).toEqual({
      ...Object.fromEntries(ofResult.map((name) => [name, true])),
      ...Object.fromEntries(others.map((name) => [name, false])),
    });
  });

  it("suppresses a use of result before the body declares its own, and of no other name", () => {
    const { program, sf, checker, diags } = realProgram(
      [
        `import "@typesugar/contracts/syntax";`,
        `export function f(n: number): number {`,
        `  ensures: { result > least; }`,
        `  const least = 0;`,
        `  const result = n + 1;`,
        `  return result;`,
        `}`,
      ].join("\n"),
      "contract-own-result"
    );
    const flagged = diags.map((d) => [
      d.code,
      sf.text.slice(d.start!, d.start! + d.length!),
      rule.shouldSuppress(d, checker, sf, { program }),
    ]);
    expect(flagged).toEqual([
      [2448, "result", true],
      [2454, "result", true],
      [2448, "least", false],
      [2454, "least", false],
    ]);
  });

  it("suppresses the unused left side of a condition's message, and of no other comma", () => {
    const { program, sf, checker, diags } = realProgram(
      [
        `import "@typesugar/contracts/syntax";`,
        `export function f(n: number, m: number): number {`,
        `  requires: { (n > 0, "n"); (n > 1, m); }`,
        `  ensures: (r) => { (n > 2, "r"); }`,
        `  if (n > 9) { assert: { ((n > 3), "a"); } }`,
        `  other: { (n > 4, "o"); }`,
        `  requires: { ((n > 5, m), "nested"); }`,
        `  return (n > 6, m);`,
        `}`,
      ].join("\n"),
      "contract-messages"
    );
    const suppressed = diags
      .filter((d) => d.code === 2695)
      .map((d) => [
        sf.text.slice(d.start!, d.start! + d.length!),
        rule.shouldSuppress(d, checker, sf, { program }),
      ]);
    expect(Object.fromEntries(suppressed)).toEqual({
      "n > 0": true,
      "n > 1": false,
      "n > 2": true,
      "(n > 3)": true,
      "n > 4": false,
      "n > 5": false,
      "(n > 5, m)": true,
      "n > 6": false,
    });
  });
});

describe("ExtensionMethodCall: a generic method of an imported extension object (EffectExt)", () => {
  // `Effect.succeed(21).map(f)` with `import { EffectExt }` is rewritten to
  // `EffectExt.map(eff, f)`, but the rule matched the receiver against the
  // generic first parameter (`Effect<A, E, R>`) with plain assignability,
  // which is false while A/E/R are unbound, so `typesugar check` kept
  // TS2339; and the callback's parameter, with no contextual type, was
  // TS7006. The transformer erases the type parameters to their constraints
  // (receiverMatchesFirstParam); the rule now does the same.
  const rule = createExtensionMethodCallRule();
  const callbackRule = rule;

  function program(files: Record<string, string>) {
    const options: ts.CompilerOptions = {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      strict: true,
      noEmit: true,
      noLib: true,
      types: [],
    };
    const host: ts.CompilerHost = {
      getSourceFile: (name, lv) =>
        name in files ? ts.createSourceFile(name, files[name], lv, true) : undefined,
      getDefaultLibFileName: () => "/lib.d.ts",
      writeFile: () => {},
      getCurrentDirectory: () => "/",
      getDirectories: () => [],
      fileExists: (f) => f in files,
      readFile: (f) => files[f],
      getCanonicalFileName: (f) => f,
      useCaseSensitiveFileNames: () => true,
      getNewLine: () => "\n",
    };
    const p = ts.createProgram(Object.keys(files), options, host);
    const sf = p.getSourceFile("/main.ts")!;
    return { program: p, sf, checker: p.getTypeChecker(), diags: p.getSemanticDiagnostics(sf) };
  }

  const LIB = `
    interface Array<T> { length: number }
    interface Boolean {} interface Function {} interface IArguments {} interface Number {}
    interface Object {} interface RegExp {} interface String {} interface CallableFunction {}
    interface NewableFunction {}
  `;
  const EXT = `
    export interface Box<A> { readonly value: A }
    export const BoxExt = {
      map<A, B>(self: Box<A>, f: (a: A) => B): Box<B> { return { value: f(self.value) }; },
    };
  `;

  it("suppresses TS2339 and the callback's TS7006 with the object imported (@extension)", () => {
    const {
      program: p,
      sf,
      checker,
      diags,
    } = program({
      "/lib.d.ts": LIB,
      "/ext.ts": EXT,
      "/main.ts": `
        /** @extension */
        import { BoxExt, type Box } from "./ext";
        declare const b: Box<number>;
        export const r = b.map((x) => x + 1);
      `,
    });
    const codes = diags.map((d) => d.code).sort();
    expect(codes).toEqual([2339, 7006]);
    const d2339 = diags.find((d) => d.code === 2339)!;
    const d7006 = diags.find((d) => d.code === 7006)!;
    expect(rule.shouldSuppress(d2339, checker, sf, { program: p })).toBe(true);
    expect(callbackRule.shouldSuppress(d7006, checker, sf, { program: p })).toBe(true);
  });

  // PEP-064: an imported object supplies extension methods only when its
  // import opts in; untagged, the call is the TS2339 mistake it looks like.
  it("suppresses neither with the object imported without the @extension tag", () => {
    const {
      program: p,
      sf,
      checker,
      diags,
    } = program({
      "/lib.d.ts": LIB,
      "/ext.ts": EXT,
      "/main.ts": `
        import { BoxExt, type Box } from "./ext";
        declare const b: Box<number>;
        export const r = b.map((x) => x + 1);
      `,
    });
    const d2339 = diags.find((d) => d.code === 2339)!;
    const d7006 = diags.find((d) => d.code === 7006)!;
    expect(rule.shouldSuppress(d2339, checker, sf, { program: p })).toBe(false);
    expect(callbackRule.shouldSuppress(d7006, checker, sf, { program: p })).toBe(false);
  });

  // PEP-064 review: without the tag, only a value DECLARED as an instance
  // (`@impl`, `impl(...)`, `derived<>()`) supplies its members. A `TC<T>`
  // annotation alone is read by the typeclass's name, and without a program
  // not at all: an ordinary `Repo<User>` object passed the gate in the rule
  // while the build rejected it.
  const REPO = `
    export interface User { id: number }
    export interface Repo<A> { save(a: A): number }
    export const users: Repo<User> = { save: (u) => u.id };
  `;
  const REPO_MAIN = `
    import { users, type User } from "./repo";
    declare const u: User;
    export const r = u.save();
  `;

  it("an untagged Repo<User>-annotated object is not a provider, without a program", () => {
    const { sf, checker, diags } = program({
      "/lib.d.ts": LIB,
      "/repo.ts": REPO,
      "/main.ts": REPO_MAIN,
    });
    const d2339 = diags.find((d) => d.code === 2339)!;
    expect(d2339).toBeDefined();
    expect(rule.shouldSuppress(d2339, checker, sf)).toBe(false);
  });

  it("an untagged object annotated with a declared typeclass's name is not a provider", () => {
    const {
      program: p,
      sf,
      checker,
      diags,
    } = program({
      "/lib.d.ts": LIB,
      "/tc.ts": `/** @typeclass */\nexport interface Repo<A> { save(a: A): number }\n`,
      "/repo.ts": REPO,
      "/main.ts": REPO_MAIN,
    });
    const d2339 = diags.find((d) => d.code === 2339)!;
    expect(rule.shouldSuppress(d2339, checker, sf, { program: p })).toBe(false);
  });

  it("an untagged @impl instance is a provider for its own type", () => {
    const {
      program: p,
      sf,
      checker,
      diags,
    } = program({
      "/lib.d.ts": LIB,
      "/repo.ts": `
        /** @typeclass */
        export interface Repo<A> { save(a: A): number }
        export interface User { id: number }
        /** @impl Repo<User> */
        export const users: Repo<User> = { save: (u) => u.id };
      `,
      "/main.ts": REPO_MAIN,
    });
    const d2339 = diags.find((d) => d.code === 2339)!;
    expect(rule.shouldSuppress(d2339, checker, sf, { program: p })).toBe(true);
  });

  it("suppresses neither without the import", () => {
    const {
      program: p,
      sf,
      checker,
      diags,
    } = program({
      "/lib.d.ts": LIB,
      "/ext.ts": EXT,
      "/main.ts": `
        import type { Box } from "./ext";
        declare const b: Box<number>;
        export const r = b.map((x) => x + 1);
      `,
    });
    const d2339 = diags.find((d) => d.code === 2339)!;
    const d7006 = diags.find((d) => d.code === 7006)!;
    expect(rule.shouldSuppress(d2339, checker, sf, { program: p })).toBe(false);
    expect(callbackRule.shouldSuppress(d7006, checker, sf, { program: p })).toBe(false);
  });

  it("does not suppress TS7006 for a callback of an ordinary unknown method", () => {
    const {
      program: p,
      sf,
      checker,
      diags,
    } = program({
      "/lib.d.ts": LIB,
      "/ext.ts": EXT,
      "/main.ts": `
        import { BoxExt, type Box } from "./ext";
        declare const b: Box<number>;
        export const r = b.nope((x) => x + 1);
      `,
    });
    const d7006 = diags.find((d) => d.code === 7006)!;
    expect(callbackRule.shouldSuppress(d7006, checker, sf, { program: p })).toBe(false);
  });
});

describe("ExtensionMethodCall: a name close to a native member, and callbacks inside literals (remeda F8)", () => {
  // `xs.sortBy(rules)` on a `User[]` is rewritten to `sortBy(xs, rules)`, but
  // TypeScript reports a missing property as TS2551 ("Did you mean 'sort'?")
  // instead of TS2339 when the type has a member with a similar name, and the
  // rule only handled TS2339. The callback inside remeda's tuple rule
  // (`[(u) => u.score, "desc"]`) was TS7006 because only a callback passed
  // directly as an argument was recognised.
  const rule = createExtensionMethodCallRule();

  function program(main: string) {
    const files: Record<string, string> = {
      "/lib.d.ts": `
        interface Array<T> { length: number; sort(cmp?: (a: T, b: T) => number): this }
        interface ReadonlyArray<T> { readonly length: number }
        interface Boolean {} interface Function {} interface IArguments {} interface Number {}
        interface Object {} interface RegExp {} interface String {} interface CallableFunction {}
        interface NewableFunction {}
      `,
      "/ext.ts": `
        export function sortBy<T>(
          data: readonly T[],
          rule: readonly [(x: T) => number, "asc" | "desc"] | { readonly by: (x: T) => number },
        ): T[] { return [...data]; }
      `,
      "/main.ts": main,
    };
    const options: ts.CompilerOptions = {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      strict: true,
      noEmit: true,
      noLib: true,
      types: [],
    };
    const host: ts.CompilerHost = {
      getSourceFile: (name, lv) =>
        name in files ? ts.createSourceFile(name, files[name], lv, true) : undefined,
      getDefaultLibFileName: () => "/lib.d.ts",
      writeFile: () => {},
      getCurrentDirectory: () => "/",
      getDirectories: () => [],
      fileExists: (f) => f in files,
      readFile: (f) => files[f],
      getCanonicalFileName: (f) => f,
      useCaseSensitiveFileNames: () => true,
      getNewLine: () => "\n",
    };
    const p = ts.createProgram(Object.keys(files), options, host);
    const sf = p.getSourceFile("/main.ts")!;
    return { program: p, sf, checker: p.getTypeChecker(), diags: p.getSemanticDiagnostics(sf) };
  }

  it("suppresses TS2551 and the TS7006 of a callback inside a tuple argument", () => {
    const {
      program: p,
      sf,
      checker,
      diags,
    } = program(`
      import { sortBy } from "./ext";
      interface User { readonly score: number }
      declare const xs: User[];
      export const r = xs.sortBy([(u) => u.score, "desc"]);
    `);
    expect(diags.map((d) => d.code).sort()).toEqual([2551, 7006]);
    for (const d of diags) expect(rule.shouldSuppress(d, checker, sf, { program: p })).toBe(true);
  });

  it("suppresses the TS7006 of a callback in an object literal argument", () => {
    const {
      program: p,
      sf,
      checker,
      diags,
    } = program(`
      import { sortBy } from "./ext";
      interface User { readonly score: number }
      declare const xs: User[];
      export const r = xs.sortBy({ by: (u) => u.score });
    `);
    expect(diags.map((d) => d.code).sort()).toEqual([2551, 7006]);
    for (const d of diags) expect(rule.shouldSuppress(d, checker, sf, { program: p })).toBe(true);
  });

  it("suppresses neither without the import", () => {
    const {
      program: p,
      sf,
      checker,
      diags,
    } = program(`
      interface User { readonly score: number }
      declare const xs: User[];
      export const r = xs.sortBy([(u) => u.score, "desc"]);
    `);
    expect(diags.map((d) => d.code).sort()).toEqual([2551, 7006]);
    for (const d of diags) expect(rule.shouldSuppress(d, checker, sf, { program: p })).toBe(false);
  });
});

describe("ComprehensionBlock — do-notation's own syntax before expansion (let:/par:/yield:)", () => {
  // `typesugar check` and `build` type-check the source as written, where a
  // comprehension is not valid TypeScript: they reported TS1214 on the
  // `let`/`yield` labels, TS2304 on every bound name and TS2363 on every
  // `a << e` bind, and `build` exited 1 although its output was right.
  const rule = createComprehensionBlockRule();
  const markerDir = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../std/src/syntax"
  );

  function check(code: string, options: ts.CompilerOptions = {}) {
    const fileName = path.join(markerDir, "__comprehension_probe__.ts");
    const compilerOptions: ts.CompilerOptions = {
      strict: true,
      noEmit: true,
      skipLibCheck: true,
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      types: [],
      ...options,
    };
    const host = ts.createCompilerHost(compilerOptions);
    const orig = { getSourceFile: host.getSourceFile, fileExists: host.fileExists };
    host.getSourceFile = (fn, lv, ...rest) =>
      fn === fileName
        ? ts.createSourceFile(fn, code, lv, true)
        : orig.getSourceFile.call(host, fn, lv, ...rest);
    host.fileExists = (fn) => fn === fileName || orig.fileExists.call(host, fn);
    const program = ts.createProgram([fileName], compilerOptions, host);
    const sf = program.getSourceFile(fileName)!;
    const diags = program.getSemanticDiagnostics(sf);
    const suppressed = (d: ts.Diagnostic) =>
      rule.errorCodes.includes(d.code) &&
      rule.shouldSuppress(d, program.getTypeChecker(), sf, { program });
    const text = (d: ts.Diagnostic) => code.slice(d.start!, d.start! + d.length!);
    const reported = () => diags.filter((d) => !suppressed(d)).map(text);
    return { diags, suppressed, text, reported };
  }

  const DECLS = `declare function fetchUser(id: number): Promise<{ id: number; name: string }>;
declare function fetchAge(name: string): Promise<number>;
declare function fallback(): Promise<number>;
`;

  const CLEAN = `${DECLS}
export function f(id: number) {
  let: {
    user << fetchUser(id);
    age << fetchAge(user.name) || fallback();
    _ << fetchAge("x");
    label = \`\${user.name}:\${age}\`;
    if (age > 0) {}
    par: {
      a << fetchAge(label);
      b << fetchAge(user.name);
    }
    c << fetchAge(label) ?? fallback();
  }
  yield: ({ user, age, label, a, b, c });
}
export function g() {
  par: { x << fetchUser(1); y << fetchUser(2); }
  yield: x.name + y.name;
}
export function h() {
  seq: { x << fetchUser(1); }
  pure: { x }
}
let: { top << fetchUser(3); }
yield: top.id;
`;

  it("suppresses everything the comprehension syntax itself causes, in every step form", () => {
    const { diags, reported } = check(`import "./do.js";\n${CLEAN}`, { allowUnusedLabels: false });
    // The syntax does cause these (the test would pass vacuously otherwise),
    // and `c << e ?? fallback()` is TS2869 (TypeScript 5.6+: `<<` is a number,
    // never nullish).
    const codes = new Set(diags.map((d) => d.code));
    for (const c of [1214, 2304, 2363, 2869, 7028, 18004]) expect(codes).toContain(c);
    expect(reported()).toEqual([]);
  });

  it("does NOT suppress anything in a file that doesn't activate the labels", () => {
    const { diags, reported } = check(CLEAN);
    expect(diags.length).toBeGreaterThan(0);
    expect(reported().length).toBe(diags.length);
  });

  it("still reports a real error inside a step: unknown names, wrong argument types, scope", () => {
    const { reported } = check(`import "./do.js";
${DECLS}
export function f(id: number) {
  let: {
    user << fetchUsr(id);
    age << fetchAge(42);
    posts << fetchAge(usr.name);
    early << fetchAge(late);
    late << fetchAge("x");
    par: {
      p << fetchAge("p");
      q << fetchAge(p);
    }
  }
  yield: ({ user, nope });
}
export const outside = user;
`);
    // q's use of p is a TS9xxx from the macro (par: binds are independent);
    // TypeScript's TS2304 on it is a real one too, so it stays.
    expect(reported()).toEqual(["fetchUsr", "42", "usr", "late", "p", "nope", "user"]);
  });

  it("a bound name that also names an outer declaration is checked as the binding, not as it", () => {
    // \`name\` and \`top\` are DOM globals (\`void\`, \`Window\`); \`count\` an outer const.
    const { diags, reported } = check(`import "./do.js";
declare function fetchName(): Promise<string>;
declare function fetchUser(id: number): Promise<{ id: number }>;
const count = 3;
export function f() {
  let: {
    name << fetchName();
    count = name.length;
    top << fetchUser(count);
    upper << Promise.resolve(name.toUpperCase());
  }
  yield: name.trim() + count.toFixed(0) + upper + top!.id;
}
export const after = name.length + top.length;
`);
    const codes = new Set(diags.map((d) => d.code));
    for (const c of [2339, 2362, 2588]) expect(codes).toContain(c);
    // Outside the comprehension they are the globals: still reported.
    expect(reported()).toEqual(["length", "top"]);
  });

  it("suppresses TS2304 on the expression-position preprocessor's __labelvalue_N tag, right after the comprehension only", () => {
    // The text arrow-comprehension-preprocess.ts serves for
    // \`(id) => let: {...} yield: ...\` and \`const r = let: {...}\`.
    const { diags, reported } = check(`import "./do.js";
${DECLS}
export const g = (id: number) => {
  let: { user << fetchUser(id); }
  yield: user.name;
  return __labelvalue_0;
};
let: { a << fetchAge("a"); }
export const r = __labelvalue_1;
export const elsewhere = __labelvalue_2;
`);
    expect(diags.filter((d) => d.code === 2304).length).toBeGreaterThan(2);
    expect(reported()).toEqual(["__labelvalue_2"]);
  });

  it("reports an ordinary label, and a comprehension label not on a block", () => {
    const { reported } = check(
      `import "./do.js";
export function f(): void {
  other: for (;;) { break; }
  seq: while (false) {}
}
`,
      { allowUnusedLabels: false }
    );
    expect(reported()).toEqual(["other", "seq"]);
  });
});

describe("JSDocDeriveImport — an import a JSDoc macro tag uses is not unused (audit F23)", () => {
  const rule = createJSDocDeriveImportRule();

  /** The unused-import diagnostics of `code` under noUnusedLocals, and which the rule hides. */
  function unused(code: string) {
    const fileName = "t.ts";
    const sf = ts.createSourceFile(fileName, code, ts.ScriptTarget.Latest, true);
    const host: ts.CompilerHost = {
      getSourceFile: (fn) => (fn === fileName ? sf : undefined),
      getDefaultLibFileName: () => "lib.d.ts",
      writeFile: () => {},
      getCurrentDirectory: () => "",
      getCanonicalFileName: (fn) => fn,
      useCaseSensitiveFileNames: () => true,
      getNewLine: () => "\n",
      fileExists: (fn) => fn === fileName,
      readFile: (fn) => (fn === fileName ? code : undefined),
    };
    const program = ts.createProgram(
      [fileName],
      { noLib: true, noResolve: true, noUnusedLocals: true },
      host
    );
    const checker = program.getTypeChecker();
    const diags = program
      .getSemanticDiagnostics(sf)
      .filter((d) => rule.errorCodes.includes(d.code));
    return {
      codes: diags.map((d) => d.code),
      kept: diags
        .filter((d) => !rule.shouldSuppress(d, checker, sf))
        .map((d) => code.slice(d.start!, d.start! + d.length!)),
    };
  }

  it("hides the unused report for an import only the tag uses", () => {
    const r = unused(
      [
        `import type { Eq } from "typesugar";`,
        `/** @derive Eq */`,
        `export interface P { x: number }`,
      ].join("\n")
    );
    expect(r.codes.length).toBeGreaterThan(0);
    expect(r.kept).toEqual([]);
  });

  it("reads the parenthesized form and several names", () => {
    const r = unused(
      [
        `import type { Eq, Clone } from "typesugar";`,
        `/** @derive(Eq, Clone) */`,
        `export interface P { x: number }`,
      ].join("\n")
    );
    expect(r.kept).toEqual([]);
  });

  it.each([
    `import { derive, type Eq } from "typesugar";\n/** @derive(Eq) */\nexport interface P { x: number }`,
    // What `typesugar fix` makes of a decorator: the tag has the macro's name.
    `import { derive as d, type Eq } from "typesugar";\n/** @derive(Eq) */\nexport interface P { x: number }`,
    `import { typeclass as tc } from "typesugar";\n/** @typeclass */\nexport interface P { x: number }`,
    // A tag of a field, in a class or an interface.
    `import { typeclass } from "typesugar";\nexport class P {\n/** @typeclass */ x = 1 }`,
    `import { typeclass } from "typesugar";\nexport interface P {\n/** @typeclass */ x: number }`,
  ])("hides it for the macro of the tag: %s", (code) => {
    const r = unused(code);
    expect(r.codes.length).toBeGreaterThan(0);
    expect(r.kept).toEqual([]);
  });

  it("keeps it for another macro, imported under the tag's name", () => {
    const code = `import { impl as typeclass } from "typesugar";\n/** @typeclass */\nexport interface P { x: number }`;
    expect(unused(code).kept).toHaveLength(1);
  });

  it("keeps the report for a name no tag uses", () => {
    const r = unused(
      [
        `import type { Eq } from "typesugar";`,
        `import type { Ord } from "typesugar";`,
        `/** @derive Eq */`,
        `export interface P { x: number }`,
      ].join("\n")
    );
    expect(r.kept.join(" ")).toContain("Ord");
    expect(r.kept.join(" ")).not.toMatch(/\bEq\b/);
  });

  it("reads the typeclass and every type an @impl tag spells", () => {
    const r = unused(
      [
        `import { type Show, type Eq, Option } from "typesugar";`,
        `import type { Point, Line } from "./shapes";`,
        `/** @impl Show<Option<Point>[]> */`,
        `export const showPoints = 1;`,
        `/** @impl Eq<[Line, "Option"]> */`,
        `export const eqLine = 1;`,
      ].join("\n")
    );
    expect(r.codes.length).toBeGreaterThan(0);
    expect(r.kept).toEqual([]);
  });

  it("does not take a property, a literal or prose in an @impl tag for a use", () => {
    const r = unused(
      [
        `import { type Show } from "typesugar";`,
        `import type { Point } from "./shapes";`,
        `import type { Line } from "./shapes";`,
        `import type { Circle } from "./shapes";`,
        `/** @impl Show<{ Point: "Line" }> like Circle */`,
        `export const show = 1;`,
      ].join("\n")
    );
    expect(r.kept.join("\n")).toMatch(/Point[^]*Line[^]*Circle/);
    expect(r.kept.join("\n")).not.toMatch(/Show/);
  });

  it("hides the report for a macro imported for its tag, on a local function too", () => {
    const r = unused(
      [
        `import { typeclass, impl } from "typesugar";`,
        `/** @typeclass */`,
        `export interface Size<A> { size(a: A): number }`,
        `export function outer() {`,
        `  /** @impl Size<string> */`,
        `  const sizeString = 1;`,
        `  return sizeString;`,
        `}`,
      ].join("\n")
    );
    expect(r.codes).toContain(6192);
    expect(r.kept.filter((text) => /typeclass|impl/.test(text))).toEqual([]);
  });

  it("keeps the report for an import that only shares a tag's name", () => {
    const r = unused(
      [
        `import { deprecated } from "./notes";`,
        `import { typeclass } from "./school";`,
        `/** @deprecated */`,
        `export const a = 1;`,
        `/** @typeclass */`,
        `export interface B<A> { x: A }`,
      ].join("\n")
    );
    expect(r.kept.join("\n")).toMatch(/deprecated[^]*typeclass/);
  });

  it("keeps every report in a file with no @derive tag", () => {
    const r = unused(
      [`import type { Eq } from "typesugar";`, `export interface P { x: number }`].join("\n")
    );
    expect(r.kept.length).toBe(r.codes.length);
    expect(r.kept.length).toBeGreaterThan(0);
  });
});

describe("ExtensionImport — an import that serves extension calls is not unused (PEP-064)", () => {
  const rule = createExtensionImportRule();

  const LIB = `
    interface Array<T> { length: number }
    interface Boolean {} interface Function {} interface IArguments {} interface Number {}
    interface Object {} interface RegExp {} interface String { toUpperCase(): string }
    interface CallableFunction {} interface NewableFunction {}
  `;
  const EXT = `
    export const log = { info(msg: unknown): string { return String(msg); } };
    export function shout(s: string): string { return s.toUpperCase(); }
    export const other = 1;
  `;

  /** The unused-import diagnostics of `/main.ts` under noUnusedLocals, and the text of those the rule keeps. */
  function unused(main: string) {
    const files: Record<string, string> = { "/lib.d.ts": LIB, "/ext.ts": EXT, "/main.ts": main };
    const host: ts.CompilerHost = {
      getSourceFile: (name, lv) =>
        name in files ? ts.createSourceFile(name, files[name], lv, true) : undefined,
      getDefaultLibFileName: () => "/lib.d.ts",
      writeFile: () => {},
      getCurrentDirectory: () => "/",
      getDirectories: () => [],
      fileExists: (f) => f in files,
      readFile: (f) => files[f],
      getCanonicalFileName: (f) => f,
      useCaseSensitiveFileNames: () => true,
      getNewLine: () => "\n",
    };
    const program = ts.createProgram(
      Object.keys(files),
      {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        strict: true,
        noLib: true,
        noUnusedLocals: true,
        types: [],
      },
      host
    );
    const sf = program.getSourceFile("/main.ts")!;
    const checker = program.getTypeChecker();
    const diags = program
      .getSemanticDiagnostics(sf)
      .filter((d) => rule.errorCodes.includes(d.code));
    return {
      codes: diags.map((d) => d.code),
      kept: diags
        .filter((d) => !rule.shouldSuppress(d, checker, sf, { program }))
        .map((d) => main.slice(d.start!, d.start! + d.length!)),
    };
  }

  it("hides one report over a declaration split between a @derive tag and an extension call", () => {
    // TS6192 covers both bindings; JSDocDeriveImport alone needs every
    // binding to be a derive name, this rule alone every binding to serve a call.
    const r = unused(
      `import { other, shout } from "./ext";\n/** @derive(other) */\nexport interface P { x: number }\nexport const z = "hi".shout();\n`
    );
    expect(r.codes).toContain(6192);
    expect(r.kept).toEqual([]);
  });

  it("keeps the report when the only call has an any receiver (the rewrite skips it)", () => {
    const r = unused(
      `import { shout } from "./ext";\ndeclare const j: any;\nexport const z = j.shout();\n`
    );
    expect(r.kept).toEqual(['import { shout } from "./ext";']);
  });

  it("keeps the report when the only call's receiver is a call returning a declared any", () => {
    // JSON-style: the method exists on its receiver, so the any is declared,
    // not an extension call the rewrite might still recover.
    const r = unused(
      `/** @extension */\nimport { log } from "./ext";\ndeclare const J: { parse(s: string): any };\nexport const z = J.parse("1").info();\n`
    );
    expect(r.kept).toHaveLength(1);
  });

  it("keeps the report when a local shadows the import at the only call", () => {
    const r = unused(
      `/** @extension */\nimport { log } from "./ext";\nexport function f() {\n  const log = { info: (_: unknown) => "local" };\n  return ({ id: 1 } as { id: number }).info();\n}\n`
    );
    // The import, and the (really unused) local.
    expect(r.kept).toContain("log");
    expect(r.kept).toHaveLength(2);
  });

  it("hides the report for a function import used only as an extension", () => {
    const r = unused(`import { shout } from "./ext";\nexport const z = "hi".shout();\n`);
    expect(r.codes.length).toBeGreaterThan(0);
    expect(r.kept).toEqual([]);
  });

  it("hides the report for a tagged object import used only through extension calls", () => {
    const r = unused(
      `/** @extension */\nimport { log } from "./ext";\nconst user = { id: 1 };\nexport const x = user.info();\n`
    );
    expect(r.codes.length).toBeGreaterThan(0);
    expect(r.kept).toEqual([]);
  });

  it("keeps the report for a binding no extension call uses", () => {
    const r = unused(`import { shout, other } from "./ext";\nexport const z = "hi".shout();\n`);
    expect(r.kept.length).toBeGreaterThan(0);
  });

  it("keeps the report for an UNTAGGED object import (it serves nothing)", () => {
    const r = unused(
      `import { log } from "./ext";\nconst user = { id: 1 };\nexport const x = user.info();\n`
    );
    expect(r.kept.length).toBeGreaterThan(0);
  });

  it("keeps the report for an import with no extension call at all", () => {
    const r = unused(`import { shout } from "./ext";\nexport const z = 1;\n`);
    expect(r.kept.length).toBeGreaterThan(0);
  });
});

describe("a class as an extractor pattern: TS2348 (neverthrow case study F8)", () => {
  // neverthrow's Ok and Err are classes. As written, `.case(Ok(v))` calls a
  // class without `new`, which TypeScript reports as TS2348 ("Value of type
  // 'typeof Ok' is not callable"); the expansion never calls it (a
  // Destructure instance or an `instanceof` test).
  const CLASSES = [
    `class Ok<T> { constructor(readonly value: T) {} }`,
    `class Err<E> { constructor(readonly error: E) {} }`,
    `type Result<T, E> = Ok<T> | Err<E>;`,
  ].join("\n");

  it("suppresses it for a class in a .case() pattern, including nested ones", () => {
    const rule = createMacroCallChainRule();
    const code = [
      `import { match } from "@typesugar/std";`,
      CLASSES,
      `declare const r: Result<Result<number, string>, string>;`,
      `export const a = match(r)`,
      `  .case(Ok(Ok(v))).then(v)`,
      `  .case(Ok(Err(e))).then(0)`,
      `  .case(Err(e)).then(-1);`,
    ].join("\n");
    const { sf, checker, diags } = diagnose(code);
    const notCallable = diags.filter((d) => d.code === 2348);
    expect(notCallable.length).toBe(5); // sanity: the source really triggers it
    for (const d of notCallable) expect(rule.shouldSuppress(d, checker, sf)).toBe(true);
  });

  it("suppresses it, and the arm bindings' TS2304, in a chain rooted at a namespace import (std.match)", () => {
    const rule = createMacroCallChainRule();
    const code = [
      `import * as std from "@typesugar/std";`,
      CLASSES,
      `declare const r: Result<number, string>;`,
      `export const a = std.match(r).case(Ok(v)).then(v).case(Err(e)).then(0);`,
    ].join("\n");
    const { sf, checker, diags } = diagnose(code);
    const relevant = diags.filter((d) => d.code === 2348 || d.code === 2304);
    expect(relevant.length).toBe(5); // Ok(v), Err(e), and v, v, e
    for (const d of relevant) expect(rule.shouldSuppress(d, checker, sf)).toBe(true);
  });

  it("does NOT suppress it in an arm's result, or outside a match chain", () => {
    const rule = createMacroCallChainRule();
    const code = [
      `import { match } from "@typesugar/std";`,
      CLASSES,
      `declare const r: Result<number, string>;`,
      `export const a = match(r).case(Ok(v)).then(Ok(v)).case(Err(e)).then(0);`,
      `export const b = Ok(1);`,
    ].join("\n");
    const { sf, checker, diags } = diagnose(code);
    const reported = diags
      .filter((d) => d.code === 2348 && !rule.shouldSuppress(d, checker, sf))
      .map((d) => code.slice(d.start!, d.start! + d.length!));
    expect(reported).toEqual(["Ok(v)", "Ok(1)"]); // `.then(Ok(v))` and `b = Ok(1)`
  });

  it("suppresses it for a class in a match: switch case pattern, not in its statements", () => {
    const rule = createMatchSwitchRule();
    const markerDir = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      "../../std/src/syntax"
    );
    const fileName = path.join(markerDir, "__match_switch_class_probe__.ts");
    const code = `import "./match.js";
${CLASSES}
export function f(r: Result<number, string>): number {
  match: switch (r) {
    case Ok(v):
      return Ok(v).value;
    case Err(e):
      return 0;
  }
}
`;
    const options: ts.CompilerOptions = {
      strict: true,
      noEmit: true,
      skipLibCheck: true,
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      types: [],
    };
    const host = ts.createCompilerHost(options);
    const orig = { getSourceFile: host.getSourceFile, fileExists: host.fileExists };
    host.getSourceFile = (fn, lv, ...rest) =>
      fn === fileName
        ? ts.createSourceFile(fn, code, lv, true)
        : orig.getSourceFile.call(host, fn, lv, ...rest);
    host.fileExists = (fn) => fn === fileName || orig.fileExists.call(host, fn);
    const program = ts.createProgram([fileName], options, host);
    const sf = program.getSourceFile(fileName)!;
    const notCallable = program.getSemanticDiagnostics(sf).filter((d) => d.code === 2348);
    // One character past the call tells the pattern (`Ok(v):`) from the statement (`Ok(v).`).
    const at = (d: ts.Diagnostic) => code.slice(d.start!, d.start! + d.length! + 1);
    const reported = notCallable
      .filter((d) => !rule.shouldSuppress(d, program.getTypeChecker(), sf, { program }))
      .map(at);
    expect(notCallable.length).toBe(3);
    expect(reported).toEqual(["Ok(v)."]); // the statement's call, not the two patterns
  });
});

describe("ExtensionMethodCall: an import that can't take the call is not a provider (remeda F9)", () => {
  // The transformer leaves `recv.method(args)` as written when no import can
  // take the receiver plus the call's arguments, so the TS2339 must stay.
  const rule = createExtensionMethodCallRule();

  function program(main: string) {
    const files: Record<string, string> = {
      "/lib.d.ts": `
        interface Array<T> { length: number }
        interface Boolean {} interface Function {} interface IArguments {} interface Number {}
        interface Object {} interface RegExp {} interface String {} interface CallableFunction {}
        interface NewableFunction {}
      `,
      "/ext.ts": `
        export function only<T>(data: T): T { return data; }
      `,
      "/main.ts": main,
    };
    const options: ts.CompilerOptions = {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      strict: true,
      noEmit: true,
      noLib: true,
      types: [],
    };
    const host: ts.CompilerHost = {
      getSourceFile: (name, lv) =>
        name in files ? ts.createSourceFile(name, files[name], lv, true) : undefined,
      getDefaultLibFileName: () => "/lib.d.ts",
      writeFile: () => {},
      getCurrentDirectory: () => "/",
      getDirectories: () => [],
      fileExists: (f) => f in files,
      readFile: (f) => files[f],
      getCanonicalFileName: (f) => f,
      useCaseSensitiveFileNames: () => true,
      getNewLine: () => "\n",
    };
    const p = ts.createProgram(Object.keys(files), options, host);
    const sf = p.getSourceFile("/main.ts")!;
    return { program: p, sf, checker: p.getTypeChecker(), diags: p.getSemanticDiagnostics(sf) };
  }

  it("suppresses TS2339 when the import takes the call", () => {
    const {
      program: p,
      sf,
      checker,
      diags,
    } = program(`
      import { only } from "./ext";
      declare const xs: number[];
      export const r = xs.only();
    `);
    expect(diags.map((d) => d.code)).toEqual([2339]);
    expect(rule.shouldSuppress(diags[0], checker, sf, { program: p })).toBe(true);
  });

  it("keeps TS2339 when the call has more arguments than the import takes", () => {
    const {
      program: p,
      sf,
      checker,
      diags,
    } = program(`
      import { only } from "./ext";
      declare const xs: number[];
      export const r = xs.only(1);
    `);
    expect(diags.map((d) => d.code)).toEqual([2339]);
    expect(rule.shouldSuppress(diags[0], checker, sf, { program: p })).toBe(false);
  });
});
