import type { VercelRequest, VercelResponse } from "@vercel/node";
import * as ts from "typescript";
import * as path from "path";
import { transformCode, type TransformDiagnostic } from "@typesugar/transformer";
import { AMBIENT_DECLARATIONS } from "./playground-declarations.js";
import {
  registerTypeRewriteProvider,
  globalRegistry,
  type ConstructorRewrite,
  type ErasedReads,
  type MethodInlinePattern,
} from "@typesugar/core";
import { survivingMemberDiagnostics } from "@typesugar/transformer-core";
import { setComptimeEvaluationEnabled } from "@typesugar/macros";

// Force-load ALL macro packages that register via side effects. Import each
// package's `/macros` entry: since PEP-055 the root entries are runtime-only
// (and `"sideEffects": false`), so `import "@typesugar/std"` registers nothing
// — that left match/letYield/parYield/erased/grammar/lazy/units/sql unexpanded
// on the playground. The deployed function has no node_modules for the
// transformer's macro-package discovery to find, so these imports are the only
// way the macros get registered there.
// Every @typesugar/* package that calls globalRegistry.register() MUST be listed
// here. If you add a new package with macros, add it here too — otherwise the
// playground will silently fall through to runtime fallbacks.
//
// @typesugar/validate and @typesugar/testing both register an expression
// macro named `assert`; they coexist because a macro's registry identity is
// its module plus export name (PEP-060 item 8), and the import in the user's
// code picks which one expands. (@typesugar/reflect has no macros of its own:
// `typeInfo` is registered by @typesugar/macros, which is listed.)
//
// IMPORTANT: Each of these packages must externalize @typesugar/core (and
// @typesugar/macros if they import it) in their tsup.config.ts so they share
// the same globalRegistry and instanceRegistry.
import "@typesugar/macros";
import "@typesugar/std/macros";
import "@typesugar/fp/macros";
import "@typesugar/graph/macros";
import "@typesugar/parser/macros";
import "@typesugar/strings/macros";
import "@typesugar/testing/macros";
import "@typesugar/erased/macros";
import "@typesugar/effect/macros";
import "@typesugar/type-system/macros";
import "@typesugar/contracts/macros";
import "@typesugar/codec/macros";
import "@typesugar/mapper/macros";
import "@typesugar/fusion/macros";
import "@typesugar/units/macros";
import "@typesugar/sql/macros";
import "@typesugar/validate/macros";

// SECURITY: this is a public endpoint compiling untrusted code. comptime
// executes the code it is given inside this process (node:vm is not a
// security boundary), so it must never run here. While disabled, comptime(...)
// calls are left unexpanded with a warning at each call site.
setComptimeEvaluationEnabled(false);

// ---------------------------------------------------------------------------
// Macro registration validation
// ---------------------------------------------------------------------------
// Fail loudly at startup if expected macros aren't registered, rather than
// silently falling through to runtime fallbacks at execution time.

const EXPECTED_MACROS: ReadonlyArray<{ name: string; from: string }> = [
  // @typesugar/testing
  { name: "assert", from: "@typesugar/testing" },
  { name: "typeAssert", from: "@typesugar/testing" },
  { name: "assertType", from: "@typesugar/testing" },
  { name: "forAll", from: "@typesugar/testing" },
  { name: "assertSnapshot", from: "@typesugar/testing" },
  // @typesugar/std
  { name: "match", from: "@typesugar/std" },
  { name: "letYield", from: "@typesugar/std" },
  { name: "parYield", from: "@typesugar/std" },
  // @typesugar/macros (loaded by transformer)
  { name: "comptime", from: "typesugar" },
  { name: "staticAssert", from: "typesugar" },
  { name: "typeclass", from: "typesugar" },
  { name: "typeInfo", from: "typesugar" },
  // Package-specific macros
  { name: "erased", from: "@typesugar/erased" },
  { name: "grammar", from: "@typesugar/parser" },
  { name: "transformInto", from: "@typesugar/mapper" },
  { name: "fused", from: "@typesugar/fusion" }, // `lazy` is a runtime function, not a macro
  { name: "units", from: "@typesugar/units" },
  { name: "sql", from: "@typesugar/sql" },
  // @typesugar/validate (its `assert` coexists with @typesugar/testing's)
  { name: "is", from: "@typesugar/validate" },
  { name: "assert", from: "@typesugar/validate" },
  { name: "assertType", from: "@typesugar/validate" },
  { name: "validate", from: "@typesugar/validate" },
];

