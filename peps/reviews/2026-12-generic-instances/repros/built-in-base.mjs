// The test for a derive on a type that is a built-in underneath: one of its bases, or a member of its intersection, is
// declared in TypeScript's lib and has a method. A Set's contents are only in its methods; an Error's are its fields.
//   node built-in-base.mjs built-in-base.ts      `// => refused` or `// => derived` is the answer it must give.
import ts from "typescript";
import path from "node:path";
const program = ts.createProgram([path.resolve(process.argv[2])], { target: ts.ScriptTarget.ES2022, strict: true, noEmit: true, types: [] });
const checker = program.getTypeChecker(), sf = program.getSourceFile(path.resolve(process.argv[2]));
const isLib = (d) => program.isSourceFileDefaultLibrary(d.getSourceFile());
const holdsInMethods = (t) =>
  !!t.symbol?.declarations?.some((d) => ts.isInterfaceDeclaration(d) && isLib(d)) &&
  t.getProperties().some((p) => p.flags & ts.SymbolFlags.Method);
function builtInUnder(t) {
  if (holdsInMethods(t)) return t;
  if (t.isIntersection()) return t.types.map(builtInUnder).find(Boolean);
  return t.isClassOrInterface() || t.objectFlags & ts.ObjectFlags.Reference
    ? checker.getBaseTypes(t.target ?? t).map(builtInUnder).find(Boolean) : undefined;
}
for (const st of sf.statements) if (st.name) {
  const found = builtInUnder(checker.getDeclaredTypeOfSymbol(checker.getSymbolAtLocation(st.name)));
  const answer = found ? "refused" : "derived";
  const want = sf.text.slice(st.end, (sf.text.indexOf("\n", st.end) + 1 || Infinity) - 1).split("// => ")[1]?.trim();
  if (want !== answer) process.exitCode = 1;
  console.log(want === answer ? "ok   " : "WRONG", st.name.text.padEnd(10), answer, found ? checker.typeToString(found) : "");
}
