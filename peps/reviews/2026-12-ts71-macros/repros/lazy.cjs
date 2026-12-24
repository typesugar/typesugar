// A Program with TypeScript 6's shape that parses a declaration file only when something reads its syntax. The file list, module resolution and
// file facts come from TypeScript 7.1; the project's own files are parsed with TypeScript 6 as before, because macros rewrite and print them.
"use strict";
const LAZY_SAFE = new Set(["fileName", "path", "resolvedPath", "originalFileName", "kind", "pos", "end", "flags", "isDeclarationFile", "text", "parent", "impliedNodeFormat", "packageJsonLocations", "packageJsonScope", "hasNoDefaultLib", "languageVersion", "scriptKind", "languageVariant", "id", "original", "emitNode"]);
const LAZY_KEYS = new Set("statements endOfFileToken externalModuleIndicator commonJsModuleIndicator imports moduleAugmentations ambientModuleNames referencedFiles typeReferenceDirectives libReferenceDirectives identifiers nodeCount parseDiagnostics bindDiagnostics pragmas lineMap symbol locals jsDocDiagnostics amdDependencies checkJsDirective setExternalModuleIndicator".split(" "));
const parsedCache = new Map(); // file name -> lazy file, shared by the programs of one run

function lazyFile(ts, name, options, stats, format) {
  let f = parsedCache.get(name); if (f) return f;
  let real, text; const target = Object.create(Object.getPrototypeOf(ts.createSourceFile("x.ts", "", 99)));
  const at0 = () => new Error().stack.split("\n").slice(3).filter((l) => !/lazy\.cjs|ts6|typescript\.js|bridge\.cjs|Array\./.test(l)).slice(0, 2).map((l) => l.trim().split(" ")[1]).join("<"); const force = (why) => {
    if (real) return real; const t0 = performance.now(); real = ts.createSourceFile(name, read(), options, false);
    for (const k of Object.keys(real)) if (!(k in own) && k !== "impliedNodeFormat" && k !== "imports" && k !== "text" && k !== "end" && !LAZY_KEYS.has(k)) target[k] = real[k];
    // the children's parent is the file everyone holds
    const adopt = (n) => ts.forEachChild(n, (c) => { c.parent = n === real ? f : n; adopt(c); if (c.jsDoc) for (const d of c.jsDoc) { d.parent = c; adoptDoc(d); } }); const adoptDoc = (n) => ts.forEachChild(n, (c) => { c.parent = n; adoptDoc(c); }); adopt(real); real.endOfFileToken.parent = f; if (real.endOfFileToken.jsDoc) for (const d of real.endOfFileToken.jsDoc) { d.parent = real.endOfFileToken; adoptDoc(d); }
    stats.forced++; if (process.env.WHO) (stats.files ??= []).push([name.split("/").slice(-3).join("/"), read().length, Math.round(performance.now() - t0), at0()]); stats.forcedMs += performance.now() - t0; const at = process.env.WHO && new Error().stack.split("\n").slice(3).filter((l) => !/lazy\.cjs|ts6|typescript\.js|bridge\.cjs/.test(l))[0]?.trim().replace(/\(.*\//, "(").slice(0, 90); (stats.by ??= {})[at || why] = (stats.by[at || why] ?? 0) + 1; return real;
  };
  const read = () => text ??= ts.sys.readFile(name) ?? "";
  const own = { fileName: name, path: name, resolvedPath: name, originalFileName: name, kind: ts.SyntaxKind.SourceFile, pos: 0, flags: 0, isDeclarationFile: true, parent: undefined, packageJsonLocations: undefined, packageJsonScope: undefined, languageVersion: options.languageVersion, scriptKind: 3, languageVariant: 0 };
  Object.assign(target, own); let fmt, asked = false; Object.defineProperty(target, "impliedNodeFormat", { enumerable: true, get: () => asked ? fmt : (asked = true, fmt = format?.()) }); Object.defineProperty(target, "text", { get: read, enumerable: true }); Object.defineProperty(target, "end", { get: () => read().length, enumerable: true });
  for (const k of ["statements", "endOfFileToken", "externalModuleIndicator", "commonJsModuleIndicator", "imports", "moduleAugmentations", "ambientModuleNames", "referencedFiles", "typeReferenceDirectives", "libReferenceDirectives", "identifiers", "nodeCount", "parseDiagnostics", "bindDiagnostics", "pragmas", "lineMap", "symbol", "locals", "jsDocDiagnostics", "amdDependencies", "checkJsDirective", "setExternalModuleIndicator"])
    Object.defineProperty(target, k, { configurable: true, enumerable: true, get() { const r = force(k); if (k === "imports" && !r.imports) r.imports = importsOf(ts, f); const v = r[k]; Object.defineProperty(target, k, { value: v, writable: true, configurable: true, enumerable: true }); return v; }, set(v) { Object.defineProperty(target, k, { value: v, writable: true, configurable: true, enumerable: true }); } });
  if (!process.env.LAZY_STRICT) { // two facts a scan of every file asks for, answered without a syntax tree
    const isModule = /^(?:import|export)\b/m; let m; const quick = (k, get) => Object.defineProperty(target, k, { configurable: true, enumerable: true, get: () => real ? real[k] : get(), set(v) { Object.defineProperty(target, k, { value: v, writable: true, configurable: true, enumerable: true }); } });
    quick("externalModuleIndicator", () => m ??= isModule.test(read()) ? true : undefined); quick("commonJsModuleIndicator", () => undefined);
    const forOthers = /\bdeclare\s+(?:module\s*["']|global\b)|\bexport\s+as\s+namespace\b/; Object.defineProperty(target, "statements", { configurable: true, enumerable: true, get() { if (!real && isModule.test(read()) && !forOthers.test(read()) && /declaresForOthers|filesForAll/.test(new Error().stack)) return []; const r = force("statements"); Object.defineProperty(target, "statements", { value: r.statements, writable: true, configurable: true, enumerable: true }); return r.statements; }, set(v) { Object.defineProperty(target, "statements", { value: v, writable: true, configurable: true, enumerable: true }); } });
    let specs; Object.defineProperty(target, "imports", { configurable: true, enumerable: true, get: () => specs ??= /\bimport\b|\bfrom\b/.test(read()) ? ts.preProcessFile(read(), true, false).importedFiles.map((i) => ({ kind: ts.SyntaxKind.StringLiteral, text: i.fileName, pos: i.pos, end: i.end, parent: f, flags: 0, __spec: true, getSourceFile: () => f })) : [], set() {} });
  }
  f = target; parsedCache.set(name, f); return f;
}
/** What createProgram collects into `imports`. */
function importsOf(ts, sf) { const out = []; const visit = (n) => { const s = ts.isImportDeclaration(n) || ts.isExportDeclaration(n) ? n.moduleSpecifier : ts.isImportEqualsDeclaration(n) && ts.isExternalModuleReference(n.moduleReference) ? n.moduleReference.expression : ts.isImportTypeNode(n) && ts.isLiteralTypeNode(n.argument) ? n.argument.literal : ts.isCallExpression(n) && n.expression.kind === ts.SyntaxKind.ImportKeyword ? n.arguments[0] : undefined; if (s && ts.isStringLiteralLike(s)) out.push(s); ts.forEachChild(n, visit); }; ts.forEachChild(sf, visit); return out; }

function createLazyProgram({ ts, roots, options, host, open }) {
  const stats = { forced: 0, forcedMs: 0 };
  // The host's rewritten texts for the project's own files, before 7.1 opens the project.
  const texts = new Map(), isOwn = (f) => !/\.d\.[cm]?ts$/.test(f) && !f.includes("/node_modules/");
  const program = {};
  const langOpts = { languageVersion: options.target ?? 99, impliedNodeFormat: undefined, jsDocParsingMode: 0 };
  const eager = new Map(); const load = (f) => { let s = eager.get(f); if (!s) { const fmt = ts.getImpliedNodeFormatForFile?.(f, undefined, host, options); s = host.getSourceFile(f, { ...langOpts, impliedNodeFormat: fmt }); if (s) s.impliedNodeFormat = fmt; if (s) { ts.setParentRecursive?.(s, false); s.path ??= f; s.resolvedPath ??= f; s.originalFileName ??= f; s.imports ??= importsOf(ts, s); s.moduleAugmentations ??= []; s.ambientModuleNames ??= []; } eager.set(f, s); } return s; };
  for (const f of roots) if (isOwn(f)) { const s = load(f), disk = (globalThis.__disk ?? ts.sys.readFile)(f); if (s && s.text !== disk) texts.set(f, s.text); }
  const { p7, bridge } = open(texts); const names = p7.getSourceFileNames(), files = [], byName = new Map(), canon = (f) => ts.sys.useCaseSensitiveFileNames ? f : f.toLowerCase();
  for (const f of names) { const s = isOwn(f) ? load(f) : /\.json$/.test(f) ? load(f) : lazyFile(ts, f, { ...langOpts, impliedNodeFormat: undefined }, stats, () => ts.getImpliedNodeFormatForFile?.(f, undefined, host, options)); if (!s) continue; files.push(s); byName.set(canon(f), s); }
  const meta = new Map(), metaOf = (sf) => { let m = meta.get(sf); if (!m) meta.set(sf, m = p7.getSourceFileMetadata(sf.fileName) ?? {}); return m; };
  const isLib = (f) => /\/lib\.[^/]*d\.ts$/.test(f.fileName) && f.fileName.includes("typescript-"), sys = { getCurrentDirectory: () => host.getCurrentDirectory(), getCanonicalFileName: (f) => host.getCanonicalFileName(f), getNewLine: () => "\n" };
  Object.assign(program, {
    __lazy: stats, getSourceFiles: () => files, getSourceFile: (f) => byName.get(canon(f)) ?? byName.get(canon(require("node:path").resolve(sys.getCurrentDirectory(), f))), getSourceFileByPath: (f) => byName.get(f), getRootFileNames: () => roots, getCompilerOptions: () => options, getCurrentDirectory: sys.getCurrentDirectory,
    isSourceFileDefaultLibrary: isLib, isSourceFileFromExternalLibrary: (f) => !!f && !!metaOf(f).isFromExternalLibrary, getTypeChecker: () => bridge(program).checker, getCanonicalFileName: sys.getCanonicalFileName,
    getSyntacticDiagnostics: (sf) => (sf ? [sf] : files.filter((f) => isOwn(f.fileName))).flatMap((f) => f.parseDiagnostics ?? []), getOptionsDiagnostics: () => [], getGlobalDiagnostics: () => [], getConfigFileParsingDiagnostics: () => [], getProjectReferences: () => undefined, getResolvedProjectReferences: () => undefined,
    getModeForUsageLocation: (file, usage) => ts.getModeForUsageLocation(file, usage, options), getModeForResolutionAtIndex: () => undefined, getImpliedNodeFormatForEmit: (f) => f.impliedNodeFormat, getEmitModuleFormatOfFile: () => options.module, getEmitModuleFormatOfFileWorker: () => options.module, getDefaultResolutionModeForFile: () => undefined, isSourceOfProjectReferenceRedirect: () => false, getSourceOfProjectReferenceRedirect: () => undefined,
    fileExists: (f) => host.fileExists(f), readFile: (f) => host.readFile(f), useCaseSensitiveFileNames: () => ts.sys.useCaseSensitiveFileNames, directoryExists: (f) => host.directoryExists?.(f), realpath: (f) => host.realpath?.(f) ?? f,
    getResolvedModule: (file, name) => { const r = p7.getResolvedModuleFromModuleSpecifier?.(name, file.fileName); return r && { resolvedModule: { ...r, resolvedFileName: r.resolvedFileName } }; }, getResolvedModuleFromModuleSpecifier: (spec, file) => { const n = (file ?? spec.getSourceFile()).fileName, r = p7.getResolvedModuleFromModuleSpecifier(spec.text, n); return r && { resolvedModule: r }; },
  });
  return new Proxy(program, { get(o, k) { if (k in o || typeof k === "symbol" || k === "then") return o[k]; (stats.missing ??= {})[k] = (stats.missing[k] ?? 0) + 1; return undefined; } });
}
module.exports = { createLazyProgram };
