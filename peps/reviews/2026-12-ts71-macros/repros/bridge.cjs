// A checker with TypeScript 6's shape that answers from TypeScript 7.1 (`typescript/sync`), for programs whose syntax trees are TypeScript 6's.
// TypeScript 6 parses, builds nodes and prints; 7.1 answers every question about types. Every question goes through Asker.ask().
"use strict";
const { API } = require("typescript/sync"), ast7 = require("typescript/ast"), { createFileSystemLayer } = require("typescript/fs"), sync7 = require("typescript/sync");
const fs = require("node:fs");
const NODE_LEN = 28, NODE_LIST = 0xffffffff;
const isInternalProbe = (k) => typeof k === "symbol" || k === "then" || k === "toJSON" || k === "constructor" || k === "inspect";

/** Numbers of an enum that differ between the versions, matched by member name. */
function flagTranslator(from, to) {
  const bits = []; let same = 0;
  for (let b = 1; b > 0 && b <= 2 ** 30; b *= 2) { const name = Object.keys(from).find((k) => from[k] === b && isNaN(+k) && k in to); if (!name) continue; if (to[name] === b) same |= b; else bits.push([b, to[name]]); }
  return (v) => { let r = v & same; for (const [a, z] of bits) if (v & a) r |= z; return r; };
}