{
  // Macros are identified by (module, name): `assert` from @typesugar/testing
  // and from @typesugar/validate are two different macros. A module-less
  // (legacy) macro counts for any `from`, and `from: "typesugar"` (the
  // umbrella) accepts any @typesugar/* module, as imports from it do.
  const all = globalRegistry.getAll();
  const provides = (module: string | undefined, from: string) =>
    module === undefined ||
    module === from ||
    (from === "typesugar" && module.startsWith("@typesugar/"));
  const missing = EXPECTED_MACROS.filter(
    (e) => !all.some((m) => m.name === e.name && provides(m.module, e.from))
  );
  if (missing.length > 0) {
    const list = missing.map((m) => `  - ${m.name} (from ${m.from})`).join("\n");
    console.error(
      `[typesugar] MACRO REGISTRATION ERROR: ${missing.length} expected macros are NOT registered.\n` +
        `This means the transformer will silently skip these macros and runtime fallbacks will run instead.\n\n` +
        `Missing macros:\n${list}\n\n` +
        `Fix: ensure the owning package is imported in api/compile.ts and externalizes @typesugar/core in tsup.config.ts`
    );
  } else {
    console.log(`[typesugar] All ${EXPECTED_MACROS.length} expected macros registered OK`);
  }
}

// ---------------------------------------------------------------------------
// Virtual ambient declarations file
// ---------------------------------------------------------------------------

const AMBIENT_FILE = path.resolve("__playground_ambient__.d.ts");

// ---------------------------------------------------------------------------
// The playground's rewrite for @typesugar/fp's Option.
//
// The compile runs on the real file system, so fp's published .d.ts is in the
// program and the built-in .d.ts provider would derive Option's methods and
// constructors from its `@opaque A | null` tag. The playground adds zero-cost
// inline patterns and the lower-case constructors on top, so it provides its
// own entry for THAT declaration: the one `@typesugar/fp` exports as `Option`,
// resolved through module resolution and the checker (alias -> declaration).
// Never the bare type name or the declaring file's path (PEP-060 D2): an
// unrelated `Option` in user code or another package is not fp's. A custom
// provider takes precedence over the built-in ones.
// ---------------------------------------------------------------------------

function methodMap(names: string[]): ReadonlyMap<string, string> {
  return new Map(names.map((n) => [n, n]));
}

const OPTION_INLINES: ReadonlyMap<string, MethodInlinePattern> = new Map<
  string,
  MethodInlinePattern
>([
  ["map", { kind: "null-check-apply" }],
  ["flatMap", { kind: "null-check-apply" }],
  ["filter", { kind: "null-check-predicate" }],
  ["filterNot", { kind: "null-check-predicate" }],
  ["getOrElse", { kind: "null-coalesce-call" }],
  ["orElse", { kind: "null-coalesce-call" }],
  ["getOrElseStrict", { kind: "null-coalesce-value" }],
  ["fold", { kind: "fold" }],
]);

