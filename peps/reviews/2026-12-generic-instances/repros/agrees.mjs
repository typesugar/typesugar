// Whether a long `@impl` tag names the type of the value it is on: the checker's type of the annotation, or of the value if
// there is none. The tag is comment text, so the checker has no type for it: it is walked beside the value's type, and each
// name in it is resolved where the instance is declared and compared as a symbol. An alias is followed into its declaration.
// A type constructor has two names, `Option` and the type function `OptionF`, because TypeScript can't write
// `Functor<Option>`: they agree if `OptionF` declares its `_` as an `Option<…>`.
// The answer is "agrees", "differs", or "nothing" if the value's type isn't a typeclass applied to something, as fp's
// `OptionMonad`: there is nothing to compare, and the tag decides.
import ts from "typescript";
const { TypeFlags: T, SymbolFlags: S, SyntaxKind: K } = ts;
const KEYWORDS = new Map([[K.StringKeyword, T.String], [K.NumberKeyword, T.Number], [K.BooleanKeyword, T.Boolean], [K.BigIntKeyword, T.BigInt], [K.SymbolKeyword, T.ESSymbol], [K.UnknownKeyword, T.Unknown], [K.AnyKeyword, T.Any], [K.UndefinedKeyword, T.Undefined], [K.NeverKeyword, T.Never], [K.VoidKeyword, T.Void], [K.ObjectKeyword, T.NonPrimitive]]);
export function agreement(program, checker, isTypeclass) {
  const unalias = (s) => (s && s.flags & S.Alias ? checker.getAliasedSymbol(s) : s);
  const exported = (module, name) => module && unalias(checker.getExportsOfModule(module).find((e) => e.name === name));
  /** What a type name means: one of the tag from the declaration it is on, one of the program's from where it is. */
  const symbolOf = (n, at) => {
    if (n.getSourceFile() !== at.tag) return unalias(checker.getSymbolAtLocation(ts.isImportTypeNode(n) ? n.qualifier : n.typeName));
    if (ts.isImportTypeNode(n)) {
      const { resolvedModule } = ts.resolveModuleName(n.argument.literal.text, at.node.getSourceFile().fileName, program.getCompilerOptions(), ts.sys);
      const file = resolvedModule && program.getSourceFile(resolvedModule.resolvedFileName);
      return exported(file && checker.getSymbolAtLocation(file), n.qualifier.getText());
    }
    const [first, ...rest] = n.typeName.getText().split(".");
    return rest.reduce(exported, unalias(checker.resolveName(first, at.node, (rest.length ? 0 : S.Type) | S.Namespace | S.Alias, false)));
  };
  const argumentsOf = (t) => (t.objectFlags & ts.ObjectFlags.Reference ? checker.getTypeArguments(t) : []);
  /** The type that a type function makes: `Option`, for `OptionF { _: Option<this["__kind__"]> }`. */
  const makes = (s) => {
    const type = s?.members?.get("_")?.declarations?.[0]?.type;
    return type && (ts.isTypeReferenceNode(type) ? unalias(checker.getSymbolAtLocation(type.typeName)) : checker.getTypeFromTypeNode(type).symbol);
  };
  function names(node, type, at) {
    while (ts.isParenthesizedTypeNode(node)) node = node.type;
    if (KEYWORDS.has(node.kind)) return !!(type.flags & KEYWORDS.get(node.kind));
    if (ts.isLiteralTypeNode(node)) return node.literal.kind === K.NullKeyword ? !!(type.flags & T.Null) : type.isLiteral() ? type.value === (ts.isStringLiteral(node.literal) ? node.literal.text : Number(node.literal.getText())) : checker.typeToString(type) === node.getText();
    if (ts.isArrayTypeNode(node)) return checker.isArrayType(type) && names(node.elementType, argumentsOf(type)[0], at);
    if (ts.isTypeOperatorNode(node) && ts.isArrayTypeNode(node.type)) return type.symbol?.name === "ReadonlyArray" && names(node.type.elementType, argumentsOf(type)[0], at);
    if (ts.isTupleTypeNode(node)) return checker.isTupleType(type) && node.elements.length === argumentsOf(type).length && node.elements.every((e, i) => names(ts.isNamedTupleMember(e) ? e.type : e, argumentsOf(type)[i], at));
    if (ts.isUnionTypeNode(node)) return type.isUnion() && node.types.every((n) => names(n, type, at) || type.types.some((t) => names(n, t, at))) && type.types.every((t) => node.types.some((n) => names(n, t, at) || (n.kind === K.BooleanKeyword && t.flags & T.BooleanLiteral)));
    if (ts.isTypeQueryNode(node)) return checker.getTypeOfSymbol(unalias(checker.resolveName(node.exprName.getText(), at.node, S.Value | S.Alias, false))) === type;
    if (ts.isTypeLiteralNode(node) && node.members.every((m) => ts.isPropertySignature(m) && m.type)) return node.members.length === checker.getPropertiesOfType(type).length && node.members.every((m) => { const p = checker.getPropertyOfType(type, m.name.getText()); return !!p && names(m.type, checker.getTypeOfSymbol(p), at); });
    if (!ts.isTypeReferenceNode(node) && !ts.isImportTypeNode(node)) return true; // other syntax, such as a function type, isn't compared here
    const symbol = symbolOf(node, at), given = node.typeArguments ?? [];
    if (at.bound?.has(symbol)) return names(at.bound.get(symbol).node, type, at.bound.get(symbol).at);
    if (!symbol?.declarations) return !!(type.flags & T.Any); // in a guide's code block, which doesn't declare everything
    const fit = (args) => given.every((n, i) => args[i] && names(n, args[i], at));
    if (type.aliasSymbol === symbol && given.length === (type.aliasTypeArguments?.length ?? 0) && fit(type.aliasTypeArguments ?? [])) return true;
    if (type.symbol === symbol || (type.symbol && makes(type.symbol) === symbol)) {
      const own = (type.target?.typeParameters ?? []).filter((p) => !p.isThisType);
      return fit(argumentsOf(type)) && own.slice(given.length).every((p, i) => p.symbol.declarations[0].default && checker.getTypeFromTypeNode(p.symbol.declarations[0].default) === argumentsOf(type)[given.length + i]);
    }
    if (!given.length && !(symbol.flags & S.Namespace) && checker.getDeclaredTypeOfSymbol(symbol) === type) return true;
    const alias = symbol.declarations.find(ts.isTypeAliasDeclaration);
    if (!alias) return false;
    const bound = new Map((alias.typeParameters ?? []).map((p, i) => [checker.getSymbolAtLocation(p.name), given[i] ? { node: given[i], at } : { node: p.default, at: { node: alias } }]));
    return names(alias.type, type, { node: alias, bound });
  }
  const typeclassNamed = (node, at) => { const s = symbolOf(node, at); return s && s.flags & S.TypeAlias ? checker.getDeclaredTypeOfSymbol(s).symbol : s; };
  return (long, type, node) => {
    const tag = ts.createSourceFile("tag.ts", `type X = ${long}`, 9, true), said = tag.statements[0].type, at = { tag, node };
    if (!type.symbol || !argumentsOf(type).length || !(isTypeclass(type.symbol) || ((ts.isTypeReferenceNode(said) || ts.isImportTypeNode(said)) && typeclassNamed(said, at) === type.symbol))) return "nothing";
    return names(said, type, at) ? "agrees" : "differs";
  };
}