class Bridge {
  /** @param o { ts, program, configFile, rootNames, options, texts: Map<fileName, text>, strategy, api, unknown } */
  constructor(o) {
    Object.assign(this, o); const { ts } = o;
    this.stats = { questions: 0, distinct: 0, byMethod: {}, files7: 0, requests: 0, rpcMs: 0, prefetched: 0 };
    const own = !o.api; this.api = o.api ?? new API();
    // Count every message, whatever sent it.
    const c = this.api.client; if (!c.__counted) { c.__counted = true; c.__n = 0; c.__ms = 0; c.__in = 0; for (const m of ["requestSync", "requestBinarySync"]) { const t = c.transport, f = t[m].bind(t); t[m] = (method, p) => { const s = performance.now(); const r = f(method, p); c.__n++; c.__ms += performance.now() - s; c.__in += r.length; if (process.env.TRACE7) { const e = (c.__by ??= {})[method] ??= [0, 0, 0]; e[0]++; e[1] += performance.now() - s; e[2] += r.length; } return r; }; } }
    this.client = c;
    const t0 = performance.now();
    this.snapshot = (o.base ?? this.api)[o.base ? "update" : "createSnapshot"]({ openProjects: [o.configFile], fileSystem: createFileSystemLayer([...o.texts]) });
    this.project = this.snapshot.getProjects()[0]; this.p7 = this.project.program; this.c7 = this.project.checker; this.stats.openMs = performance.now() - t0;
    this.byPath = new Map(); const canon = (f) => ts.sys.useCaseSensitiveFileNames ? f : f.toLowerCase(); this.canon = canon;
    for (const sf of o.program.getSourceFiles()) this.byPath.set(canon(sf.fileName), sf);
    const kinds7 = Object.entries(ast7.SyntaxKind).filter(([k]) => isNaN(+k)), alias = { EndOfFile: "EndOfFileToken", JSDocUnknownTag: "JSDocTag" };
    this.kindTo6 = new Map(); this.kindTo7 = new Map();
    for (const [k, v] of kinds7) { const n = alias[k] ?? k, six = ts.SyntaxKind[n]; if (six !== undefined && !/^(First|Last)/.test(k)) { if (!this.kindTo6.has(v)) this.kindTo6.set(v, six); if (!this.kindTo7.has(six)) this.kindTo7.set(six, v); } }
    this.objectFlags = flagTranslator(sync7.ObjectFlags, ts.ObjectFlags); this.checkFlags = flagTranslator(sync7.CheckFlags, ts.CheckFlags ?? {});
    this.types = new Map(); this.symbols = new Map(); this.signatures = new Map(); this.files = new Map(); this.handles = new WeakMap(); this.cache = new Map();
    this.checker = makeChecker(this);
    this.strategy ??= { ask: (_b, _key, gen, sync) => sync() };
  }
  // ---- nodes -------------------------------------------------------------------------------------------------------------------------------
  /** 7.1's encoded copy of a TypeScript 6 file, with a lookup from position and kind to index. */
  file7(sf) {
    let e = this.files.get(sf);
    if (e === undefined) { const f7 = this.p7.getSourceFile(sf.fileName); this.stats.files7++; if (!f7) { this.files.set(sf, null); return null; } if (f7.text !== sf.text) { (this.stats.textDiffers ??= []).push(sf.fileName); } e = { f7, view: f7.view, off: f7._offsetNodes, n: f7.nodes.length, map: undefined }; this.files.set(sf, e); }
    return e;
  }
  indexOf(sf, node) {
    const e = this.file7(sf); if (!e) return undefined; const { view, off } = e;
    if (node === sf) return 1;
    if (!e.map) { e.map = new Map(); for (let i = 2; i < e.n; i++) { const b = off + i * NODE_LEN, kind = view.getUint32(b, true); if (kind === NODE_LIST) continue; const key = view.getInt32(b + 4, true) * 67108864 + view.getInt32(b + 8, true), had = e.map.get(key); if (had === undefined) e.map.set(key, i); else if (typeof had === "number") e.map.set(key, [had, i]); else had.push(i); } }
    const hit = e.map.get(node.pos * 67108864 + node.end), kind = this.kindTo7.get(node.kind); if (hit === undefined) return undefined;
    for (const i of typeof hit === "number" ? [hit] : hit) if (view.getUint32(off + i * NODE_LEN, true) === kind) return i;
    return undefined;
  }
  /** The node 7.1 is asked about: an object its API takes as a node. Undefined for a node outside the program. */
  node7(node) {
    node = this.ts.getParseTreeNode(node); if (!node) return undefined;
    let h = this.handles.get(node);
    if (h === undefined) { const sf = node.getSourceFile(), i = this.byPath.get(this.canon(sf.fileName)) === sf ? this.indexOf(sf, node) : undefined; h = i === undefined ? null : this.file7(sf).f7.getOrCreateNodeAtIndex(i); if (h) h.__key = `${i}.${this.file7(sf).f7.handleFileKey}`; else (this.stats.unmapped ??= {})[`${this.ts.SyntaxKind[node.kind]}${this.byPath.get(this.canon(sf.fileName)) === sf ? "" : " (file outside)"}`] = 1; this.handles.set(node, h); }
    return h ?? undefined;
  }
  /** The TypeScript 6 node a handle of 7.1 names. */
  node6(handle) {
    if (!handle) return undefined;
    const sf = this.byPath.get(handle.path) ?? this.byPath.get(this.canon(handle.path)); if (!sf) { (this.stats.noFile ??= new Set()).add(handle.path); return undefined; }
    if (handle.index === 1) return sf;
    const e = this.file7(sf); if (!e) return undefined; const got = (e.nodes6 ??= new Map()).get(handle.index); if (got) return got;
    const b = e.off + handle.index * NODE_LEN, pos = e.view.getInt32(b + 4, true), end = e.view.getInt32(b + 8, true), n = this.find6(sf, pos, end, this.kindTo6.get(handle.kind));
    if (!n) (this.stats.lost ??= {})[this.ts.SyntaxKind[this.kindTo6.get(handle.kind)] ?? `7:${ast7.SyntaxKind[handle.kind]}`] = `${sf.fileName}:${pos}-${end}`; else e.nodes6.set(handle.index, n);
    return n;
  }
  find6(sf, pos, end, kind) {
    const { ts } = this; let at = sf, best;
    for (;;) {
      if (at.pos === pos && at.end === end && at.kind === kind) best = at;
      let next; const list = at === sf ? sf.statements : undefined;
      if (list) { let lo = 0, hi = list.length - 1; while (lo <= hi) { const m = (lo + hi) >> 1; if (list[m].end < end) lo = m + 1; else if (list[m].pos > pos) hi = m - 1; else { next = list[m]; break; } } next ??= sf.endOfFileToken.pos <= pos ? sf.endOfFileToken : undefined; }
      else { const seen = (c) => { if (c.pos <= pos && c.end >= end && !(c.pos === c.end && c.kind !== kind)) { next = c; return true; } }; ts.forEachChild(at, seen); if (!next && at.jsDoc) at.jsDoc.some(seen); }
      if (!next) return best; at = next;
    }
  }
  // ---- wrappers: one per object of 7.1, so `===` works ----------------------------------------------------------------------------------------
  type(t) { if (!t) return undefined; let w = this.types.get(t); if (!w) this.types.set(t, w = new Type6(t, this)); return w; }
  /** The symbol of a file nobody has read: its declaration is known, the rest is asked for when used. */
  moduleSymbol(f) {
    const m = this.modules ??= new Map(), had = m.get(this.canon(f.fileName)); if (had) return had; const b = this, w = Object.create(Symbol6.prototype); Object.defineProperty(w, "b", { value: b }); w._d = [f]; w._vd = f;
    const real = () => { const s = b.ask(b.c7, "getSymbolAtLocation", `file ${f.fileName}`, [b.node7(f)]); b.adopt(w, s); return s; };
    for (const k of ["s7", "flags", "escapedName", "id"]) Object.defineProperty(w, k, { configurable: true, get: () => { const s = real(); return k === "s7" ? s : s[k]; } }); m.set(this.canon(f.fileName), w); return w;
  }
  adopt(w, s) { this.symbols.set(s, w); for (const [k, v] of [["s7", s], ["flags", s.flags], ["escapedName", s.escapedName], ["id", s.id]]) Object.defineProperty(w, k, { value: v, configurable: true, writable: true }); return w; }
  symbol(s) { if (!s) return undefined; let w = this.symbols.get(s); if (!w && this.modules && s.valueDeclaration?.index === 1) { const m = this.modules.get(this.canon(s.valueDeclaration.path)); if (m) return this.adopt(m, s); } if (!w) this.symbols.set(s, w = new Symbol6(s, this)); return w; }
  signature(s) { if (!s) return undefined; let w = this.signatures.get(s); if (!w) this.signatures.set(s, w = new Signature6(s, this)); return w; }
  /** getPropertyOfType from the type's property list, fetched when a second name is asked about; 7.1 is asked for names that every object or function has. */
  property(t, name) {
    const ask = () => this.symbol(this.ask(this.c7, "getPropertyOfType", `${id(t.t7)},${name}`, [t.t7, name])); const m = this.propsOf ??= new Map(); let e = m.get(t); if (!e) { m.set(t, e = { first: name, by: undefined }); return ask(); }
    if (!e.by) { if (e.first === name) return ask(); e.by = new Map((this.checker.getPropertiesOfType(t)).map((s) => [s.escapedName, s])); }
    const got = e.by.get(this.ts.escapeLeadingUnderscores(name)); if (got) return got;
    if (!this.everywhere) { this.everywhere = new Set(); const lib = this.program.getSourceFiles().find((f) => this.program.isSourceFileDefaultLibrary(f)); for (const n of ["Object", "Function", "CallableFunction", "NewableFunction"]) { const s = this.checker.resolveName(n, lib, this.ts.SymbolFlags.Interface, false); if (s) for (const p of this.checker.getPropertiesOfType(this.checker.getDeclaredTypeOfSymbol(s))) this.everywhere.add(p.escapedName); } }
    return this.everywhere.has(this.ts.escapeLeadingUnderscores(name)) ? ask() : undefined;
  }
  /** getSymbolsInScope without sending every global each time: names from TypeScript 6's binder, their symbols in one message, the globals once per kind. */
  scope(node, meaning) {
    const { ts } = this; node = ts.getParseTreeNode(node); if (!node) return []; const sf = node.getSourceFile(); if (!sf.locals) ts.bindSourceFile(sf, this.program.getCompilerOptions());
    const names = new Set(), F = ts.SymbolFlags, take = (s, m) => { if (((s.flags | (s.exportSymbol?.flags ?? 0)) & m) && !names.has(s.escapedName)) names.add(s.escapedName); };
    let fixed = false, args = false; for (let at = node; at; fixed = ts.isClassElement(at) && ts.canHaveModifiers(at) && !!ts.getModifiers(at)?.some((m) => m.kind === ts.SyntaxKind.StaticKeyword), at = at.parent) {
      if (at.locals && !(ts.isSourceFile(at) && !ts.isExternalModule(at))) at.locals.forEach((s) => take(s, meaning));
      if ((ts.isSourceFile(at) && ts.isExternalModule(at)) || ts.isModuleDeclaration(at)) at.symbol?.exports?.forEach((s) => { if (!s.declarations?.some((d) => ts.isExportSpecifier(d) || ts.isNamespaceExport(d)) && s.escapedName !== "default") take(s, meaning & F.ModuleMember); });
      else if (ts.isEnumDeclaration(at)) at.symbol?.exports?.forEach((s) => take(s, meaning & F.EnumMember));
      else if (ts.isClassLike(at) || ts.isInterfaceDeclaration(at)) { if (ts.isClassExpression(at) && at.name) take(at.symbol, meaning); if (!fixed) at.symbol?.members?.forEach((s) => take(s, meaning & F.Type)); }
      else if (ts.isFunctionExpression(at) && at.name) take(at.symbol, meaning);
      if (ts.isFunctionLike(at) && !ts.isArrowFunction(at) && at.body) args = true;
    }
    names.delete("this"); if (args && meaning & F.Value) names.add("arguments"); const n7 = this.node7(node), all = [...names], key = (x) => `resolveName|${ts.unescapeLeadingUnderscores(x)},${meaning},${n7.__key},false`, miss = all.filter((x) => !this.cache.has(key(x)));
    if (miss.length) { const got = this.api.batch(...miss.map((x) => this.c7.resolveName.gen(ts.unescapeLeadingUnderscores(x), meaning, n7, false))); miss.forEach((x, i) => this.cache.set(key(x), got[i])); this.stats.distinct += miss.length; }
    const out = all.map((x) => this.symbol(this.cache.get(key(x)))).filter(Boolean);
    let g = (this.globals ??= new Map()).get(meaning); if (!g) { const lib = this.program.getSourceFiles().find((f) => this.program.isSourceFileDefaultLibrary(f) && /lib\.es5/.test(f.fileName)); g = this.ask(this.c7, "getSymbolsInScope", `globals,${meaning}`, [this.node7(lib), meaning]).map((s) => this.symbol(s)); this.globals.set(meaning, g); }
    for (const s of g) if (!names.has(s.escapedName)) out.push(s); return out;
  }
  /** One question. `of` is the API object that has `method`; `args` are API objects and plain values. The answer is 7.1's, unwrapped. */
  ask(of, method, key, args) {
    this.stats.questions++; const k = `${method}|${key}`;
    if (this.cache.has(k)) return this.cache.get(k);
    this.stats.distinct++; this.stats.byMethod[method] = (this.stats.byMethod[method] ?? 0) + 1;
    const got = this.strategy.ask(this, k, () => of[method].gen(...args), () => of[method](...args), { of, method, args });
    this.cache.set(k, got); return got;
  }
}
const id = (x) => x === undefined ? "" : x.__key ?? (x.__key = `${x.constructor?.name?.[0] ?? "o"}${x.reference ? `${x.reference.file ?? "s"}:${x.id}` : x.id}`);

