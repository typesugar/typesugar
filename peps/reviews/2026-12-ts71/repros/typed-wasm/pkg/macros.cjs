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
    else { // Compare the declared interface with the file. Value types by assignability through the checker, so a branded handle (number & {...}) is accepted.
      const js = (t) => t === "i64" ? c.getBigIntType() : c.getNumberType(), known = new Map(mod.exports.map((e) => [e.name, e]));
      for (const s of c.getPropertiesOfType(c.getTypeFromTypeNode(declared))) { const d = s.valueDeclaration, at = d && d.getSourceFile() === ctx.sourceFile ? d : call, e = known.get(s.name);
        if (!e) { ctx.reportError(at, `${arg.text} has no export "${s.name}". It exports ${mod.exports.map((x) => x.name).join(", ")}.`); continue; }
        const g = c.getTypeOfSymbolAtLocation(s, call).getCallSignatures()[0]; if (e.kind !== "func") { if (g) ctx.reportError(at, `"${s.name}" is a ${e.kind} in ${arg.text}, not a function.`); continue; }
        if (!g) { ctx.reportError(at, `"${s.name}" is a function in ${arg.text}: ${sig(e)}.`); continue; }
        const ps = g.getParameters().map((x) => c.getTypeOfSymbolAtLocation(x, call)), r = g.getReturnType();
        const ok = ps.length === e.params.length && ps.every((t, i) => c.isTypeAssignableTo(t, js(e.params[i]))) && (e.results.length === 0 ? (r.flags & ts.TypeFlags.Void) !== 0 : e.results.length === 1 && c.isTypeAssignableTo(r, js(e.results[0])));
        if (!ok) ctx.reportError(at, `"${s.name}" doesn't match ${arg.text}, where it is ${sig(e)}.`); } }
    const url = f.createNewExpression(f.createIdentifier("URL"), undefined, [arg, f.createPropertyAccessExpression(f.createMetaProperty(K.ImportKeyword, f.createIdentifier("meta")), "url")]);
    return f.createCallExpression(f.createPropertyAccessExpression(call.expression, "load"), [importsT, exportsT], [url]); } }));