const optionRewrite = {
  typeName: "Option",
  underlyingTypeText: "A | null",
  sourceModule: "@typesugar/fp/data/option",
  methods: methodMap([
    "map",
    "flatMap",
    "fold",
    "match",
    "getOrElse",
    "getOrElseStrict",
    "getOrThrow",
    "orElse",
    "filter",
    "filterNot",
    "exists",
    "forall",
    "contains",
    "tap",
    "toArray",
    "toNullable",
    "toUndefined",
    "zip",
  ]),
  methodInlines: OPTION_INLINES,
  constructors: new Map([
    ["Some", { kind: "identity" }],
    ["None", { kind: "constant", value: "null" }],
    ["of", { kind: "identity" }],
    ["some", { kind: "identity" }],
    ["none", { kind: "constant", value: "null" }],
  ]) as ReadonlyMap<string, ConstructorRewrite>,
  transparent: true,
};

/** Where module resolution for `@typesugar/fp` starts: the playground's virtual file's directory. */
const FP_IMPORTER = path.resolve("__playground_importer__.ts");

/**
 * The declarations of the type `@typesugar/fp` exports as `Option` in
 * `program`: the package entry is resolved as the playground file would
 * resolve it, and its `Option` export followed through any re-export aliases
 * to the declaring node. Empty when the program never loads fp (nothing in it
 * can have fp's Option type then). Cached per program.
 */
const fpOptionByProgram = new WeakMap<ts.Program, ReadonlySet<ts.Node>>();

function fpOptionDeclarations(program: ts.Program): ReadonlySet<ts.Node> {
  const cached = fpOptionByProgram.get(program);
  if (cached) return cached;
  const found = new Set<ts.Node>();
  const resolved = ts.resolveModuleName(
    "@typesugar/fp",
    FP_IMPORTER,
    program.getCompilerOptions(),
    ts.sys
  ).resolvedModule;
  const entry = resolved && program.getSourceFile(resolved.resolvedFileName);
  if (entry) {
    const checker = program.getTypeChecker();
    const moduleSymbol = checker.getSymbolAtLocation(entry);
    let option = moduleSymbol && checker.tryGetMemberInModuleExports("Option", moduleSymbol);
    if (option && option.flags & ts.SymbolFlags.Alias) option = checker.getAliasedSymbol(option);
    for (const d of option?.declarations ?? []) found.add(d);
  }
  fpOptionByProgram.set(program, found);
  return found;
}

registerTypeRewriteProvider({
  name: "playground @typesugar/fp Option",
  derive(declaration, program) {
    // Identity: is this node the declaration fp exports as `Option`?
    if (!fpOptionDeclarations(program).has(declaration)) return undefined;
    return { ...optionRewrite, declarationFile: declaration.getSourceFile().fileName };
  },
});

// ---------------------------------------------------------------------------
// LRU Cache (survives across warm Vercel invocations)
// ---------------------------------------------------------------------------

interface CacheEntry {
  code: string;
  diagnostics: TransformDiagnostic[];
  changed: boolean;
  sourceMap?: unknown; // RawSourceMap — sent to client for position mapping
  /** What to type-check instead of `code`, when it differs (`CheckedText`). */
  checked?: { code: string; sourceMap: unknown };
}

class LRUCache {
  private cache = new Map<string, CacheEntry>();
  private maxSize: number;

  constructor(maxSize: number) {
    this.maxSize = maxSize;
  }

  get(key: string): CacheEntry | undefined {
    const entry = this.cache.get(key);
    if (!entry) return undefined;
    this.cache.delete(key);
    this.cache.set(key, entry);
    return entry;
  }

  set(key: string, entry: CacheEntry): void {
    if (this.cache.has(key)) {
      this.cache.delete(key);
    }
    this.cache.set(key, entry);
    if (this.cache.size > this.maxSize) {
      const oldest = this.cache.keys().next().value!;
      this.cache.delete(oldest);
    }
  }

  get size(): number {
    return this.cache.size;
  }
}

const cache = new LRUCache(200);

// ---------------------------------------------------------------------------
// Rate Limiter (sliding window, per-IP)
// ---------------------------------------------------------------------------

interface RateLimitEntry {
  count: number;
  windowStart: number;
}

class RateLimiter {
  private limits = new Map<string, RateLimitEntry>();
  private maxRequests: number;
  private windowMs: number;
  private maxEntries: number;