class Type6 {
  constructor(t, b) { this.t7 = t; Object.defineProperty(this, "b", { value: b, enumerable: false }); this.flags = t.flags; this.id = t.id; const v = t.value; if (v !== undefined) this.value = typeof v === "bigint" ? { negative: v < 0n, base10Value: String(v < 0n ? -v : v) } : v; if (t.intrinsicName !== undefined) this.intrinsicName = t.intrinsicName; }
  get checker() { return this.b.checker; }
  get objectFlags() { return this._of ??= this.b.objectFlags(this.t7.objectFlags); }
  q(method, ...args) { return this.b.ask(this.t7, method, id(this.t7) + (args.length ? "," + args.join() : ""), args); }
  get symbol() { return this._sym === undefined ? (this._sym = this.t7.symbol === undefined ? null : this.b.symbol(this.q("getSymbol"))) ?? undefined : this._sym ?? undefined; }
  get aliasSymbol() { return this.t7.aliasSymbol === undefined ? undefined : this.b.symbol(this.q("getAliasSymbol")); }
  get aliasTypeArguments() { return this.t7.aliasSymbol === undefined ? undefined : list(this.q("getAliasTypeArguments"), (t) => this.b.type(t)); }
  get types() { const { ts } = this.b; return this._types ??= this.flags & (ts.TypeFlags.UnionOrIntersection) ? (this.q("getTypes") ?? []).map((t) => this.b.type(t)) : undefined; }
  get target() { return this.t7.target === undefined ? undefined : this.b.type(this.q("getTarget")); }
  get typeParameters() { return list(this.t7.typeParameters?.length ? this.q("getTypeParameters") : undefined, (t) => this.b.type(t)); }
  get outerTypeParameters() { return list(this.t7.outerTypeParameters?.length ? this.q("getOuterTypeParameters") : undefined, (t) => this.b.type(t)); }
  get localTypeParameters() { return list(this.t7.localTypeParameters?.length ? this.q("getLocalTypeParameters") : undefined, (t) => this.b.type(t)); }
  get thisType() { return this.t7.thisType === undefined ? undefined : this.b.type(this.q("getThisType")); }
  get isThisType() { return this.t7.isThisType; }
  get elementFlags() { return this.t7.elementFlags; } get fixedLength() { return this.t7.fixedLength; } get readonly() { return this.t7.readonly; }
  get minLength() { const { ElementFlags } = this.b.ts, f = this.t7.elementFlags; return f && f.filter((x) => x & (ElementFlags.Required | ElementFlags.Variadic)).length; }
  get hasRestElement() { const { ElementFlags } = this.b.ts, f = this.t7.elementFlags; return f && f.some((x) => x & ElementFlags.Variable); }
  get combinedFlags() { return this.t7.elementFlags?.reduce((a, x) => a | x, 0); }
  get labeledElementDeclarations() { return this.t7.labeledElementDeclarations?.map((h) => this.b.node6(h)); }
  get objectType() { return this.t7.objectType === undefined ? undefined : this.b.type(this.q("getObjectType")); }
  get indexType() { return this.t7.indexType === undefined ? undefined : this.b.type(this.q("getIndexType")); }
  get checkType() { return this.t7.checkType === undefined ? undefined : this.b.type(this.q("getCheckType")); }
  get extendsType() { return this.t7.extendsType === undefined ? undefined : this.b.type(this.q("getExtendsType")); }
  get type() { return this.flags & this.b.ts.TypeFlags.Index ? this.target : undefined; }
  get texts() { return this.t7.texts; }
  get regularType() { return this.t7.regularType === undefined ? undefined : this.b.type(this.q("getRegularType")); }
  get freshType() { return this.t7.freshType === undefined ? undefined : this.b.type(this.q("getFreshType")); }
  get constraintType() { return this.t7.constraintType === undefined ? undefined : this.b.type(this.q("getConstraintType")); }
  get typeParameter() { return this.t7.typeParameter === undefined ? undefined : this.b.type(this.q("getTypeParameter")); }
  get resolvedTypeArguments() { return this.objectFlags & this.b.ts.ObjectFlags.Reference ? this.b.checker.getTypeArguments(this) : undefined; }
  get typeArguments() { return this.resolvedTypeArguments; }
  get escapedName() { return this.t7.escapedName; }
  get debugIntrinsicName() { return undefined; }
  getFlags() { return this.flags; } getSymbol() { return this.symbol; }
  getProperties() { return this.b.checker.getPropertiesOfType(this); } getProperty(n) { return this.b.checker.getPropertyOfType(this, n); }
  getApparentProperties() { return (this.q("getApparentProperties") ?? []).map((s) => this.b.symbol(s)); }
  getCallSignatures() { return this.b.checker.getSignaturesOfType(this, 0); } getConstructSignatures() { return this.b.checker.getSignaturesOfType(this, 1); }
  getStringIndexType() { return this.b.checker.getIndexTypeOfType(this, 0); } getNumberIndexType() { return this.b.checker.getIndexTypeOfType(this, 1); }
  getBaseTypes() { return this.isClassOrInterface() ? this.b.checker.getBaseTypes(this) : undefined; } getNonNullableType() { return this.b.checker.getNonNullableType(this); }
  getConstraint() { return this.b.checker.getBaseConstraintOfType(this); } getDefault() { return this.b.checker.getDefaultFromTypeParameter(this); }
  isUnion() { return !!(this.flags & this.b.ts.TypeFlags.Union); } isIntersection() { return !!(this.flags & this.b.ts.TypeFlags.Intersection); } isUnionOrIntersection() { return !!(this.flags & this.b.ts.TypeFlags.UnionOrIntersection); }
  isLiteral() { return !!(this.flags & (this.b.ts.TypeFlags.StringLiteral | this.b.ts.TypeFlags.NumberLiteral | this.b.ts.TypeFlags.BigIntLiteral)); }
  isStringLiteral() { return !!(this.flags & this.b.ts.TypeFlags.StringLiteral); } isNumberLiteral() { return !!(this.flags & this.b.ts.TypeFlags.NumberLiteral); } isTypeParameter() { return !!(this.flags & this.b.ts.TypeFlags.TypeParameter); }
  isIndexType() { return !!(this.flags & this.b.ts.TypeFlags.Index); }
  isClassOrInterface() { return !!(this.objectFlags & this.b.ts.ObjectFlags.ClassOrInterface) && !!(this.flags & this.b.ts.TypeFlags.Object); } isClass() { return !!(this.objectFlags & this.b.ts.ObjectFlags.Class) && !!(this.flags & this.b.ts.TypeFlags.Object); }
}
const list = (xs, f) => xs === undefined ? undefined : xs.map(f);

