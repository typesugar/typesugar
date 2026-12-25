// Prototype of the matching step: finds tagged generic instance functions among the exports of the modules a file
// imports, matches their heads to a goal through the checker, and builds the dictionary expression.
import ts from "typescript";
import path from "node:path";
const [file, ...heads] = process.argv.slice(2);
const TAGGED = new Set(heads); // stands in for the @impl tag, which std's functions don't have yet
const cfg = { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext, strict: true, skipLibCheck: true, noEmit: true, types: [] };
const program = ts.createProgram([path.resolve(file)], cfg);
let calls = 0;
const checker = new Proxy(program.getTypeChecker(), { get: (c, k) => (...a) => (calls++, c[k](...a)) });
const sf = program.getSourceFile(path.resolve(file));
const unalias = (s) => (s && s.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(s) : s);
const isRef = (t) => !!(t.flags & ts.TypeFlags.Object) && !!(t.objectFlags & ts.ObjectFlags.Reference);
const text = (t) => checker.typeToString(t);
// ---- candidates
const instances = [], generics = [];
const typeclassApplied = (t) => (isRef(t) && t.symbol && ts.getJSDocTags(t.symbol.declarations[0]).some((x) => x.tagName.text === "typeclass") ? { tc: t.symbol, arg: checker.getTypeArguments(t)[0] } : undefined);
const mentions = (t, p) => t === p || (t.aliasTypeArguments ?? []).some((a) => mentions(a, p)) || (isRef(t) && checker.getTypeArguments(t).some((a) => a !== t && mentions(a, p)));
function declarationFault(head, params, needs) {
  if (!head) return "it doesn't return a typeclass applied to a type";
  if (params.includes(head.arg)) return `${text(head.arg)} alone would fit every type`;
  for (const n of needs) {
    if (!n) return "a parameter isn't a typeclass instance";
    if (!params.includes(n.arg)) return `it needs ${n.tc.name}<${text(n.arg)}>, which isn't for one of its own type parameters`;
    if (!mentions(head.arg, n.arg)) return `nothing in ${text(head.arg)} says what ${text(n.arg)} is`;
  }
}
function scan(sym, stage) {
  const target = unalias(sym);
  for (const d of target.declarations ?? []) {
    if (ts.isVariableDeclaration(d) && d.type) {
      const head = typeclassApplied(checker.getTypeFromTypeNode(d.type));
      if (head) instances.push({ name: sym.name, stage, ...head });
    } else if (ts.isFunctionDeclaration(d) && (TAGGED.has(sym.name) || ts.getJSDocTags(d).some((t) => t.tagName.text === "impl"))) {
      const sig = checker.getSignatureFromDeclaration(d);
      const head = typeclassApplied(checker.getReturnTypeOfSignature(sig));
      const params = (sig.getTypeParameters() ?? []);
      const needs = sig.getParameters().map((p) => typeclassApplied(checker.getTypeOfSymbol(p)));
      const wrong = declarationFault(head, params, needs);
      if (wrong) console.log(`${sym.name}: not an instance: ${wrong}`);
      else generics.push({ name: sym.name, stage, params, needs, ...head });
    }
  }
}
for (const s of checker.getSymbolsInScope(sf.endOfFileToken, ts.SymbolFlags.Value)) if (s.declarations?.some((d) => d.getSourceFile() === sf && !ts.isImportSpecifier(d))) scan(s, 1);
for (const st of sf.statements) if (ts.isImportDeclaration(st)) {
  const m = checker.getSymbolAtLocation(st.moduleSpecifier);
  if (m) for (const e of checker.getExportsOfModule(m)) scan(e, 2);
}
// ---- one-way matching of a head to a goal
function match(head, goal, params, bound) {
  if (params.includes(head)) {
    const had = bound.get(head);
    if (had) return had === goal;
    const limit = checker.getBaseConstraintOfType(head);
    if (limit && !(limit.flags & ts.TypeFlags.Unknown) && !checker.isTypeAssignableTo(goal, limit)) return false;
    bound.set(head, goal);
    return true;
  }
  if (head === goal) return true;
  const all = (a, b) => a.length === b.length && a.every((h, i) => match(h, b[i], params, bound));
  if (head.aliasSymbol && head.aliasSymbol === goal.aliasSymbol) return all(head.aliasTypeArguments ?? [], goal.aliasTypeArguments ?? []);
  if (isRef(head) && isRef(goal) && head.target === goal.target) return all(checker.getTypeArguments(head), checker.getTypeArguments(goal));
  // An index signature is what `Record<K, V>` means when K is string or number.
  if (!(head.objectFlags & ts.ObjectFlags.Mapped) || head.aliasTypeArguments?.length !== 2) return false;
  const g = checker.getIndexInfosOfType(goal);
  if (g.length === 1 && goal.getProperties().length === 0)
    return match(head.aliasTypeArguments[0], g[0].keyType, params, bound) && match(head.aliasTypeArguments[1], g[0].type, params, bound);
  return false;
}
const scanned = calls;
let steps = 0;
function resolve({ tc, arg }, chain = []) {
  steps++;
  if (chain.some((c) => c.arg === arg && c.tc === tc)) return fail([...chain, { tc, arg }], "the type contains itself");
  if (chain.length >= LIMIT) return `!! ${LIMIT} levels deep, starting at ${chain[0].tc.name}<${text(chain[0].arg)}>`;
  const own = instances.filter((i) => i.tc === tc && (i.arg === arg || (checker.isTypeAssignableTo(i.arg, arg) && checker.isTypeAssignableTo(arg, i.arg))));
  const here = [...chain, { tc, arg }];
  if (own.length) { const s = Math.min(...own.map((i) => i.stage)); const best = own.filter((i) => i.stage === s); return best.length === 1 ? best[0].name : fail(here, `ambiguous: ${best.map((b) => b.name)}`); }
  const fits = generics.flatMap((g) => { const bound = new Map(); return g.tc === tc && match(g.arg, arg, g.params, bound) ? [{ g, bound }] : []; });
  if (!fits.length) return fail(here, "no instance");
  const s = Math.min(...fits.map((f) => f.g.stage)), best = fits.filter((f) => f.g.stage === s);
  if (best.length > 1) return fail(here, `ambiguous: ${best.map((b) => b.g.name)}`);
  const { g, bound } = best[0];
  const inst = (t) => bound.get(t) ?? t; // needs are bare parameters in this prototype
  const args = g.needs.map((n) => resolve({ tc: n.tc, arg: inst(n.arg) }, here));
  return `${g.name}(${args.join(", ")})`;
}
const fail = (chain, why) => `!! ${why}: ${chain.map((c) => `${c.tc.name}<${text(c.arg)}>`).join(" needs ")}`;
const LIMIT = 32;
const start = process.hrtime.bigint(); let goals = 0;
for (const st of sf.statements) if (ts.isInterfaceDeclaration(st) && st.name.text === "Goals") for (const m of st.members) {
  const goal = typeclassApplied(checker.getTypeFromTypeNode(m.type)); goals++;
  console.log(m.type.getText().padEnd(48), resolve(goal));
}
const ms = (Number(process.hrtime.bigint() - start) / 1e6).toFixed(1);
console.log(`${goals} goals, ${steps} steps, ${instances.length} instances, ${generics.length} generic; matching: ${ms} ms, ${calls - scanned} checker calls; scan: ${scanned} calls`);