  constructor(maxRequests: number, windowMs: number, maxEntries = 1000) {
    this.maxRequests = maxRequests;
    this.windowMs = windowMs;
    this.maxEntries = maxEntries;
  }

  isAllowed(ip: string): boolean {
    const now = Date.now();
    const entry = this.limits.get(ip);

    if (!entry || now - entry.windowStart > this.windowMs) {
      this.limits.set(ip, { count: 1, windowStart: now });
      this.cleanup();
      return true;
    }

    if (entry.count >= this.maxRequests) {
      return false;
    }

    entry.count++;
    return true;
  }

  private cleanup(): void {
    if (this.limits.size > this.maxEntries) {
      const now = Date.now();
      for (const [ip, entry] of this.limits) {
        if (now - entry.windowStart > this.windowMs) {
          this.limits.delete(ip);
        }
      }
      if (this.limits.size > this.maxEntries) {
        const oldest = this.limits.keys().next().value;
        if (oldest) this.limits.delete(oldest);
      }
    }
  }
}

const rateLimiter = new RateLimiter(60, 60_000);

// ---------------------------------------------------------------------------
// Content hashing (FNV-1a)
// ---------------------------------------------------------------------------

function hashContent(content: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < content.length; i++) {
    h ^= content.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

// ---------------------------------------------------------------------------
// Incremental strict output typecheck
//
// The built-in typecheckOutput() in transformCode creates a fresh
// ts.createProgram() per call (~200ms). Instead, we call transformCode
// WITHOUT strictOutput and run our own incremental typecheck here:
// a persistent compiler host + oldProgram gives ts.createProgram ~46%
// faster incremental rebuilds by reusing unchanged ASTs (ambient decls,
// lib.d.ts).
// ---------------------------------------------------------------------------

const STRICT_OPTS: ts.CompilerOptions = {
  target: ts.ScriptTarget.Latest,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  esModuleInterop: true,
  strict: false,
  strictNullChecks: false,
  noImplicitAny: false,
  noEmit: true,
  skipLibCheck: true,
  skipDefaultLibCheck: true,
  types: [],
  typeRoots: [],
};

/** Persistent host — reused across calls so lib.d.ts resolution is cached. */
const strictHost = ts.createCompilerHost(STRICT_OPTS);
const _origStrictRead = strictHost.readFile.bind(strictHost);
const _origStrictExists = strictHost.fileExists.bind(strictHost);

/** Mutable virtual file contents for the current typecheck. */
let _strictFiles = new Map<string, string>();
let _strictKnown = new Set<string>();

strictHost.readFile = (f) => {
  const v = _strictFiles.get(f);
  if (v !== undefined) return v;
  if (_strictKnown.has(f)) {
    if (f === AMBIENT_FILE) return AMBIENT_DECLARATIONS;
    return ts.sys.readFile(f);
  }
  if (f.includes("lib.") && f.endsWith(".d.ts")) return _origStrictRead(f);
  return ts.sys.readFile(f);
};
strictHost.fileExists = (f) => {
  if (_strictKnown.has(f)) return true;
  if (f.includes("lib.") && f.endsWith(".d.ts")) return _origStrictExists(f);
  return ts.sys.fileExists(f);
};

/** Parsed declaration files, which don't change while the function runs. */
const _strictDeclarations = new Map<string, ts.SourceFile | undefined>();
const _origStrictGetSourceFile = strictHost.getSourceFile.bind(strictHost);
strictHost.getSourceFile = (f, ...rest) => {
  if (!/\.d\.[cm]?ts$/.test(f)) return _origStrictGetSourceFile(f, ...rest);
  if (!_strictDeclarations.has(f)) {
    _strictDeclarations.set(f, _origStrictGetSourceFile(f, ...rest));
  }
  return _strictDeclarations.get(f);
};

/** Previous program — passed to ts.createProgram for structural reuse. */
let _strictOldProgram: ts.Program | undefined;

/**
 * The accessors and methods of `@opaque`/`@adt` types the expansion left in the
 * code (TS9228), which the check of the output doesn't see: the declared type
 * has them, the value at run time doesn't. `output` is the program of the
 * expanded text; the same declarations have to be in both programs, so the
 * source is checked under the same file name.
 */
function missedErasures(
  output: ts.Program,
  inputCode: string,
  fileName: string,
  erasedReads: ErasedReads | undefined
): TransformDiagnostic[] {
  _strictFiles = new Map([[fileName, inputCode]]);
  _strictKnown = new Set([fileName, AMBIENT_FILE]);
  const source = ts.createProgram([fileName, AMBIENT_FILE], STRICT_OPTS, strictHost, output);
  const checked = output.getSourceFile(fileName);
  const reported = checked ? output.getSemanticDiagnostics(checked) : [];
  return survivingMemberDiagnostics(
    source,
    output,
    (f) => f === fileName,
    reported,
    () => erasedReads
  ).map((d) => ({
    file: fileName,
    start: d.start ?? 0,
    length: d.length ?? 0,
    message: `[TS${d.code}] ${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`,
    severity: "error" as const,
  }));
}

function typecheckOutput(
  outputCode: string,
  inputCode: string,
  fileName: string,
  erasedReads: ErasedReads | undefined
): TransformDiagnostic[] {
  const inputFileName = fileName.replace(/\.(ts|tsx)$/, ".__input__.$1");

  _strictFiles = new Map([
    [fileName, outputCode],
    [inputFileName, inputCode],
  ]);
  _strictKnown = new Set([fileName, inputFileName, AMBIENT_FILE]);

  const rootFiles = [fileName, inputFileName, AMBIENT_FILE];
  const program = ts.createProgram(rootFiles, STRICT_OPTS, strictHost, _strictOldProgram);
  _strictOldProgram = program;

  function getDiags(target: string) {
    const sf = program.getSourceFile(target);
    if (!sf)
      return {
        msgs: new Set<string>(),
        diags: [] as { msg: string; start: number; length: number }[],
      };
    const raw = [...program.getSyntacticDiagnostics(sf), ...program.getSemanticDiagnostics(sf)];
    const msgs = new Set<string>();
    const diags: { msg: string; start: number; length: number }[] = [];
    for (const d of raw) {
      const msg = typeof d.messageText === "string" ? d.messageText : d.messageText.messageText;
      msgs.add(msg);
      diags.push({ msg, start: d.start ?? 0, length: d.length ?? 0 });
    }
    return { msgs, diags };
  }

  const { diags: outputDiags } = getDiags(fileName);
  const { msgs: inputMsgs } =
    outputDiags.length > 0 ? getDiags(inputFileName) : { msgs: new Set<string>() };
  const missed = missedErasures(program, inputCode, fileName, erasedReads);
  const errors: TransformDiagnostic[] = outputDiags
    .filter((d) => !inputMsgs.has(d.msg))
    .map((d) => ({
      file: fileName,
      start: d.start,
      length: d.length,
      message: `[strictOutput] ${d.msg}`,
      severity: "warning",
    }));
  return [...errors, ...missed];
}

// ---------------------------------------------------------------------------
// Compile: transform + optional strictOutput typecheck
// ---------------------------------------------------------------------------

interface CompileResult extends CacheEntry {
  cached: boolean;
}

function compile(code: string, fileName: string, strict: boolean): CompileResult {
  const cacheKey = hashContent(code + "\0" + fileName + "\0" + (strict ? "strict" : "fast"));

  const cached = cache.get(cacheKey);
  if (cached) {
    return { ...cached, cached: true };
  }

  const resolvedFileName = path.resolve(fileName);
  const result = transformCode(code, {
    fileName,
    extraRootFiles: [AMBIENT_FILE],
    strictOutput: false,
    readFile: (f: string) => {
      if (f === AMBIENT_FILE) return AMBIENT_DECLARATIONS;
      return ts.sys.readFile(f);
    },
    fileExists: (f: string) => f === AMBIENT_FILE || ts.sys.fileExists(f),
  });

  // Only run the expensive strictOutput typecheck when requested. Code nothing
  // was expanded in is checked too: a member read can be left in it.
  if (strict) {
    const strictDiags = typecheckOutput(
      (result.checked ?? result).code,
      code,
      resolvedFileName,
      result.checked?.erasedReads
    );
    if (strictDiags.length > 0) {
      result.diagnostics = [...result.diagnostics, ...strictDiags];
    }
  }

  const entry: CacheEntry = {
    code: result.code,
    diagnostics: result.diagnostics,
    changed: result.changed,
    sourceMap: result.sourceMap ?? undefined,
    checked: result.checked && {
      code: result.checked.code,
      sourceMap: result.checked.sourceMap,
    },
  };
  cache.set(cacheKey, entry);

  return { ...entry, cached: false };
}

/**
 * The playground compiles one virtual file. Only a bare `name.ts` / `name.tsx`
 * is accepted; anything else (paths, traversal, other extensions) falls back
 * to `input.ts`, so the client can't steer the virtual file — and with it the
 * include-macro project root and module resolution — elsewhere on the host.
 */
function playgroundFileName(raw: unknown): string {
  return typeof raw === "string" && /^[A-Za-z0-9_-]{1,64}\.tsx?$/.test(raw) ? raw : "input.ts";
}

// ---------------------------------------------------------------------------
// Vercel serverless handler
// ---------------------------------------------------------------------------

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method === "GET") {
    res.setHeader("Cache-Control", "no-cache");
    return res.status(200).json({ status: "warm", cacheSize: cache.size });
  }

  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const clientIp =
    (req.headers["x-forwarded-for"] as string)?.split(",")[0]?.trim() ||
    req.socket?.remoteAddress ||
    "unknown";
  if (!rateLimiter.isAllowed(clientIp)) {
    res.setHeader("Retry-After", "60");
    return res.status(429).json({ error: "Rate limit exceeded. Try again in 1 minute." });
  }

  const body = req.body;
  if (!body || typeof body.code !== "string") {
    return res.status(400).json({ error: "Request body must include a `code` string" });
  }

  if (body.code.length > 100_000) {
    return res.status(413).json({ error: "Code exceeds 100KB limit" });
  }

  const code: string = body.code;
  const fileName = playgroundFileName(body.fileName);
  const strict: boolean = body.strict === true;

  if (code.trim() === "") {
    return res.status(200).json({
      code: "",
      diagnostics: [],
      changed: false,
      cached: false,
    });
  }

  const start = performance.now();

  try {
    const result = compile(code, fileName, strict);
    const elapsed = Math.round(performance.now() - start);

    console.log(
      JSON.stringify({
        type: "compile",
        fileName,
        codeLength: code.length,
        elapsed,
        cached: result.cached,
        changed: result.changed,
        diagnosticCount: result.diagnostics.length,
      })
    );

    res.setHeader("X-Compile-Time-Ms", String(elapsed));
    res.setHeader("X-Compile-Cached", result.cached ? "true" : "false");
    res.setHeader("Cache-Control", "no-cache");

    return res.status(200).json({
      code: result.code,
      diagnostics: result.diagnostics,
      changed: result.changed,
      cached: result.cached,
      compileTimeMs: elapsed,
      sourceMap: result.sourceMap,
    });
  } catch (err) {
    const elapsed = Math.round(performance.now() - start);
    const message = err instanceof Error ? err.message : String(err);

    console.error(
      JSON.stringify({
        type: "compile_error",
        fileName,
        codeLength: code.length,
        elapsed,
        error: message,
      })
    );

    return res.status(500).json({
      error: "Compilation failed",
      message,
    });
  }
}
