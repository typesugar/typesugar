// node wanted.mjs: reads the wanted type of each call of wanted/calls.ts as step 1 of the design does, and compares it with the
// comment on the call's line; the innermost call comes first.
// TypeScript 7.1 has another API, so this is for 5.9 and 6.0.
import { createRequire } from "node:module";
import { join } from "node:path";

const here = import.meta.dirname;
const store = join(process.env.REPO ?? join(here, "../../.."), "node_modules/.pnpm");
const file = join(here, "wanted/calls.ts");
const functions = new Set(["one", "half", "lift", "none", "twice", "both", "trav", "flat"]);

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
  // Is it the operand of `await`, or what an `async` function returns?
  const isAwaited = ({ parent }) => {
    if (ts.isAwaitExpression(parent)) return true;
    const f = ts.isArrowFunction(parent)
      ? parent
      : ts.isReturnStatement(parent) && ts.getContainingFunction(parent);
    return !!f && !!(ts.getCombinedModifierFlags(f) & ts.ModifierFlags.Async);
  };
  const print = (t) => checker.typeToString(t, undefined, ts.TypeFormatFlags.NoTruncation);
  /** The wanted type of a call, printed. "later" if a call around it has to get its instance first. */
  const wantedOf = (call) => {
    if (waits(call)) return "later";
    // The instance's parameter is a typeclass of `F`, so its type argument is the `F` of this call.
    const parameter = checker.getResolvedSignature(call).parameters.at(-1);
    const typeclass = checker.getNonNullableType(
      checker.getTypeOfSymbolAtLocation(parameter, call)
    );
    const [inferred] = checker.getTypeArguments(typeclass);
    const F = isAwaited(call) ? checker.getAwaitedType(inferred) : inferred;
    const { Any, Unknown, Null, Undefined } = ts.TypeFlags;
    if (!(F.flags & (Any | Unknown | Null | Undefined)) && !print(F).includes("__kind__"))
      return print(F);
    const place = checker.getContextualType(call);
    if (!place || place.flags & (Any | Unknown)) return "nothing";
    // The markers of the open `Kind`s, here and of calls in this one, are left out.
    const marker = /( & )?\{ readonly __kind__: [^{}]*\}/g;
    return print(place).replace(marker, "").replace(" | PromiseLike<>", "") || "nothing";
  };
  /** Is it in another call that lacks its instance, and what that one is given? */
  const waits = (node) => {
    for (let at = node.parent; at; at = at.parent)
      if (ts.isCallExpression(at) && functions.has(at.expression.getText())) return true;
    return false;
  };
  let calls = 0;
  const lines = new Map();
  (function visit(node) {
    ts.forEachChild(node, visit);
    if (!ts.isCallExpression(node) || !functions.has(node.expression.getText())) return;
    calls++;
    const { line } = source.getLineAndCharacterOfPosition(node.end);
    lines.set(line, [...(lines.get(line) ?? []), wantedOf(node)]);
  })(source);
  for (const [line, got] of lines) {
    const want = source.text.split("\n")[line].split("// ").at(-1);
    if (got.join(", ") === want) continue;
    process.exitCode = 1;
    console.log(`${version} calls.ts:${line + 1} gives ${got.join(", ")} and not ${want}`);
  }
  console.log(version, `${calls} calls`);
}
