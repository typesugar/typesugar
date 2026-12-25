// Whether a long `@impl` tag names the type of the value it is on: the checker's type of the annotation, or of the value if
// there is none. The tag is comment text, so the checker has no type for it: it is walked beside the value's type, and each
// name in it is resolved where the instance is declared and compared as a symbol. An alias is followed into its declaration.
// A type constructor has two names, `Option` and the type function `OptionF`, because TypeScript can't write
// `Functor<Option>`: they agree if `OptionF` declares its `_` as an `Option<…>`.
// The answer is "agrees", "differs", "unknown" if the tag has syntax that isn't followed here (a conditional type, say), or
// "nothing" if the value's type isn't a typeclass applied to something, as fp's `OptionMonad`: there is nothing to compare,
// and the tag decides. Only "differs" is an error, so a tag that can't be followed is never refused.
import ts from "typescript";
const { TypeFlags: T, SymbolFlags: S, SyntaxKind: K } = ts;
const KEYWORDS = new Map([[K.StringKeyword, T.String], [K.NumberKeyword, T.Number], [K.BooleanKeyword, T.Boolean], [K.BigIntKeyword, T.BigInt], [K.SymbolKeyword, T.ESSymbol], [K.UnknownKeyword, T.Unknown], [K.AnyKeyword, T.Any], [K.UndefinedKeyword, T.Undefined], [K.NeverKeyword, T.Never], [K.VoidKeyword, T.Void], [K.ObjectKeyword, T.NonPrimitive]]);
// Answers are true, false, or undefined for "can't tell".
const all = (answers) => (answers.includes(false) ? false : answers.includes(undefined) ? undefined : true);
const any = (answers) => (answers.includes(true) ? true : answers.includes(undefined) ? undefined : false);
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
  const bare = (node) => { while (ts.isParenthesizedTypeNode(node)) node = node.type; return node; };
  const isTuple = (n) => ts.isTupleTypeNode(n), isMissing = (t) => !!(t.flags & T.Undefined);
  /** The members of a union, with the unions among them opened as the checker does: in the tag, by the declarations. */
  const membersOf = (type) => (type.isUnion() ? type.types : [type]);
  function written(node, at) {
    node = bare(node);
    if (ts.isUnionTypeNode(node)) return node.types.flatMap((n) => written(n, at));
    if (node.kind === K.BooleanKeyword) return [{ value: "true" }, { value: "false" }];
    if (!ts.isTypeReferenceNode(node)) return [{ node, at }];
    const symbol = symbolOf(node, at), bound = at.bound?.get(symbol), alias = symbol?.declarations?.find(ts.isTypeAliasDeclaration);
    if (bound) return written(bound.node, bound.at);
    if (symbol && symbol.flags & S.Enum) return membersOf(checker.getDeclaredTypeOfSymbol(symbol)).map((type) => ({ type }));
    const inside = alias ? written(alias.type, inAlias(alias, node, at)) : [];
    return inside.length > 1 ? inside : [{ node, at }];
  }
  const inAlias = (alias, node, at) => ({ node: alias, bound: new Map((alias.typeParameters ?? []).map((p, i) => [checker.getSymbolAtLocation(p.name), node.typeArguments?.[i] ? { node: node.typeArguments[i], at } : { node: p.default, at: { node: alias } }])) });
  const isMember = (m, t) => (m.value ? checker.typeToString(t) === m.value : m.type ? m.type === t : names(m.node, t, m.at));
  /** Both have the same members, in any order. `string | "a"` is `string` to the checker, so a literal may be missing there. */
  function sameMembers(parts, types) {
    const isTaken = (m) => m.node && ((ts.isLiteralTypeNode(m.node) && types.some((t) => t.flags & (T.String | T.Number | T.BigInt | T.Any | T.Unknown))) || m.node.kind === K.NeverKeyword);
    return all([...parts.map((m) => isTaken(m) || any(types.map((t) => isMember(m, t)))), ...types.map((t) => any(parts.map((m) => isMember(m, t))))]);
  }
  /** The type of an optional element or property, which has an `undefined` that the tag doesn't write. */
  function optional(node, type, at) {
    const parts = written(node, at), rest = membersOf(type).filter((t) => !isMissing(t));
    return any([names(node, type, at), sameMembers(parts.filter((m) => m.node?.kind !== K.UndefinedKeyword), rest)]);
  }
  function tuple(node, type, at, isReadonly) {
    if (!checker.isTupleType(type)) return false;
    const types = argumentsOf(type), { elementFlags } = type.target;
    if (node.elements.length !== types.length || type.target.readonly !== isReadonly) return node.elements.some((e) => ts.isRestTypeNode(e) || e.dotDotDotToken) ? undefined : false;
    return all(node.elements.map((e, i) => {
      const n = ts.isNamedTupleMember(e) || ts.isOptionalTypeNode(e) || ts.isRestTypeNode(e) ? e.type : e;
      const kind = ts.isRestTypeNode(e) || e.dotDotDotToken ? "rest" : ts.isOptionalTypeNode(e) || (ts.isNamedTupleMember(e) && e.questionToken) ? "optional" : "required";
      if (kind === "rest") return elementFlags[i] & ts.ElementFlags.Rest && ts.isArrayTypeNode(bare(n)) ? names(bare(n).elementType, types[i], at) : undefined;
      if (kind === "optional") return !!(elementFlags[i] & ts.ElementFlags.Optional) && optional(n, types[i], at);
      return !!(elementFlags[i] & ts.ElementFlags.Required) && names(n, types[i], at);
    }));
  }
  function names(node, type, at) {
    node = bare(node);
    if (KEYWORDS.has(node.kind)) return !!(type.flags & KEYWORDS.get(node.kind));
    if (ts.isLiteralTypeNode(node)) return node.literal.kind === K.NullKeyword ? !!(type.flags & T.Null) : type.isLiteral() && !type.value?.base10Value ? type.value === (ts.isStringLiteral(node.literal) ? node.literal.text : Number(node.literal.getText())) : checker.typeToString(type) === node.getText();
    if (ts.isArrayTypeNode(node)) return checker.isArrayType(type) && type.symbol.name === "Array" && names(node.elementType, argumentsOf(type)[0], at);
    if (ts.isTypeOperatorNode(node) && node.operator === K.ReadonlyKeyword) {
      const of = bare(node.type);
      if (isTuple(of)) return tuple(of, type, at, true);
      return ts.isArrayTypeNode(of) ? checker.isArrayType(type) && type.symbol.name === "ReadonlyArray" && names(of.elementType, argumentsOf(type)[0], at) : undefined;
    }
    if (isTuple(node)) return tuple(node, type, at, false);
    if (ts.isUnionTypeNode(node)) return sameMembers(written(node, at), membersOf(type));
    if (ts.isTypeQueryNode(node)) return checker.getTypeOfSymbol(unalias(checker.resolveName(node.exprName.getText(), at.node, S.Value | S.Alias, false))) === type;
    if (ts.isTypeLiteralNode(node) && node.members.every((m) => ts.isPropertySignature(m) && m.type)) return node.members.length === checker.getPropertiesOfType(type).length && all(node.members.map((m) => { const p = checker.getPropertyOfType(type, m.name.getText()); return !!p && !!m.questionToken === !!(p.flags & S.Optional) && (m.questionToken ? optional : names)(m.type, checker.getTypeOfSymbol(p), at); }));
    // A function type or a mapped type makes a type without a name, so it isn't an interface, a class or a primitive. A mapped
    // type over an array or a primitive is one again.
    const isNamed = !!(type.symbol?.flags & (S.Interface | S.Class));
    if (ts.isFunctionTypeNode(node) || ts.isConstructorTypeNode(node)) return isNamed || type.flags & T.Primitive ? false : undefined;
    if (ts.isMappedTypeNode(node)) return isNamed && !checker.isArrayType(type) && !checker.isTupleType(type) ? false : undefined;
    if (!ts.isTypeReferenceNode(node) && !ts.isImportTypeNode(node)) return undefined;
    const symbol = symbolOf(node, at), given = node.typeArguments ?? [];
    if (at.bound?.has(symbol)) return names(at.bound.get(symbol).node, type, at.bound.get(symbol).at);
    if (!symbol?.declarations) return !!(type.flags & T.Any); // in a guide's code block, which doesn't declare everything
    const fit = (args) => all(given.map((n, i) => !!args[i] && names(n, args[i], at)));
    if (type.aliasSymbol === symbol && given.length === (type.aliasTypeArguments?.length ?? 0) && fit(type.aliasTypeArguments ?? [])) return true;
    if (type.symbol === symbol || (type.symbol && makes(type.symbol) === symbol)) {
      const own = (type.target?.typeParameters ?? []).filter((p) => !p.isThisType);
      return all([fit(argumentsOf(type)), ...own.slice(given.length).map((p, i) => !!p.symbol.declarations[0].default && checker.getTypeFromTypeNode(p.symbol.declarations[0].default) === argumentsOf(type)[given.length + i])]);
    }
    if (!given.length && !(symbol.flags & S.Namespace) && checker.getDeclaredTypeOfSymbol(symbol) === type) return true;
    const alias = symbol.declarations.find(ts.isTypeAliasDeclaration);
    return alias ? names(alias.type, type, inAlias(alias, node, at)) : false;
  }
  const typeclassNamed = (node, at) => { const s = symbolOf(node, at); return s && s.flags & S.TypeAlias ? checker.getDeclaredTypeOfSymbol(s).symbol : s; };
  return (long, type, node) => {
    const tag = ts.createSourceFile("tag.ts", `type X = ${long}`, 9, true), said = tag.statements[0].type, at = { tag, node };
    if (!type.symbol || !argumentsOf(type).length || !(isTypeclass(type.symbol) || ((ts.isTypeReferenceNode(said) || ts.isImportTypeNode(said)) && typeclassNamed(said, at) === type.symbol))) return "nothing";
    return { true: "agrees", false: "differs" }[names(said, type, at)] ?? "unknown";
  };
}