class Symbol6 {
  constructor(s, b) { this.s7 = s; Object.defineProperty(this, "b", { value: b, enumerable: false }); this.flags = s.flags; this.escapedName = s.escapedName; this.id = s.id; }
  get name() { return this.b.ts.symbolName(this); }
  q(method) { return this.b.ask(this.s7, method, id(this.s7), []); }
  get declarations() { if (this._d === undefined) { const d = this.s7.declarations.map((h) => this.b.node6(h)).filter(Boolean); this._d = d.length ? d : null; } return this._d ?? undefined; }
  get valueDeclaration() { return this._vd === undefined ? (this._vd = this.b.node6(this.s7.valueDeclaration) ?? null) ?? undefined : this._vd ?? undefined; }
  get links() { return { checkFlags: this.b.checkFlags(this.s7.checkFlags) }; }
  get parent() { return this.s7.parent === undefined ? undefined : this.b.symbol(this.q("getParent")); }
  table(method) { const m = this.q(method); if (!m?.size) return undefined; return new Map([...m].map(([k, v]) => [k, this.b.symbol(v)])); }
  get members() { return this._m === undefined ? (this._m = this.table("getMembers") ?? null) ?? undefined : this._m ?? undefined; }
  get exports() { return this._e === undefined ? (this._e = this.table("getExports") ?? null) ?? undefined : this._e ?? undefined; }
  getFlags() { return this.flags; } getEscapedName() { return this.escapedName; } getName() { return this.name; } getDeclarations() { return this.declarations; }
  getDocumentationComment(c) { const t = this.b.ask(this.b.c7, "getDocumentationCommentOfSymbol", id(this.s7), [this.s7]); return t ? [{ kind: "text", text: t }] : []; }
  getJsDocTags() { return (this.b.ask(this.b.c7, "getJsDocTagsOfSymbol", id(this.s7), [this.s7]) ?? []).map((t) => ({ name: t.name, text: t.text ? [{ kind: "text", text: typeof t.text === "string" ? t.text : t.text.map((p) => p.text).join("") }] : undefined })); }
}

