// Prototype of PEP-073's matching. Finds concrete and generic instances in a file and in the modules it imports,
// matches them to goals through the checker, and prints the expression to emit, or the error.
//   node match.mjs <goals file> [name of an exported function to treat as tagged]...
// A goal is a member of an interface called Goals. `// => text` after it is the answer it must give.
import ts from "typescript";
import path from "node:path";
const [file, ...heads] = process.argv.slice(2);
const TAGGED = new Set(heads); // stands in for the @impl tag, which std's functions don't have yet
const options = { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext, strict: true, skipLibCheck: true, noEmit: true, types: [] };
const program = ts.createProgram([path.resolve(file)], options);
let calls = 0;
const checker = new Proxy(program.getTypeChecker(), { get: (c, k) => (...a) => (calls++, c[k](...a)) });
const sf = program.getSourceFile(path.resolve(file));
const { TypeFlags: T, ObjectFlags: O, SymbolFlags: S } = ts;
const unalias = (s) => (s && s.flags & S.Alias ? checker.getAliasedSymbol(s) : s);
const isRef = (t) => !!(t.flags & T.Object) && !!(t.objectFlags & O.Reference);
const text = (t) => checker.typeToString(t);
const tags = (d, name) => ts.getJSDocTags(d).filter((t) => t.tagName.text === name);
const show = ({ tc, arg }) => `${tc.name}<${text(arg)}>`;
/** The package a file is in, by its folder in node_modules: undefined for the project's own. */
const packageOf = (d) => d.getSourceFile().fileName.match(/.*\/node_modules\/((?:@[^/]+\/)?[^/]+)\//)?.[1];
const fileOf = (module) => module.declarations?.find(ts.isSourceFile);
const some = (node, test) => test(node) || !!ts.forEachChild(node, (c) => some(c, test) || undefined);

// ---- instances in scope: the file is near 1, a name it imports 2, another export of a module it imports 3, and the
// typeclass's own package 4 (D2). `isDirect`: the import that brings it names a package, so it is ready before the file
// runs. Through a module of the project, which may import the file, it might not be, wherever it was declared.
const instances = [], generics = [];
const applied = (t) => (isRef(t) && t.symbol && tags(t.symbol.declarations[0], "typeclass").length ? { tc: t.symbol, arg: checker.getTypeArguments(t)[0] } : undefined);
const mentions = (t, p) => t === p || (t.aliasTypeArguments ?? []).some((a) => mentions(a, p)) || (isRef(t) && checker.getTypeArguments(t).some((a) => a !== t && mentions(a, p)));
/** The type parameter's constraint as written: `getBaseConstraintOfType` gives `unknown` for `B extends A`. */
const constraintNode = (p) => p.symbol.declarations.find(ts.isTypeParameterDeclaration)?.constraint;
const names = (node, p) => some(node, (n) => ts.isIdentifier(n) && checker.getSymbolAtLocation(n) === p.symbol);
function declarationFault(head, params, needs) {
  if (!head) return "it doesn't return a typeclass applied to a type";
  if (params.includes(head.arg)) return `${text(head.arg)} alone would fit every type`;
  if (!head.arg.aliasTypeArguments && !isRef(head.arg)) return `${text(head.arg)} has no name of its own`;
  for (const n of needs) {
    if (!n) return "a parameter isn't a typeclass instance";
    if (!params.includes(n.arg)) return `it needs ${show(n)}, which isn't for one of its own type parameters`;
  }
  for (const p of params) {
    if (!mentions(head.arg, p)) return `nothing in ${text(head.arg)} says what ${text(p)} is`;
    const limit = constraintNode(p);
    if (limit && !params.includes(checker.getTypeFromTypeNode(limit)) && params.some((q) => names(limit, q))) return `the constraint ${limit.getText()} is made from another type parameter`;
  }
}
function scan(sym, near, module) {
  for (const d of unalias(sym).declarations ?? []) {
    const from = { name: sym.name, near, module, isDirect: !!packageOf(fileOf(module) ?? module), home: packageOf(d), origin: d };
    if (ts.isVariableDeclaration(d) && d.type) {
      const head = applied(checker.getTypeFromTypeNode(d.type));
      if (head) instances.push({ ...from, ...head });
    } else if (ts.isFunctionDeclaration(d) && (TAGGED.has(sym.name) || tags(d, "impl").length)) {
      const signature = checker.getSignatureFromDeclaration(d);
      const head = applied(checker.getReturnTypeOfSignature(signature));
      const params = signature.getTypeParameters() ?? [];
      const needs = signature.getParameters().map((p) => applied(checker.getTypeOfSymbol(p)));
      const fault = declarationFault(head, params, needs);
      if (fault) near === 1 && console.log(`TS9012 ${sym.name}: ${fault}`); // reported where it is declared
      else generics.push({ ...from, params, needs, ...head });
    }
  }
}
const searched = new Set();
for (const s of checker.getSymbolsInScope(sf.endOfFileToken, S.Value)) if (s.declarations?.some((d) => d.getSourceFile() === sf && !ts.isImportSpecifier(d))) scan(s, 1, sf);
for (const st of sf.statements) if (ts.isImportDeclaration(st)) {
  const m = checker.getSymbolAtLocation(st.moduleSpecifier);
  const bindings = st.importClause?.namedBindings;
  const named = new Set(bindings && ts.isNamedImports(bindings) ? bindings.elements.map((e) => (e.propertyName ?? e.name).text) : []);
  if (m) for (const e of checker.getExportsOfModule(m)) scan(e, named.has(e.name) ? 2 : 3, m);
  if (m) searched.add(m);
}
/** Reads the package that declares the typeclass, unless the file imports it. */
function searchHome(tc) {
  const home = packageOf(tc.declarations[0]);
  const entry = home && ts.resolveModuleName(home, sf.fileName, options, ts.sys, undefined, undefined, ts.ModuleKind.ESNext).resolvedModule?.resolvedFileName;
  const m = entry && checker.getSymbolAtLocation(program.getSourceFile(entry));
  if (!m || searched.has(m)) return;
  searched.add(m);
  for (const e of checker.getExportsOfModule(m)) scan(e, 4, m);
}

// ---- one-way matching of a head to a goal
const isSameTuple = (a, b) => checker.isTupleType(a) && checker.isTupleType(b) && a.target.readonly === b.target.readonly && a.target.elementFlags.length === b.target.elementFlags.length && a.target.elementFlags.every((f, i) => f === b.target.elementFlags[i]);
function match(head, goal, params, bound) {
  if (params.includes(head)) {
    if (bound.has(head)) return bound.get(head) === goal;
    bound.set(head, goal);
    return true;
  }
  if (head === goal) return true;
  const all = (a, b) => a.length === b.length && a.every((h, i) => match(h, b[i], params, bound));
  if (head.aliasSymbol && head.aliasSymbol === goal.aliasSymbol) return all(head.aliasTypeArguments ?? [], goal.aliasTypeArguments ?? []);
  if (isRef(head) && isRef(goal) && (head.target === goal.target || isSameTuple(head, goal))) return all(checker.getTypeArguments(head), checker.getTypeArguments(goal));
  // An index signature is what `Record<K, V>` means when K is string or number.
  if (!(head.objectFlags & O.Mapped) || head.aliasTypeArguments?.length !== 2) return false;
  const index = checker.getIndexInfosOfType(goal);
  return index.length === 1 && goal.getProperties().length === 0 && all(head.aliasTypeArguments, [index[0].keyType, index[0].type]);
}
function fits(g, goal) {
  const bound = new Map();
  if (g.tc !== goal.tc || !match(g.arg, goal.arg, g.params, bound)) return;
  for (const p of g.params) {
    const node = constraintNode(p);
    if (!node) continue;
    const limit = checker.getTypeFromTypeNode(node);
    if (!checker.isTypeAssignableTo(bound.get(p), bound.get(limit) ?? limit)) return;
  }
  return { g, bound };
}

// ---- types whose values are all of one primitive: literals, enums, brands, template strings
const PRIMITIVES = [[T.StringLike, T.String], [T.NumberLike, T.Number], [T.BooleanLike, T.Boolean], [T.BigIntLike, T.BigInt]];
function primitiveOf(t) {
  if (t.isIntersection()) return t.types.map(primitiveOf).find(Boolean);
  if (t.isUnion() && !(t.flags & T.Boolean)) { const all = new Set(t.types.map(primitiveOf)); return all.size === 1 ? [...all][0] : undefined; }
  return PRIMITIVES.find(([like]) => t.flags & like)?.[1];
}
/** Whether every member of the typeclass only takes an `A`: none returns one, holds one or is given a function of one. */
function onlyTakes(tc) {
  const d = tc.declarations.find(ts.isInterfaceDeclaration);
  const a = checker.getSymbolAtLocation(d.typeParameters[0].name);
  const has = (n) => !!n && some(n, (x) => ts.isIdentifier(x) && checker.getSymbolAtLocation(x) === a);
  return d.members.every((m) => {
    const f = ts.isMethodSignature(m) ? m : m.type && ts.isFunctionTypeNode(m.type) ? m.type : undefined;
    return f ? !has(f.type) && f.parameters.every((p) => !p.type || !ts.isFunctionTypeNode(p.type) || !has(p.type)) : !has(m.type);
  });
}

// ---- resolution. An answer has its text, whether all of it comes from packages, and the scopes its parts are declared in
class Failure extends Error {}
const fail = (why, chain) => { throw new Failure(`${why}: ${chain.map(show).join(" needs ")}`); };
const LIMIT = 32;
const known = new Map();
let steps = 0;
const scopeOf = (d) => { for (let n = d.parent; n; n = n.parent) if (ts.isBlock(n) || ts.isSourceFile(n)) return n; };
function isTypeDirect(symbol, d) {
  const via = sf.statements.filter(ts.isImportDeclaration).map((st) => checker.getSymbolAtLocation(st.moduleSpecifier)).find((m) => m && checker.getExportsOfModule(m).some((e) => unalias(e) === symbol));
  return !!packageOf(via ? fileOf(via) : d);
}
function nearest(found, chain) {
  const best = found.filter((f) => (f.g ?? f).near === Math.min(...found.map((x) => (x.g ?? x).near)));
  if (best.length > 1) fail(`TS9052 ${best.map((b) => (b.g ?? b).name).join(" and ")} both fit`, chain);
  return best[0];
}
function resolve(goal, chain, warn) {
  const { tc, arg } = goal;
  const again = known.get(tc)?.get(arg);
  if (again) return again;
  steps++;
  if (chain.some((c) => c.arg === arg && c.tc === tc)) fail("the type contains itself", [...chain, goal]);
  if (chain.length >= LIMIT) fail(`still growing after ${LIMIT} levels`, chain.slice(0, 2));
  const answer = find(goal, [...chain, goal], warn);
  known.set(tc, (known.get(tc) ?? new Map()).set(arg, answer));
  return answer;
}
function call(name, needs, own, chain, warn) {
  const args = needs.map((n) => resolve(n, chain, warn));
  return { text: `${name}(${args.map((a) => a.text).join(", ")})`, isDirect: own.isDirect && args.every((a) => a.isDirect), scopes: [...own.scopes, ...args.flatMap((a) => a.scopes)], isBuilt: true, uses: args.flatMap((a) => a.uses ?? []) };
}
function find(goal, chain, warn) {
  const { tc, arg } = goal;
  const isOne = (t) => t === arg || (checker.isTypeAssignableTo(t, arg) && checker.isTypeAssignableTo(arg, t));
  const concrete = instances.filter((i) => i.tc === tc && isOne(i.arg));
  const generic = generics.map((g) => fits(g, goal)).filter(Boolean);
  if (concrete.length) {
    const c = nearest(concrete, chain);
    const own = generic.find((f) => f.g.near === 1 && c.near > 1);
    if (own) fail(`TS9052 ${own.g.name} and ${c.name} both fit`, chain);
    const other = generic.find((f) => f.g.module !== c.module);
    const instead = other?.g.name ?? instances.find((i) => i.near === 4 && i.tc === tc && isOne(i.arg) && i.origin !== c.origin)?.name;
    if (c.near === 3 && instead) warn(`TS9053 ${c.name} is used, not ${instead}`);
    return { text: c.name, isDirect: c.isDirect, scopes: [], uses: [c] };
  }
  // The companion a derive makes, found from the type's declaration: one requirement for each type parameter, in order.
  const symbol = arg.aliasSymbol ?? arg.symbol;
  for (const d of symbol?.declarations ?? []) for (const tag of tags(d, "derive")) for (const name of ts.getTextOfJSDocComment(tag.comment)?.match(/\w+/g) ?? []) {
    if (unalias(checker.resolveName(name, d, S.Type | S.Alias, false)) !== tc) continue;
    const own = { isDirect: isTypeDirect(symbol, d), scopes: [scopeOf(d)] };
    const args = arg.aliasSymbol ? (arg.aliasTypeArguments ?? []) : isRef(arg) ? checker.getTypeArguments(arg).slice(0, d.typeParameters?.length ?? 0) : [];
    return args.length ? call(`${symbol.name}.${tc.name}`, args.map((a) => ({ tc, arg: a })), own, chain, warn) : { text: `${symbol.name}.${tc.name}`, ...own };
  }
  if (generic.length) {
    const { g, bound } = nearest(generic, chain);
    return call(g.name, g.needs.map((n) => ({ tc: n.tc, arg: bound.get(n.arg) })), { isDirect: g.isDirect, scopes: [] }, chain, warn);
  }
  const primitive = primitiveOf(arg);
  if (primitive && !(arg.flags & primitive) && onlyTakes(tc)) {
    const same = instances.filter((i) => i.tc === tc && i.arg.flags & primitive);
    if (same.length) { const i = nearest(same, chain); return { text: i.name, isDirect: i.isDirect, scopes: [], uses: [i] }; }
  }
  fail("no instance", chain);
}

// ---- a derive's fields (D6). A primitive is compared in place, in an array or tuple too, unless the array or tuple has an
// instance of its own. A type may not also use another instance for that primitive.
const nameOf = (flag) => Object.keys(T).find((k) => T[k] === flag).toLowerCase();
function fields(d, tc) {
  const inPlace = new Map(), others = new Map(), said = [];
  const visit = (t, field) => {
    t = checker.getNonNullableType(t);
    const primitive = primitiveOf(t);
    if (primitive) return void inPlace.set(primitive, inPlace.get(primitive) ?? field);
    const isList = checker.isArrayType(t) || checker.isTupleType(t);
    const exact = instances.filter((i) => i.tc === tc && i.arg === t);
    if (isList && !exact.length) return checker.getTypeArguments(t).forEach((e) => visit(e, field));
    if (isList && nearest(exact, [{ tc, arg: t }]).near === 3) said.push(`TS9053 ${exact[0].name} is used for ${field}`);
    for (const i of resolve({ tc, arg: t }, [], () => {}).uses ?? []) if (i.home !== packageOf(tc.declarations[0]) && primitiveOf(i.arg)) others.set(primitiveOf(i.arg), [field, i.name]);
  };
  for (const p of checker.getPropertiesOfType(checker.getTypeAtLocation(d))) visit(checker.getTypeOfSymbol(p), p.name);
  for (const [flag, field] of inPlace) {
    if (others.has(flag)) return `TS9106 ${field} compares its ${nameOf(flag)} with ===, ${others.get(flag).join(" with ")}`;
    const ignored = instances.find((i) => i.tc === tc && i.arg.flags & flag && i.near <= 2 && i.home !== packageOf(tc.declarations[0]));
    if (ignored) said.push(`TS9108 ${ignored.name} is not used for ${field}`);
  }
  return said.join(" | ") || "derived";
}

// ---- the goals
const goals = [];
some(sf, (n) => { if (ts.isInterfaceDeclaration(n) && n.name.text === "Goals") goals.push(...n.members); return false; });
for (const m of goals) if (applied(checker.getTypeFromTypeNode(m.type))) searchHome(applied(checker.getTypeFromTypeNode(m.type)).tc);
const scanned = calls, start = process.hrtime.bigint();
let wrong = 0;
for (const m of goals) {
  const warnings = [];
  let answer;
  try {
    const a = resolve(applied(checker.getTypeFromTypeNode(m.type)), [], (w) => warnings.push(w));
    const inner = a.scopes.filter((s) => !ts.isSourceFile(s)).sort((x, y) => y.pos - x.pos)[0];
    answer = a.text + (a.isBuilt ? (a.isDirect ? " | constant" : ` | first use${inner ? `, in ${inner.parent.name.text}()` : ""}`) : "");
  } catch (e) { if (!(e instanceof Failure)) throw e; answer = e.message; }
  answer = [answer, ...warnings].join(" | ");
  const want = sf.text.slice(m.end, sf.text.indexOf("\n", m.end)).split("// => ")[1];
  const ok = want === undefined || want.trim() === answer;
  if (!ok) wrong++;
  console.log(ok ? "ok   " : "WRONG", m.type.getText().padEnd(44), answer, ok ? "" : `\n      expected ${want}`);
}
for (const d of sf.statements) if (ts.isInterfaceDeclaration(d) && tags(d, "derive").length) {
  const want = sf.text.slice(d.end, sf.text.indexOf("\n", d.end)).split("// => ")[1]?.trim();
  if (!want) continue;
  let answer;
  try { answer = fields(d, unalias(checker.resolveName("Eq", d, S.Type | S.Alias, false))); }
  catch (e) { if (!(e instanceof Failure)) throw e; answer = e.message; }
  if (want !== answer) wrong++;
  console.log(want === answer ? "ok   " : "WRONG", `@derive(Eq) ${d.name.text}`.padEnd(44), answer, want === answer ? "" : `\n      expected ${want}`);
}
const ms = (Number(process.hrtime.bigint() - start) / 1e6).toFixed(0);
console.log(`${goals.length} goals, ${wrong} wrong, ${steps} steps; matching: ${ms} ms, ${calls - scanned} checker calls; reading instances: ${scanned} calls`);
process.exitCode = wrong ? 1 : 0;
