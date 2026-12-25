// Lists the comparisons that D4 and D2 change: `===`, `!==`, `==`, `!=` (and `<` and the like, for Ord) whose operands are
// arrays, tuples, sets, maps, records, dates or byte arrays, which std has instances for. By type, through the checker.
//   node affected.mjs [--all] <tsconfig.json or .ts file>...
// Only files that activate `eq/ops` or `ord/ops` count. `--all` pretends every file does: what if they were switched on?
import ts from "typescript";
import path from "node:path";
const all = process.argv.includes("--all"), args = process.argv.slice(2).filter((a) => a !== "--all");
const K = ts.SyntaxKind;
const EQ = new Set([K.EqualsEqualsEqualsToken, K.ExclamationEqualsEqualsToken, K.EqualsEqualsToken, K.ExclamationEqualsToken]);
const ORD = new Set([K.LessThanToken, K.LessThanEqualsToken, K.GreaterThanToken, K.GreaterThanEqualsToken]);
const LIB = { Set: "set", ReadonlySet: "set", Map: "map", ReadonlyMap: "map", Date: "date", Uint8Array: "bytes" };
const seen = new Set(), counts = { files: 0, active: 0, comparisons: 0, unknown: 0, other: 0, affected: 0 };
for (const arg of args) {
  let files = [arg], options = { strict: true, target: 9, module: 199, moduleResolution: 99, skipLibCheck: true, allowJs: false };
  if (arg.endsWith(".json")) {
    const parsed = ts.getParsedCommandLineOfConfigFile(arg, { noEmit: true, skipLibCheck: true }, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: (d) => console.error(ts.flattenDiagnosticMessageText(d.messageText, " ")) });
    files = parsed.fileNames; options = { ...parsed.options, noEmit: true };
  }
  const program = ts.createProgram(files, options), checker = program.getTypeChecker();
  const kind = (t) => {
    t = checker.getNonNullableType(t);
    if (t.isUnion()) { const kinds = new Set(t.types.map(kind)); return kinds.size === 1 ? [...kinds][0] : "union"; }
    if (t.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return "any";
    if (!(t.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection | ts.TypeFlags.TypeParameter))) return "primitive";
    if (checker.isTupleType(t)) return "tuple";
    if (checker.isArrayType(t)) return "array";
    const lib = t.symbol && LIB[t.symbol.name];
    if (lib && t.symbol.declarations.some((d) => program.isSourceFileDefaultLibrary(d.getSourceFile()))) return lib;
    if (checker.getIndexInfosOfType(t).length === 1 && t.getProperties().length === 0) return "record";
    return "object";
  };
  for (const sf of program.getSourceFiles()) {
    if (sf.isDeclarationFile || /\/node_modules\//.test(sf.fileName) || seen.has(sf.fileName)) continue;
    seen.add(sf.fileName); counts.files++;
    const has = (name) => sf.statements.some((s) => ts.isImportDeclaration(s) && s.moduleSpecifier.text.endsWith(name));
    const eq = has("syntax/eq/ops"), ord = has("syntax/ord/ops");
    if (eq || ord) counts.active++;
    const visit = (n) => {
      ts.forEachChild(n, visit);
      if (!ts.isBinaryExpression(n)) return;
      const op = n.operatorToken.kind;
      if (!((EQ.has(op) && (eq || all)) || (ORD.has(op) && (ord || all)))) return;
      const isNullish = (e) => e.kind === K.NullKeyword || (ts.isIdentifier(e) && e.text === "undefined") || ts.isVoidExpression(e);
      if (isNullish(n.left) || isNullish(n.right)) return;
      counts.comparisons++;
      const [l, r] = [kind(checker.getTypeAtLocation(n.left)), kind(checker.getTypeAtLocation(n.right))];
      if (l === "primitive" || r === "primitive") return;
      if (l === "any" || r === "any") {
        counts.unknown++;
        if (process.env.UNKNOWN) console.log(`${path.relative(process.cwd(), sf.fileName)}:${sf.getLineAndCharacterOfPosition(n.getStart()).line + 1}  unknown  ${n.getText().replace(/\s+/g, " ").slice(0, 110)}`);
        return;
      }
      if (l === "object" || l === "union") { counts.other++; if (!process.env.OTHERS) return; }
      else counts.affected++;
      const { line } = sf.getLineAndCharacterOfPosition(n.getStart());
      console.log(`${path.relative(process.cwd(), sf.fileName)}:${line + 1}  ${l}  ${n.getText().replace(/\s+/g, " ").slice(0, 110)}`);
    };
    visit(sf);
  }
}
console.log(`${counts.files} files, ${counts.active} activate eq/ops or ord/ops; ${counts.comparisons} comparisons looked at, ${counts.affected} on a container or a date, ${counts.other} on other objects, ${counts.unknown} on a type the checker doesn't know`);
