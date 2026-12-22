const ts = require("typescript"), fs = require("node:fs"), path = require("node:path"), { defineExpressionMacro, globalRegistry } = require("@typesugar/core"), { readWasm } = require("./wasm-types.cjs");
const sig = (e) => `(${e.params.join(", ")}) -> ${e.results.join(", ") || "nothing"}`;
globalRegistry.register(defineExpressionMacro({ name: "wasmModule", module: "typed-wasm-probe", cacheable: false,
  expand(ctx, call, args) {
    const f = ctx.factory, c = ctx.typeChecker, K = ts.SyntaxKind, arg = args[0]; if (!arg || !ts.isStringLiteralLike(arg)) return ctx.reportError(call, "wasmModule() needs a string literal path"), call;
    let mod; try { mod = readWasm(fs.readFileSync(path.resolve(path.dirname(ctx.sourceFile.fileName), arg.text))); } catch (e) { return ctx.reportError(arg, `can't read ${arg.text}: ${e.message}`), call; }
    const kw = (k) => f.createKeywordTypeNode(k), num = (t) => t === "i64" ? kw(K.BigIntKeyword) : t === "externref" || t === "funcref" ? kw(K.UnknownKeyword) : kw(K.NumberKeyword), ns = (n) => f.createTypeReferenceNode(f.createQualifiedName(f.createIdentifier("WebAssembly"), n));
    const type = (e) => e.kind === "func" ? f.createFunctionTypeNode(undefined, e.params.map((t, i) => f.createParameterDeclaration(undefined, undefined, `p${i}`, undefined, num(t))), e.results.length === 0 ? kw(K.VoidKeyword) : e.results.length === 1 ? num(e.results[0]) : f.createTupleTypeNode(e.results.map(num))) : ns({ memory: "Memory", table: "Table", global: "Global", tag: "Tag" }[e.kind]);
    const prop = (name, t) => f.createPropertySignature([f.createModifier(K.ReadonlyKeyword)], ts.isIdentifierText?.(name, ts.ScriptTarget.ESNext) ?? /^[A-Za-z_$][\w$]*$/.test(name) ? name : f.createStringLiteral(name), undefined, t);
    const byModule = Map.groupBy ? Map.groupBy(mod.imports, (i) => i.module) : mod.imports.reduce((m, i) => m.set(i.module, [...(m.get(i.module) ?? []), i]), new Map());
    const importsT = f.createTypeLiteralNode([...byModule].map(([m, is]) => prop(m, f.createTypeLiteralNode(is.map((i) => prop(i.name, type(i)))))));
    const declared = call.typeArguments?.[0]; let exportsT = declared;
    if (!declared) exportsT = f.createTypeLiteralNode(mod.exports.map((e) => prop(e.name, type(e))));
    else { // Compare the declared interface with the file, through the checker: value types by assignability (so a branded handle, number & {...}, is accepted), WebAssembly objects by the symbol of the global they are declared as.
      const T = ts.TypeFlags, type = c.getTypeFromTypeNode(declared), known = new Map(mod.exports.map((e) => [e.name, e])), wasmNs = c.resolveName("WebAssembly", undefined, ts.SymbolFlags.Namespace, false), object = (kind) => wasmNs?.exports?.get({ memory: "Memory", table: "Table", global: "Global", tag: "Tag" }[kind]);
      // An open type (any, a type parameter, a union, an index signature) would accept every call, so it isn't an interface to check.
      if (!(type.flags & T.Object) && !type.isIntersection() || c.getIndexInfosOfType(type).length > 0) ctx.reportError(declared, "wasmModule<…>() needs an interface with named members, so that it can be compared with the file.");
      const open = (t) => (t.flags & (T.Any | T.Never)) !== 0, fits = (t, v) => !open(t) && (v === "externref" || v === "funcref" || c.isTypeAssignableTo(t, v === "i64" ? c.getBigIntType() : c.getNumberType()));
      const result = (r, vs) => vs.length === 0 ? (r.flags & T.Void) !== 0 : vs.length === 1 ? fits(r, vs[0]) : c.isTupleType(r) && c.getTypeArguments(r).length === vs.length && c.getTypeArguments(r).every((t, i) => fits(t, vs[i]));
      const same = (g, e) => !g.typeParameters?.length && g.getParameters().length === e.params.length && g.getParameters().every((x, i) => fits(c.getTypeOfSymbolAtLocation(x, call), e.params[i])) && result(g.getReturnType(), e.results);
      for (const s of c.getPropertiesOfType(type)) { const d = s.valueDeclaration, at = d && d.getSourceFile() === ctx.sourceFile ? d : call, e = known.get(s.name);
        if (!e) { ctx.reportError(at, `${arg.text} has no export "${s.name}". It exports ${mod.exports.map((x) => x.name).join(", ")}.`); continue; }
        const t = c.getTypeOfSymbolAtLocation(s, call), gs = t.getCallSignatures();
        if (e.kind !== "func") { if (!object(e.kind) || t.symbol !== object(e.kind)) ctx.reportError(at, `"${s.name}" is a WebAssembly.${{ memory: "Memory", table: "Table", global: "Global", tag: "Tag" }[e.kind]} in ${arg.text}.`); }
        else if (!gs.length || !gs.every((g) => same(g, e))) ctx.reportError(at, `"${s.name}" doesn't match ${arg.text}, where it is ${sig(e)}.`); } }
    const url = f.createNewExpression(f.createIdentifier("URL"), undefined, [arg, f.createPropertyAccessExpression(f.createMetaProperty(K.ImportKeyword, f.createIdentifier("meta")), "url")]);
    return f.createCallExpression(f.createPropertyAccessExpression(call.expression, "load"), [importsT, exportsT], [url]); } }));