class Signature6 {
  constructor(s, b) { this.g7 = s; Object.defineProperty(this, "b", { value: b, enumerable: false }); }
  q(method, ...a) { return this.b.ask(this.g7, method, id(this.g7) + (a.length ? "," + a : ""), a); }
  get checker() { return this.b.checker; }
  get declaration() { return this._d === undefined ? (this._d = this.b.node6(this.g7.declaration) ?? null) ?? undefined : this._d ?? undefined; }
  get parameters() { return this._p ??= this.g7.parameters.length ? (this.q("getParameters") ?? []).map((s) => this.b.symbol(s)) : []; }
  get typeParameters() { return this.g7.typeParameters?.length ? this.q("getTypeParameters").map((t) => this.b.type(t)) : undefined; }
  get thisParameter() { return this.g7.thisParameter === undefined ? undefined : this.b.symbol(this.q("getThisParameter")); }
  get target() { return this.g7.target === undefined ? undefined : this.b.signature(this.q("getTarget")); }
  getDeclaration() { return this.declaration; } getTypeParameters() { return this.typeParameters; } getParameters() { return this.parameters; }
  getReturnType() { return this.b.type(this.q("getReturnType")); } getTypeParameterAtPosition(i) { return this.b.type(this.q("getTypeParameterAtPosition", i)); }
  getDocumentationComment() { const d = this.declaration, s = d && this.b.checker.getSymbolAtLocation(d.name ?? d); return s ? s.getDocumentationComment() : []; } getJsDocTags() { return []; }
}

