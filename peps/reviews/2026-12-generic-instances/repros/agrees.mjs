// Whether a long `@impl` tag names the type that is written beside it: name by name, each resolved by the checker where
// the instance is declared, and compared as a symbol. A type constructor has two names, `Option` and the type function
// `OptionF`, because TypeScript can't write `Functor<Option>`: they agree if `OptionF` declares its `_` as an `Option<…>`.
// A written type that isn't a typeclass applied to something, such as fp's `OptionFunctor`, has nothing to compare: the tag
// decides.
import ts from "typescript";
const inner = (n) => { while (ts.isParenthesizedTypeNode(n)) n = n.type; return n; };
export function agreement(program, checker, isTypeclass) {
  const unalias = (s) => (s && s.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(s) : s);
  /** What a name in the tag means. The tag is comment text, so its names are looked up from the declaration. */
  const inTag = (n, at) => {
    if (!ts.isImportTypeNode(n)) {
      const [first, ...rest] = (n.typeName ?? n).getText().split(".");
      let s = unalias(checker.resolveName(first, at, (rest.length ? 0 : ts.SymbolFlags.Type) | ts.SymbolFlags.Namespace | ts.SymbolFlags.Alias, false));
      for (const name of rest) s = s && unalias(checker.getExportsOfModule(s).find((e) => e.name === name));
      return s;
    }
    const { resolvedModule } = ts.resolveModuleName(n.argument.literal.text, at.getSourceFile().fileName, program.getCompilerOptions(), ts.sys);
    const file = resolvedModule && program.getSourceFile(resolvedModule.resolvedFileName), module = file && checker.getSymbolAtLocation(file);
    return module && unalias(checker.getExportsOfModule(module).find((e) => e.name === n.qualifier.getText()));
  };
  const makes = (s) => {
    const type = s?.members?.get("_")?.declarations?.[0]?.type;
    return type && (ts.isTypeReferenceNode(type) ? unalias(checker.getSymbolAtLocation(type.typeName)) : checker.getTypeFromTypeNode(type).symbol);
  };
  const isLost = (s) => !s?.declarations; // in a guide's code block, which doesn't declare everything
  const agrees = (a, b, at) => {
    [a, b] = [inner(a), inner(b)];
    if ((ts.isTypeReferenceNode(a) || ts.isImportTypeNode(a)) && ts.isTypeReferenceNode(b)) {
      const [x, y] = [a.typeArguments ?? [], b.typeArguments ?? []], said = inTag(a, at), written = unalias(checker.getSymbolAtLocation(b.typeName));
      return (isLost(said) ? isLost(written) && a.typeName?.getText() === b.typeName.getText() : said === written || said === makes(written)) && x.length === y.length && x.every((n, i) => agrees(n, y[i], at));
    }
    const [x, y] = [a, b].map((n) => { const all = []; ts.forEachChild(n, (c) => void all.push(c)); return all; });
    return a.kind === b.kind && x.length === y.length && (x.length ? x.every((n, i) => agrees(n, y[i], at)) : a.getText() === b.getText());
  };
  const parse = (tag) => ts.createSourceFile("tag.ts", `type X = ${tag}`, 9, true).statements[0].type;
  return (tag, written, at) => {
    const said = parse(tag), name = ts.isTypeReferenceNode(written) ? unalias(checker.getSymbolAtLocation(written.typeName)) : undefined;
    return !ts.isTypeReferenceNode(written) || !(isLost(name) || isTypeclass(name) || name === inTag(said, at)) || agrees(said, written, at);
  };
}
