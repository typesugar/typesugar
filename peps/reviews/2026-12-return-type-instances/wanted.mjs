// node wanted.mjs: compares what TypeScript infers for `F` in each call of wanted/calls.ts with the comment on the call's line,
// and counts the calls whose contextual type has lost a part of it. TypeScript 7.1 has another API, so this is for 5.9 and 6.0.
import { createRequire } from "node:module";
import { join } from "node:path";

const here = import.meta.dirname;
const store = join(process.env.REPO ?? join(here, "../../.."), "node_modules/.pnpm");
const file = join(here, "wanted/calls.ts");
const functions = new Set(["one", "half", "lift", "none", "twice"]);

for (const version of ["5.9.3", "6.0.3"]) {
  const ts = createRequire(import.meta.url)(
    join(store, `typescript@${version}/node_modules/typescript`)
  );
  const program = ts.createProgram([file], {
    strict: true,
    noEmit: true,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    types: [],
    paths: { kind: [join(here, "kind-new.ts")] },
  });
  const checker = program.getTypeChecker();
  const source = program.getSourceFile(file);
  const print = (t) => checker.typeToString(t, undefined, ts.TypeFormatFlags.NoTruncation);
  let calls = 0,
    lost = 0;
  (function visit(node) {
    if (ts.isCallExpression(node) && functions.has(node.expression.getText())) {
      calls++;
      // The instance's parameter is a typeclass of `F`, so its type argument is the `F` of this call.
      const parameter = checker.getResolvedSignature(node).parameters.at(-1);
      const typeclass = checker.getNonNullableType(
        checker.getTypeOfSymbolAtLocation(parameter, node)
      );
      const F = checker.getTypeArguments(typeclass)[0];
      const line = source.text.slice(node.end, source.text.indexOf("\n", node.end));
      const want = line.slice(line.lastIndexOf("// ") + 3);
      if (print(F) !== want) {
        process.exitCode = 1;
        console.log(version, node.getText(), "gives", print(F), "and not", want);
      }
      const context = checker.getContextualType(node);
      if (context && F.isUnion() && !checker.isTypeAssignableTo(F, context)) lost++;
    }
    ts.forEachChild(node, visit);
  })(source);
  console.log(version, `${calls} calls, ${lost} whose contextual type has lost a part of it`);
}
