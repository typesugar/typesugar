// Adds the `@impl` tag to a copy of @typesugar/std 0.5.0's type files: what the PEP's first pull request does to the constants,
// and Wave 1 to the functions.   node tag-std.mjs <node_modules with the copy>
import ts from "typescript";
import fs from "node:fs";
import path from "node:path";
const dist = path.resolve(process.argv[2], "@typesugar/std/dist");
const files = fs.readdirSync(dist, { recursive: true }).filter((f) => f.endsWith(".d.ts")).map((f) => path.join(dist, f));
const program = ts.createProgram(files, { module: 99, moduleResolution: 100, skipLibCheck: true, types: [] }), checker = program.getTypeChecker();
// Second names for the do-notation instances, which are only passed.
const PASSED = new Set(["stdFlatMapArray", "stdFlatMapPromise", "stdFlatMapIterable", "stdFlatMapAsyncIterable"]);
// std's typeclasses: an interface with `@typeclass`, or one of the five without it.
const isTypeclass = (s) => s?.declarations?.some((d) => ts.isInterfaceDeclaration(d) && (ts.getJSDocTags(d).some((t) => t.tagName.text === "typeclass") || ["Bounded", "Enum", "Floating", "FlatMap", "ParCombine"].includes(d.name.text)));
const isInstance = (node) => !!node && ts.isTypeReferenceNode(node) && node.typeArguments?.length === 1 && isTypeclass(checker.getTypeFromTypeNode(node).symbol);
let constants = 0, functions = 0;
for (const file of files) {
  const sf = program.getSourceFile(file), at = [];
  for (const s of sf.statements) {
    const d = ts.isVariableStatement(s) ? s.declarationList.declarations[0] : undefined;
    if (d && isInstance(d.type) && !PASSED.has(d.name.text)) { constants++; at.push(s.getStart()); }
    else if (ts.isFunctionDeclaration(s) && isInstance(s.type) && s.typeParameters && !(checker.getTypeFromTypeNode(s.type.typeArguments[0]).flags & ts.TypeFlags.TypeParameter) && s.parameters.every((p) => isInstance(p.type))) { functions++; at.push(s.getStart()); }
  }
  let text = sf.text;
  for (const pos of at.reverse()) text = `${text.slice(0, pos)}/** @impl */ ${text.slice(pos)}`;
  if (at.length) fs.writeFileSync(file, text);
}
console.log(`tagged in a copy of std: ${constants} constants, ${functions} functions`);