function makeChecker(b) {
  const { ts } = b, c7 = () => b.c7, T = (t) => b.type(t), S = (s) => b.symbol(s);
  const t7 = (t) => t.t7, s7 = (s) => s.s7;
  // TypeScript 6 answers a node it can't resolve (a macro's own, a detached one) with its error type: an `any` that macros tell from a written one by this name.
  let error; const err = () => error ??= Object.assign(Object.create(Object.getPrototypeOf(T(b.ask(b.c7, "getAnyType", "", [])))), T(b.ask(b.c7, "getAnyType", "", [])), { intrinsicName: "error" });
  const at = (method, node, wrap, none) => { const n = b.node7(node); return n ? wrap(b.ask(c7(), method, n.__key, [n])) : none?.(); };
  const typeQ = (m, wrap) => (t, ...a) => wrap(b.ask(c7(), m, id(t.t7) + "," + a.join(), [t.t7, ...a]));
  const symQ = (m, wrap) => (s, ...a) => wrap(b.ask(c7(), m, id(s.s7) + "," + a.join(), [s.s7, ...a]));
  const sigQ = (m, wrap) => (g, ...a) => wrap(b.ask(c7(), m, id(g.g7) + "," + a.join(), [g.g7, ...a]));
  const same = (x) => x, many = (w) => (xs) => (xs ?? []).map(w), intr = (m) => () => T(b.ask(c7(), m, "", []));
  const here = (n) => n && b.node7(n);
  const info = (i) => i && { keyType: T(i.keyType), type: T(i.valueType), isReadonly: i.isReadonly, declaration: b.node6(i.declaration) };
  /** Nodes that 7.1 wrote for a type: rebuilt with TypeScript 6's factory by parsing 7.1's text (prototype only). */
  const reparse = (text) => { const sf = ts.createSourceFile("t.ts", `type T = ${text};`, 99, true), n = sf.statements[0].type; const strip = (x) => { ts.forEachChild(x, strip); }; strip(n); return ts.visitEachChild ? cloneDeep(ts, n) : n; };
  const checker = {
    getSymbolAtLocation(node) {
      if (node.__spec) { const sf = node.getSourceFile(), from = sf.fileName, key = (n, m) => `getResolvedModule|${from},${n.text},${m}`; if (!b.cache.has(key(node, 99))) { const all = [...new Map(sf.imports.map((n) => [n.text, n])).values()], got = b.api.batch(...all.map((n) => b.p7.getResolvedModule.gen(from, n.text, 99))); all.forEach((n, i) => b.cache.set(key(n, 99), got[i])); }
        const r = [99, 1, 0].reduce((got, mode) => got ?? b.ask(b.p7, "getResolvedModule", `${from},${node.text},${mode}`, [from, node.text, mode]), undefined), f = r && b.program.getSourceFile(r.resolvedFileName); return f && b.moduleSymbol(f); }
      const n = ts.getParseTreeNode(node); if (!n) return undefined;
      return at("getSymbolAtLocation", n, S);
    },
    getTypeAtLocation: (n) => at("getTypeAtLocation", n, T, err),
    getTypeFromTypeNode: (n) => at("getTypeFromTypeNode", n, T, err),
    getResolvedSignature: (n) => at("getResolvedSignature", n, (s) => b.signature(s)),
    getSignatureFromDeclaration: (n) => at("getSignatureFromDeclaration", n, (s) => b.signature(s)),
    getContextualType: (n) => at("getContextualType", n, T),
    getShorthandAssignmentValueSymbol: (n) => n && at("getShorthandAssignmentValueSymbol", n, S),
    getExportSpecifierLocalTargetSymbol: (n) => at("getExportSpecifierLocalTargetSymbol", n, S),
    getPropertySymbolOfDestructuringAssignment: (n) => at("getPropertySymbolOfDestructuringAssignment", n, S),
    getConstantValue: (n) => at("getConstantValue", n, same), isImplementationOfOverload: (n) => at("isImplementationOfOverload", n, same), isOptionalParameter: (n) => !!at("isOptionalParameter", n, same), isContextSensitive: (n) => !!at("isContextSensitive", n, same),
    getTypeOfSymbolAtLocation(s, node) { const n = here(node); return n ? T(b.ask(c7(), "getTypeOfSymbolAtLocation", `${id(s.s7)},${n.__key}`, [s.s7, n])) : err(); },
    getTypeOfSymbol: symQ("getTypeOfSymbol", T), getDeclaredTypeOfSymbol: symQ("getDeclaredTypeOfSymbol", T),
    getAliasedSymbol: symQ("getAliasedSymbol", S), getImmediateAliasedSymbol: symQ("getImmediateAliasedSymbol", S), getExportSymbolOfSymbol: symQ("getExportSymbolOfSymbol", S), getMergedSymbol: symQ("getMergedSymbol", S),
    getExportsOfModule: symQ("getExportsOfModule", many(S)), tryGetMemberInModuleExports: (name, s) => S(b.ask(c7(), "getMemberInModuleExports", `${id(s.s7)},${name}`, [s.s7, name])), getExportsAndPropertiesOfModule: symQ("getExportsOfModule", many(S)),
    getFullyQualifiedName: symQ("getFullyQualifiedName", same), getRootSymbols: symQ("getRootSymbols", many(S)), isUndefinedSymbol: symQ("isUndefinedSymbol", same), isUnknownSymbol: symQ("isUnknownSymbol", same), isArgumentsSymbol: symQ("isArgumentsSymbol", same), getAmbientModules: () => many(S)(b.ask(c7(), "getAmbientModules", "", [])),
    getPropertiesOfType: typeQ("getPropertiesOfType", many(S)), getPropertyOfType: (t, name) => process.env.PROPS ? b.property(t, name) : typeQ("getPropertyOfType", S)(t, name), getTypeOfPropertyOfType: typeQ("getTypeOfPropertyOfType", T),
    getSignaturesOfType: typeQ("getSignaturesOfType", many((s) => b.signature(s))), getIndexInfosOfType: typeQ("getIndexInfosOfType", many(info)), getIndexInfoOfType: typeQ("getIndexInfoOfType", info), getIndexTypeOfType: typeQ("getIndexTypeOfType", T),
    getBaseTypes: typeQ("getBaseTypes", many(T)), getBaseTypeOfLiteralType: typeQ("getBaseTypeOfLiteralType", T), getWidenedType: typeQ("getWidenedType", T), getAwaitedType: typeQ("getAwaitedType", T), getNonNullableType: typeQ("getNonNullableType", T), getNullableType: typeQ("getNullableType", T),
    getApparentType: typeQ("getApparentType", T), getReducedType: typeQ("getReducedType", T), getBaseConstraintOfType: typeQ("getBaseConstraintOfType", T), getDefaultFromTypeParameter: typeQ("getDefaultFromTypeParameter", T), getTypeArguments: typeQ("getTypeArguments", many(T)),
    isArrayType: typeQ("isArrayType", same), isTupleType: typeQ("isTupleType", same), isArrayLikeType: typeQ("isArrayLikeType", same),
    getPrivateIdentifierPropertyOfType(t, name, node) { const n = here(node); return n && S(b.ask(c7(), "getPrivateIdentifierPropertyOfType", `${id(t.t7)},${name},${n.__key}`, [t.t7, name, n])); },
    isTypeAssignableTo: (x, y) => x === y || b.ask(c7(), "isTypeAssignableTo", `${id(x.t7)},${id(y.t7)}`, [x.t7, y.t7]),
    getReturnTypeOfSignature: sigQ("getReturnTypeOfSignature", T), getTypeArgumentsForResolvedSignature: (g) => { const a = b.ask(g.g7, "getTypeArguments", id(g.g7), []); return a?.length ? a.map(T) : undefined; },
    getTypePredicateOfSignature: sigQ("getTypePredicateOfSignature", (p) => p && { kind: p.kind, type: T(p.type), parameterName: p.parameterName, parameterIndex: p.parameterIndex }),
    getSymbolsInScope(node, meaning) { if (process.env.SCOPE) return b.scope(node, meaning); const n = here(node); return n ? many(S)(b.ask(c7(), "getSymbolsInScope", `${n.__key},${meaning}`, [n, meaning])) : []; },
    resolveName(name, node, meaning, excludeGlobals) { const n = here(node); return S(b.ask(c7(), "resolveName", `${name},${meaning},${n?.__key},${!!excludeGlobals}`, [name, meaning, n, excludeGlobals])); },
    typeToString(t, node, flags) { const n = here(node); return b.ask(c7(), "typeToString", `${id(t.t7)},${n?.__key},${flags}`, [t.t7, n, flags]); },
    symbolToString(s, node, meaning, flags) { const n = here(node); return b.ask(c7(), "symbolToString", `${id(s.s7)},${n?.__key},${meaning},${flags}`, [s.s7, n, meaning, flags]); },
    signatureToString(g, node, flags) { const n = here(node); return b.ask(c7(), "signatureToString", `${id(g.g7)},${n?.__key},${flags}`, [g.g7, n, flags]); },
    typeToTypeNode(t, node, flags) { const n = here(node); const got = b.ask(c7(), "typeToTypeNode", `${id(t.t7)},${n?.__key},${flags}`, [t.t7, n, flags]); return got && reparse(b.api.printer.printNode(got)); },
    getStringLiteralType: (v) => T(b.ask(c7(), "getStringLiteralType", v, [v])), getNumberLiteralType: (v) => T(b.ask(c7(), "getNumberLiteralType", String(v), [v])),
    getAnyType: intr("getAnyType"), getStringType: intr("getStringType"), getNumberType: intr("getNumberType"), getBooleanType: intr("getBooleanType"), getVoidType: intr("getVoidType"), getUndefinedType: intr("getUndefinedType"), getNullType: intr("getNullType"), getNeverType: intr("getNeverType"), getUnknownType: intr("getUnknownType"), getBigIntType: intr("getBigIntType"), getESSymbolType: intr("getESSymbolType"), getNonPrimitiveType: intr("getNonPrimitiveType"), getFalseType: intr("getFalseType"), getTrueType: intr("getTrueType"),
    isUnknownSignature: sigQ("isUnknownSignature", same),
  };
  // A method the facade lacks is a gap to know about, not `undefined is not a function` somewhere deep in a macro.
  return new Proxy(checker, { get(o, k) { if (k in o || isInternalProbe(k)) return o[k]; (b.stats.missing ??= {})[k] = (b.stats.missing[k] ?? 0) + 1; return undefined; } });
}
const cloneDeep = (ts, n) => { const c = ts.visitEachChild(n, (x) => cloneDeep(ts, x), undefined); const r = c === n ? ts.factory.cloneNode(n) : c; ts.setTextRange(r, { pos: -1, end: -1 }); return r; };
Bridge.prototype.idOf = (x) => id(x);
module.exports = { Bridge, Type6, Symbol6, Signature6 };
