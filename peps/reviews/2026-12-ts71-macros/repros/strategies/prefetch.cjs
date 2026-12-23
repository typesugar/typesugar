// `cache`, after asking the usual questions about every source file in a few large requests, before the first macro runs.
// Round 1: the symbol at every name, module specifier and property access; the type of every expression; the signature of every call. Round 2: what each alias stands for.
// PREFETCH=sym,type,sig,alias picks the parts.
module.exports = (b) => {
  const { ts } = b, want = new Set((process.env.PREFETCH ?? "sym,type,sig,alias").split(",")), used = new Set(), given = new Map(), stats = { sent: 0, used: 0, ms: 0 };
  const cache = b.cache, get = cache.get.bind(cache); cache.get = (k) => { if (given.has(k) && !used.has(k)) { used.add(k); stats.used++; } return get(k); };
  const put = (k, v) => { given.set(k, 1); cache.set(k, v); stats.sent++; };
  const t0 = performance.now(), syms = [], types = [], calls = [], typesSeen = [];
  for (const sf of b.program.getSourceFiles()) {
    if (sf.isDeclarationFile || (b.changed && !b.changed.has(sf.fileName))) continue;
    const visit = (n, inType) => {
      const type = inType || ts.isTypeNode(n), k = n.kind, S = ts.SyntaxKind;
      if (k === S.Identifier || k === S.PropertyAccessExpression || (k === S.StringLiteral && (ts.isImportDeclaration(n.parent) || ts.isExportDeclaration(n.parent)))) syms.push(n);
      if (!type && ts.isExpression(n) && !ts.isDeclarationName?.(n) && k !== S.ParenthesizedExpression && !(k === S.Identifier && (ts.isImportSpecifier(n.parent) || (ts.isPropertyAccessExpression(n.parent) && n.parent.name === n)))) types.push(n);
      if (k === S.CallExpression) calls.push(n);
      ts.forEachChild(n, (c) => visit(c, type));
    };
    ts.forEachChild(sf, (c) => visit(c, false));
  }
  const map = (nodes) => nodes.map((n) => b.node7(n)).filter(Boolean), c = b.c7, found = [];
  if (want.has("sym")) { const ns = map(syms); c.getSymbolAtLocation(ns).forEach((s, i) => { put(`getSymbolAtLocation|${ns[i].__key}`, s); if (s) found.push(s); }); }
  if (want.has("type")) { const ns = map(types); c.getTypeAtLocation(ns).forEach((t, i) => { put(`getTypeAtLocation|${ns[i].__key}`, t); typesSeen.push(t); }); }
  if (want.has("sig")) { const ns = map(calls); b.api.batch(...ns.map((n) => c.getResolvedSignature.gen(n))).forEach((s, i) => put(`getResolvedSignature|${ns[i].__key}`, s)); }
  if (want.has("alias")) { const al = [...new Set(found)].filter((s) => s.flags & ts.SymbolFlags.Alias); b.api.batch(...al.map((s) => c.getAliasedSymbol.gen(s))).forEach((s, i) => put(`getAliasedSymbol|${b.idOf(al[i])},`, s)); }
  if (want.has("parts")) { // what a walk over the types of all expressions asks: each type's parts, in one message per level
    const { TypeFlags: F } = ts, seen = new Set(); let level = [...new Set(typesSeen)].filter(Boolean); const isLib = (t) => { const d = t.symbol && b.type(t).symbol?.declarations; return !!d?.length && d.every((x) => b.program.isSourceFileDefaultLibrary(x.getSourceFile())); };
    for (let depth = 0; depth < +(process.env.DEPTH ?? 1); depth++) {
      level = level.filter((t) => t && !seen.has(t) && !(t.flags & (F.Any | F.Unknown | F.Never)) && (seen.add(t), true)); if (!level.length) break;
      const qs = []; const q = (m, t, tail, ...a) => { const k = `${m}|${b.idOf(t)},${tail}`; if (!cache.has(k)) qs.push([k, c[m].gen(t, ...a)]); };
      for (const t of level) { q("getNonNullableType", t, ""); q("getAwaitedType", t, ""); if (t.flags & F.Object) { q("isArrayType", t, ""); q("getPropertiesOfType", t, ""); q("getSignaturesOfType", t, "0", 0); q("getIndexInfosOfType", t, ""); } }
      const got = b.api.batch(...qs.map((x) => x[1])), props = []; qs.forEach(([k], i) => { put(k, got[i]); if (k.startsWith("getPropertiesOfType")) props.push(...(got[i] ?? [])); });
      const ps = [...new Set(props)].filter((s) => !cache.has(`getTypeOfSymbol|${b.idOf(s)},`)), pt = ps.length ? c.getTypeOfSymbol(ps) : []; ps.forEach((s, i) => put(`getTypeOfSymbol|${b.idOf(s)},`, pt[i])); level = pt;
    }
  }
  stats.ms = Math.round(performance.now() - t0);
  return { stats, ask: (_b, _k, _gen, sync) => sync() };
};
