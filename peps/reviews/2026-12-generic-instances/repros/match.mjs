// Prototype of PEP-073's matching. Finds concrete and generic instances in a file and in the modules it imports,
// matches them to goals through the checker, and prints the expression to emit, or the error.
//   node match.mjs <goals file>
// A goal is a member of an interface called Goals, or a type with a @derive. `// => text` after it is the answer it must give.
import ts from "typescript";
import path from "node:path";
import { agreement } from "./agrees.mjs";
const [file] = process.argv.slice(2);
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
/** The typeclass a name means at a declaration, through re-exports and `type Eq<A> = std.Eq<A>`. */
const typeclassAt = (name, d) => { const s = unalias(checker.resolveName(name, d, S.Type | S.Alias, false)); return s && s.flags & S.TypeAlias ? checker.getDeclaredTypeOfSymbol(s).symbol : s; };
const isNullish = (t) => !!(t.flags & (T.Null | T.Undefined));
const show = ({ tc, arg }) => `${tc.name}<${text(arg)}>`;
/** The package a file is in, by its folder in node_modules: undefined for the project's own. */
const packageOf = (d) => d.getSourceFile().fileName.match(/.*\/node_modules\/((?:@[^/]+\/)?[^/]+)\//)?.[1];
const some = (node, test) => test(node) || !!ts.forEachChild(node, (c) => some(c, test) || undefined);

// ---- instances in scope, each with its distance: 1 the file, 2 a name it imports, 3 another export of a module it imports,
// 4 the package that declares the typeclass, whichever import brings it, or the module that declares the type. A concrete
// instance has no parameters.
const instances = [];
// Wave 0 alone, for a goals file that says so: no generic instances, and a derive keeps each lookup that 0.5.0 made.
const isWave0 = /^\/\/ Wave 0:/m.test(sf.text);
// Values that could be one, without the `@impl` tag: never used, only named in messages.
const untagged = [];
const applied = (t) => (isRef(t) && t.symbol && tags(t.symbol.declarations[0], "typeclass").length ? { tc: t.symbol, arg: checker.getTypeArguments(t)[0] } : undefined);
const mentions = (t, p) => t === p || (t.aliasTypeArguments ?? []).some((a) => mentions(a, p)) || (isRef(t) && checker.getTypeArguments(t).some((a) => a !== t && mentions(a, p)));
/** The type parameter's constraint as written: `getBaseConstraintOfType` gives `unknown` for `B extends A`. */
const constraintNode = (p) => p.symbol.declarations.find(ts.isTypeParameterDeclaration)?.constraint;
const names = (node, p) => some(node, (n) => ts.isIdentifier(n) && checker.getSymbolAtLocation(n) === p.symbol);
const agrees = agreement(program, checker, (s) => !!s?.declarations && tags(s.declarations[0], "typeclass").length > 0);
/** The `@impl` tag of a declaration. A bare one reads the written type. A long one has to name that same type. */
function tagOf(d, type) {
  const tag = tags(d, "impl")[0], long = tag && ts.getTextOfJSDocComment(tag.comment)?.trim();
  return { tag, long, wrong: long && agrees(long, type, d) === "differs" ? long : undefined };
}
/** The instance that a constant stands for: `const eqText: Eq<string> = eqString` is `eqString`, by its declaration, and
 * `= Money.Eq` is the companion that a derive makes. For the warnings, the two are one instance. */
function standsFor(d, tc) {
  const value = ts.isVariableDeclaration(d) ? d.initializer : undefined;
  if (!value || !(ts.isIdentifier(value) || ts.isPropertyAccessExpression(value))) return { origin: d };
  const next = unalias(checker.getSymbolAtLocation(value))?.declarations?.find(ts.isVariableDeclaration);
  if (next) return next === d ? { origin: d } : standsFor(next, tc);
  if (!ts.isPropertyAccessExpression(value) || !ts.isIdentifier(value.expression)) return { origin: d };
  const type = unalias(checker.resolveName(value.expression.text, d, S.Type | S.Alias, false));
  const made = type?.declarations?.find((t) => tags(t, "derive").some((g) => (ts.getTextOfJSDocComment(g.comment)?.match(/\w+/g) ?? []).some((n) => n === value.name.text && typeclassAt(n, t) === tc)));
  return made ? { origin: made, member: tc } : { origin: d };
}
const isSameInstance = (a, b) => !!a && !!b && (a.is ?? a).origin === (b.is ?? b).origin && (a.is ?? a).member === (b.is ?? b).member;
/** A tag on the declaration that is one slip away from `@impl`: `@imp`, `@Impl`, `@ipml`. */
function misspelt(d) {
  const isNear = (name) => {
    const a = name.toLowerCase(), b = "impl";
    if (a === b) return name !== b;
    let i = 0, j = 0;
    while (i < Math.min(a.length, b.length) && a[i] === b[i]) i++;
    while (j < Math.min(a.length, b.length) - i && a.at(-1 - j) === b.at(-1 - j)) j++;
    const [x, y] = [a.slice(i, a.length - j), b.slice(i, b.length - j)];
    return x.length + y.length === 1 || (x.length === 1 && y.length === 1) || (x.length === 2 && x === y[1] + y[0]);
  };
  return ts.getJSDocTags(d).map((t) => t.tagName.text).find(isNear);
}
const isDerivedCall = (d) => !!d.initializer && ts.isCallExpression(d.initializer) && unalias(checker.getSymbolAtLocation(d.initializer.expression))?.name === "derived";
function declarationFault(head, params, needs) {
  if (!head) return "it doesn't return a typeclass applied to a type";
  if (params.includes(head.arg)) return `${text(head.arg)} alone would fit every type`;
  if (!head.arg.aliasTypeArguments && !isRef(head.arg)) return `${text(head.arg)} has no name of its own`;
  // `Maybe<string> | undefined` is one flat union, in which the checker no longer has the `Maybe`.
  if (head.arg.isUnion() && head.arg.types.some(isNullish)) return `${text(head.arg)} has a null or undefined that an optional field hides`;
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
    const from = { name: sym.name, module, home: packageOf(d), origin: d, came: near };
    const refuse = (fault) => near === 1 && console.log(`TS9012 ${sym.name}: ${fault}`); // reported where it is declared
    const at = (head) => ({ ...head, near: near === 3 && from.home && from.home === packageOf(head.tc.declarations[0]) ? 4 : near });
    const written = d.type ?? (ts.isVariableDeclaration(d) && isDerivedCall(d) ? d.initializer.typeArguments?.[0] : undefined);
    if (ts.isVariableDeclaration(d) && !written) {
      const { tag, long, wrong } = tagOf(d, checker.getTypeAtLocation(d.name));
      if (tag && !long) refuse("nothing beside the tag says for which type");
      if (wrong) refuse(`the tag says ${wrong}, the value is ${text(checker.getTypeAtLocation(d.name))}`);
    }
    if (ts.isVariableDeclaration(d) && written) {
      const type = checker.getTypeFromTypeNode(written), head = applied(type);
      const { tag, wrong } = tagOf(d, type);
      if (head && wrong) refuse(`the tag says ${wrong}, the annotation ${written.getText()}`);
      else if (head) (tag || isDerivedCall(d) ? instances : untagged).push({ ...from, is: standsFor(d, head.tc), ...at(head), params: [], needs: [] });
    } else if (ts.isFunctionDeclaration(d)) {
      const isTagged = tags(d, "impl").length > 0;
      if (!d.type) { if (isTagged) refuse("it has no written return type"); continue; }
      const signature = checker.getSignatureFromDeclaration(d);
      const { wrong } = tagOf(d, checker.getReturnTypeOfSignature(signature));
      const head = applied(checker.getReturnTypeOfSignature(signature));
      const params = signature.getTypeParameters() ?? [];
      const needs = signature.getParameters().map((p) => applied(checker.getTypeOfSymbol(p)));
      const fault = wrong ? `the tag says ${wrong}, the return type is ${d.type.getText()}` : declarationFault(head, params, needs);
      if (fault) isTagged && refuse(fault);
      else (isTagged ? instances : untagged).push({ ...from, params, needs, ...at(head), isFunction: true });
    }
  }
}
/** How the file reaches a name: the distance, and the module that brings it. */
const reached = new Map();
const reach = (sym, near, module) => { const s = unalias(sym); if (!reached.has(s) || reached.get(s).near > near) reached.set(s, { near, module }); scan(sym, near, module); };
const searched = new Set(), packages = new Set();
for (const s of checker.getSymbolsInScope(sf.endOfFileToken, S.Value | S.Type)) if (s.declarations?.some((d) => d.getSourceFile() === sf && !ts.isImportSpecifier(d))) reach(s, 1, sf);
for (const st of sf.statements) if (ts.isImportDeclaration(st)) {
  const m = checker.getSymbolAtLocation(st.moduleSpecifier);
  const bindings = st.importClause?.namedBindings;
  const named = new Set(bindings && ts.isNamedImports(bindings) ? bindings.elements.map((e) => (e.propertyName ?? e.name).text) : []);
  if (m) for (const e of checker.getExportsOfModule(m)) reach(e, named.has(e.name) ? 2 : 3, m);
  if (m) searched.add(m);
  const name = st.moduleSpecifier.text.match(/^(@[^/]+\/)?[^./][^/]*/)?.[0];
  if (name) packages.add(name);
}
/** Reads the package that declares the typeclass. Where the file can't import it (as with pnpm), `<package>/instances` of a
 * package the file does import stands for it: any package can have one. Its type file must refer to that entry, so that the
 * program has it. */
const homes = new Set();
function searchHome(tc) {
  const home = packageOf(tc.declarations[0]);
  if (!home || homes.has(home)) return;
  homes.add(home);
  const moduleOf = (name) => {
    const entry = ts.resolveModuleName(name, sf.fileName, options, ts.sys, undefined, undefined, ts.ModuleKind.ESNext).resolvedModule?.resolvedFileName;
    const file = entry && program.getSourceFile(ts.sys.realpath(entry));
    return file && checker.getSymbolAtLocation(file);
  };
  const own = moduleOf(home), found = own ? [[home, own]] : [...packages].map((p) => [`${p}/instances`, moduleOf(`${p}/instances`)]);
  for (const [name, m] of found) if (m && !searched.has(m)) {
    if (!own) console.log(`${home} can't be imported here: instances come from ${name}`);
    // Only another way to the instances that the typeclass's package declares: anything else there isn't its default.
    for (const e of checker.getExportsOfModule(m)) if (unalias(e).declarations?.some((d) => packageOf(d) === home)) scan(e, 4, m);
  }
}

// ---- the parameters of a generic type that its fields use (D5), from its declaration alone. A parameter is used where it is
// the type of a field, own or inherited, or a part of one. As an argument of another type it is used if that type uses it.
const isPrivate = (p) => p.declarations?.some((d) => ts.getCombinedModifierFlags(d) & ts.ModifierFlags.Private || (d.name && ts.isPrivateIdentifier(d.name)));
const declared = new Map();
const paramsOf = (sym) => { if (!declared.has(sym)) { const t = checker.getDeclaredTypeOfSymbol(sym); declared.set(sym, { type: t, params: (t.aliasSymbol === sym ? t.aliasTypeArguments : t.typeParameters) ?? [] }); } return declared.get(sym); };
function isUsed(sym, i, seen = new Map()) {
  if (seen.get(sym)?.has(i)) return false; // reached again: decided by whatever else is found
  seen.set(sym, (seen.get(sym) ?? new Set()).add(i));
  const { type, params } = paramsOf(sym), p = params[i];
  const types = new Set();
  const inFields = (t) => checker.getPropertiesOfType(t).some((q) => !isPrivate(q) && inType(checker.getTypeOfSymbol(q))) || checker.getIndexInfosOfType(t).some((x) => inType(x.keyType) || inType(x.type));
  const inType = (t) => {
    if (t === p) return true;
    if (types.has(t)) return false;
    types.add(t);
    if (t.isUnionOrIntersection()) return t.types.some(inType);
    if (t.flags & T.IndexedAccess) return inType(t.objectType) || inType(t.indexType);
    if (t.flags & T.Index) return inType(t.type);
    if (t.flags & T.Conditional) return [t.checkType, t.extendsType].some(inType);
    if (t.flags & T.TemplateLiteral) return t.types.some(inType);
    if (!(t.flags & T.Object)) return false;
    if (isRef(t)) {
      const args = checker.getTypeArguments(t);
      if (checker.isTupleType(t)) return args.some(inType);
      const own = t.target.symbol, count = t.target.typeParameters?.length ?? 0;
      return args.some((a, j) => j < count && a !== t && inType(a) && isUsed(own, j, seen));
    }
    const signatures = [...checker.getSignaturesOfType(t, 0), ...checker.getSignaturesOfType(t, 1)];
    if (signatures.some((g) => inType(checker.getReturnTypeOfSignature(g)) || g.getParameters().some((q) => inType(checker.getTypeOfSymbol(q))))) return true;
    return inFields(t);
  };
  return sym.flags & S.TypeAlias ? (type.symbol && type.symbol !== sym && !isRef(type) && !type.isUnionOrIntersection() ? inFields(type) : inType(type)) : inFields(type);
}

// ---- which instances fit a goal: one-way matching of a head
const isSameTuple = (a, b) => checker.isTupleType(a) && checker.isTupleType(b) && a.target.readonly === b.target.readonly && a.target.elementFlags.length === b.target.elementFlags.length && a.target.elementFlags.every((f, i) => f === b.target.elementFlags[i]);
const nameOfType = (t) => (t.flags & T.Object && t.symbol && !(t.symbol.flags & (S.TypeLiteral | S.ObjectLiteral)) ? t.symbol : undefined);
const isBoth = (a, b) => checker.isTypeAssignableTo(a, b) && checker.isTypeAssignableTo(b, a);
/** One type: the same to the checker, or the same fields where at most one of the two has a name of its own. */
const isOne = (a, b) => a === b || (!primitiveOf(a) && !primitiveOf(b) && (nameOfType(a) === nameOfType(b) || !nameOfType(a) || !nameOfType(b)) && isBoth(a, b));
/** The generic aliases a type is written as: `type Outcome = Either<string, number>` is `Outcome` and `Either<string, number>`.
 * An argument that is one of the alias's own parameters is known, and so is one without any. `Later<T> = Either<Error, T[]>`
 * would need a new type, so it stops there: `end` is the alias not reached. */
const followed = new Map();
function aliasesOf(type) {
  if (!type.aliasSymbol) return { steps: [] };
  if (followed.has(type)) return followed.get(type);
  const steps = [];
  let symbol = type.aliasSymbol, args = type.aliasTypeArguments ?? [], end;
  while (symbol) {
    steps.push({ symbol, args });
    const d = symbol.declarations.find(ts.isTypeAliasDeclaration);
    if (!d) break;
    const own = (d.typeParameters ?? []).map((p) => checker.getSymbolAtLocation(p.name));
    let node = d.type;
    while (ts.isParenthesizedTypeNode(node)) node = node.type;
    const next = ts.isTypeReferenceNode(node) ? unalias(checker.getSymbolAtLocation(node.typeName)) : undefined;
    if (!next || !(next.flags & S.TypeAlias)) break;
    const given = [...(node.typeArguments ?? []), ...(next.declarations.find(ts.isTypeAliasDeclaration).typeParameters ?? []).slice(node.typeArguments?.length ?? 0).map((p) => p.default)];
    const known = given.map((n) => {
      const t = checker.getTypeFromTypeNode(n), at = own.indexOf(t.symbol);
      return at >= 0 && t.flags & T.TypeParameter ? args[at] : some(n, (x) => ts.isIdentifier(x) && own.includes(checker.getSymbolAtLocation(x))) ? undefined : t;
    });
    if (known.includes(undefined)) { end = next; break; }
    symbol = next; args = known;
  }
  followed.set(type, { steps, end });
  return followed.get(type);
}
function match(head, goal, params, bound) {
  if (params.includes(head)) {
    if (bound.has(head)) return bound.get(head) === goal;
    bound.set(head, goal);
    return true;
  }
  if (head === goal) return true;
  const all = (a, b) => a.length === b.length && a.every((h, i) => match(h, b[i], params, bound));
  const same = head.aliasSymbol && aliasesOf(goal).steps.find((a) => a.symbol === head.aliasSymbol);
  if (same && params.some((p) => mentions(head, p))) return all(head.aliasTypeArguments ?? [], same.args);
  if (isRef(head) && isRef(goal) && (head.target === goal.target || isSameTuple(head, goal))) return all(checker.getTypeArguments(head), checker.getTypeArguments(goal));
  if (!params.some((p) => mentions(head, p))) return isOne(head, goal);
  // An index signature is what `Record<K, V>` means when K is string or number.
  if (!(head.objectFlags & O.Mapped) || head.aliasTypeArguments?.length !== 2) return false;
  const index = checker.getIndexInfosOfType(goal);
  return index.length === 1 && goal.getProperties().length === 0 && all(head.aliasTypeArguments, [index[0].keyType, index[0].type]);
}
/** What each parameter of the instance stands for, if it fits the type. `isOwn` is false if it is for another type, which it
 * only covers: the primitive of a literal, an enum or a brand, or a type with the same fields and another name. */
function fits(i, arg) {
  const bound = new Map();
  if (!match(i.arg, arg, i.params, bound)) {
    if (i.params.length) return;
    const primitive = primitiveOf(arg);
    const covers = primitive ? i.arg !== arg && i.arg.flags & primitive && onlyTakes(i.tc) : nameOfType(i.arg) && nameOfType(arg) && !((i.arg.symbol.flags | arg.symbol.flags) & S.Class) && !isRef(i.arg) && !isRef(arg) && isBoth(i.arg, arg);
    return covers ? { i, bound, isOwn: false } : undefined;
  }
  for (const p of i.params) {
    const node = constraintNode(p);
    if (!node) continue;
    const limit = checker.getTypeFromTypeNode(node);
    if (!checker.isTypeAssignableTo(bound.get(p), bound.get(limit) ?? limit)) return;
  }
  return { i, bound, isOwn: true };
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
class Failure extends Error { constructor(why, chain, note = "") { super(`${why}: ${chain.map(show).join(" needs ")}${note}`); this.why = why; this.depth = chain.length; } }
const fail = (why, chain, note) => { throw new Failure(why, chain, note); };
const LIMIT = 32;
let known = new Map(), without, steps = 0;
const scopeOf = (d) => { for (let n = d.parent; n; n = n.parent) if (ts.isBlock(n) || ts.isSourceFile(n)) return n; };
/** The companion a derive makes, found from the type's declaration, at the distance of the type. */
const companions = new Map();
function companionsOf(tc, arg) {
  const found = [];
  for (const symbol of new Set([arg.aliasSymbol, arg.symbol])) for (const d of symbol?.declarations ?? []) for (const tag of tags(d, "derive")) for (const name of ts.getTextOfJSDocComment(tag.comment)?.match(/\w+/g) ?? []) {
    if (typeclassAt(name, d) !== tc) continue;
    const key = `${symbol.name}.${tc.name}`;
    if (!companions.has(d)) companions.set(d, new Map());
    if (!companions.get(d).has(tc)) {
      const { type, params } = paramsOf(symbol), at = reached.get(symbol) ?? { near: scopeOf(d) && d.getSourceFile() === sf ? 1 : 4, module: checker.getSymbolAtLocation(d.getSourceFile()) };
      const needs = params.filter((_, i) => isUsed(symbol, i)).map((p) => ({ tc, arg: p }));
      companions.get(d).set(tc, { name: key, tc, arg: type, params, needs, near: at.near, module: at.module, origin: d, member: tc, home: packageOf(d), scope: scopeOf(d), isFunction: params.length > 0 });
    }
    found.push(companions.get(d).get(tc));
  }
  return found;
}
/** The one that wins. First the best match: one for the type itself over one for another type that it covers, then the more
 * specific, whose head the other fits too, and not the reverse. Of those that nothing beats, the nearest. */
function choose(found, chain) {
  found = found.filter((f, n) => !found.some((g, m) => g.i.origin === f.i.origin && (g.i.near < f.i.near || (g.i.near === f.i.near && m < n))));
  const beats = (a, b) => (a.isOwn !== b.isOwn ? a.isOwn : !!fits(b.i, a.i.arg) && !fits(a.i, b.i.arg));
  const best = found.filter((f) => !found.some((g) => g !== f && beats(g, f)));
  const near = Math.min(...best.map((f) => f.i.near)), nearest = best.filter((f) => f.i.near === near);
  if (nearest.length > 1) fail(`TS9052 ${nearest.map((f) => f.i.name).join(" and ")} both fit`, chain);
  return nearest[0];
}
function resolve(goal, chain, warn) {
  const { tc, arg } = goal;
  const key = goal.below ? `below ${tc.name}` : tc;
  const again = known.get(key)?.get(arg);
  if (again) return again;
  steps++;
  if (chain.some((c) => c.arg === arg && c.tc === tc)) fail("the type contains itself", [...chain, goal]);
  if (chain.length >= LIMIT) fail(`still growing after ${LIMIT} levels`, chain.slice(0, 2));
  const answer = find(goal, [...chain, goal], warn);
  // An upgrade check: 0.5.0 used an instance here, and the answer is now another.
  const was = !without && !goal.below && usedBefore(goal);
  if (was && !isSameInstance(answer.i, was)) warn(`TS9054 0.5.0 used ${was.name}`);
  known.set(key, (known.get(key) ?? new Map()).set(arg, answer));
  return answer;
}
/** What 0.5.0 used for a goal, tag or no tag, or undefined if it found none or said "Ambiguous". First an instance for the
 * type itself, then one that covers it: a type that each value can pass to and from, so an enum of numbers and `number`,
 * but not a brand. Each time in the file, then the imported names, then the other exports. `summon` also looked in the
 * typeclass's package, which a derive didn't. */
function usedBefore({ tc, arg }) {
  if (deriving && (primitiveOf(arg) || checker.isArrayType(arg) || checker.isTupleType(arg))) return; // compared in place
  const all = [...instances, ...untagged, ...companionsOf(tc, arg)].filter((i) => i.tc === tc && !i.params.length && !i.isFunction && !(i.member && i.near === 4));
  const level = (i) => i.came ?? i.near;
  for (const own of [true, false]) {
    const fit = all.filter((i) => { const f = fits(i, arg); return f && f.isOwn === own && (own || isBoth(i.arg, arg)) && !(deriving && level(i) === 4); });
    if (!fit.length) continue;
    const nearest = fit.filter((i) => level(i) === Math.min(...fit.map(level)));
    return nearest.every((i) => i.origin === nearest[0].origin) ? nearest[0] : undefined;
  }
}
/** What a "no instance" message adds: the values of the right type that have no tag, or a misspelt one. */
function withoutTag({ tc, arg }) {
  const serves = (i) => { const f = fits(i, arg); return f && (f.isOwn || isBoth(i.arg, arg)); };
  const all = untagged.filter((i, n) => i.tc === tc && serves(i) && untagged.findIndex((o) => o.origin === i.origin) === n);
  return all.map((i) => ` | ${misspelt(i.origin) ? `@${misspelt(i.origin)}` : "no @impl"} on ${i.name}${i.home ? ` in ${i.home}` : ""}`).join("");
}
/** Whether the module that exports the instance declares the type too, so that an import of the type brings it. */
const isBeside = (i, arg) => [arg.aliasSymbol, arg.symbol].some((s) => s?.declarations?.some((d) => d.getSourceFile() === i.origin.getSourceFile()));
function find(goal, chain, warn) {
  const { tc, arg } = goal;
  searchHome(tc);
  const kept = isWave0 && deriving && usedBefore(goal);
  if (kept) return { i: kept, isOwn: true, name: kept.name, text: kept.name, scopes: [], isStd: packageOf(kept.origin) === packageOf(tc.declarations[0]), isNew: false };
  const found = [...instances, ...companionsOf(tc, arg)].filter((i) => i.tc === tc && !(isWave0 && i.isFunction) && !(i.near === 3 && (without === "all" || (without && !isBeside(i, arg))))).map((i) => fits(i, arg)).filter(Boolean);
  if (!found.length) {
    const { end } = aliasesOf(arg);
    if (end && instances.some((i) => i.tc === tc && i.arg.aliasSymbol === end)) fail(`${text(arg)} can't be followed to ${end.name}`, chain);
    return taken(goal, chain, warn) ?? fail("no instance", chain, withoutTag(goal));
  }
  const { i, bound, isOwn } = choose(found, chain);
  const isStd = packageOf(i.is?.origin ?? i.origin) === packageOf(tc.declarations[0]), inPlace = deriving && isStd && checker.isArrayType(arg);
  const args = i.needs.map((n) => resolve({ tc: n.tc, arg: bound.get(n.arg) ?? n.arg, below: !inPlace || goal.below }, chain, warn));
  // Nobody asked for it by name. A warning, if the answer would be another without what comes in that way. For one that
  // comes with the type, only if that other is for the type too: `eqColor` may quietly beat an `Eq<number>`.
  if (!without && i.near === 3) {
    const [before, had] = [known, steps];
    known = new Map(); without = isBeside(i, arg) ? "all" : "others";
    let other;
    try { other = find(goal, chain.slice(0, -1).concat(goal), () => {}); } catch (e) { if (!(e instanceof Failure)) throw e; }
    if (other && !isSameInstance(other.i, i) && (without === "others" || other.isOwn)) warn(`TS9053 ${i.name} is used, not ${other.name}`);
    known = before; without = undefined; steps = had;
  }
  return {
    i, isOwn, name: i.name, text: i.isFunction ? `${i.name}(${args.map((a) => a.text).join(", ")})` : i.name,
    scopes: [...(i.scope ? [i.scope] : []), ...args.flatMap((a) => a.scopes)],
    isStd: isStd && args.every((a) => a.isStd),
    isNew: (!isStd && i.near !== 3 && ignored(tc, arg)) || ((inPlace || TAKES_OBJECTS.has(tc.name)) && args.some((a) => a.isNew)),
  };
}

// ---- a derive. Each field's type is a goal. What nothing fits, at any depth, the derive takes apart: a primitive, a `| null`,
// a union of primitives, a tuple, and for Clone, Debug and Json an object.
const TAKES_OBJECTS = new Set(["Clone", "Debug", "Json"]); // on 0.5.0
let deriving = false;
/** Whether 0.5.0's derive handled a field of this type itself, whatever instance was in scope. */
const ignored = (tc, arg) => !!primitiveOf(arg) || checker.isArrayType(arg) || checker.isTupleType(arg) || tc.name === "Json" || tc.name === "Debug";
const isOfLib = (t) => t.symbol?.declarations?.some((d) => program.isSourceFileDefaultLibrary(d.getSourceFile()));
/** An object with fields of its own: not a class, a function, or a type of TypeScript's lib such as `Promise`. */
const isPlain = (t) => !!(t.flags & T.Object) && !(t.symbol?.flags & S.Class) && !isOfLib(t) && !checker.getSignaturesOfType(t, 0).length;
function taken(goal, chain, warn) {
  if (!deriving) return;
  const { tc, arg, below } = goal, done = (text, isStd, scopes = [], isNew = false) => ({ name: "the derive's own way", text, scopes, isStd, isNew });
  if (primitiveOf(arg)) return done("in place", true);
  let parts;
  if (arg.isUnion()) {
    parts = arg.types.filter((t) => !isNullish(t));
    if (!parts.every(primitiveOf)) parts = arg.types.some(isNullish) ? [checker.getNonNullableType(arg)] : undefined;
  } else if (checker.isTupleType(arg)) parts = checker.getTypeArguments(arg);
  else if (isWave0 && checker.isArrayType(arg)) parts = checker.getTypeArguments(arg);
  if (!parts && TAKES_OBJECTS.has(tc.name) && arg.flags & T.Object) {
    if (tc.name !== "Clone") return done("in place", true); // what these write for a class or a function is #312's
    if (checker.getSignaturesOfType(arg, 0).length) return;
    if (!isPlain(arg)) { warn(`${text(arg)} is copied by reference`); return done("in place", true); }
    // Its fields are looked at too. One that comes up again while it is, is a part of itself.
    known.set(tc, (known.get(tc) ?? new Map()).set(arg, done("in place", true)));
    const fields = checker.getPropertiesOfType(arg).map((q) => [q.name, resolve({ tc, arg: checker.getNonNullableType(checker.getTypeOfSymbol(q)), below }, chain, warn)]);
    const own = fields.filter(([, a]) => !a.isStd);
    return done(own.length ? `{ ${own.map(([name, a]) => `${name}: ${a.text}`).join(", ")} }` : "in place", !own.length, own.flatMap(([, a]) => a.scopes), own.some(([, a]) => a.isNew));
  }
  if (!parts) return;
  const all = parts.map((t) => resolve({ tc, arg: t, below }, chain, warn));
  const own = all.filter((a) => !a.isStd);
  return done(!own.length ? "in place" : all.length === 1 ? `${checker.isArrayType(arg) ? "each " : ""}${all[0].text}` : `[${all.map((a) => (a.isStd ? "in place" : a.text)).join(", ")}]`, !own.length, all.flatMap((a) => a.scopes), all.some((a) => a.isNew));
}
/** What each field of the derived type is compared with, or the error. A generic type's own parameters are in scope first. */
function fields(d, tc) {
  const symbol = checker.getSymbolAtLocation(d.name), { type, params } = paramsOf(symbol);
  const said = [], told = new Set(), warn = (w) => told.add(w);
  known = new Map(); deriving = true;
  const own = params.filter((_, i) => isUsed(symbol, i)).map((p) => ({ name: `${tc.name.toLowerCase()}${p.symbol.name}`, tc, arg: p, params: [], needs: [], near: 0, module: sf, origin: p.symbol.declarations[0], home: undefined }));
  instances.push(...own);
  const answers = new Map();
  try {
    for (const p of checker.getPropertiesOfType(type)) {
      // An optional field's goal is the type written for it, not the union that `?` makes of it.
      const written = p.flags & S.Optional && p.valueDeclaration?.type, t = checker.getTypeOfSymbol(p);
      const isOpen = written && some(written, (n) => ts.isIdentifier(n) && checker.getSymbolAtLocation(n)?.flags & S.TypeParameter && !params.some((q) => q.symbol === checker.getSymbolAtLocation(n)));
      const present = p.flags & S.Optional && t.isUnion() ? t.types.filter((u) => !(u.flags & T.Undefined)) : [t];
      const optional = written && !isOpen ? checker.getTypeFromTypeNode(written) : present.length === 1 ? present[0] : checker.getNonNullableType(t);
      const a = resolve({ tc, arg: optional }, [], warn);
      answers.set(p.name, a);
      said.push(`${p.name}: ${a.isStd && (primitiveOf(optional) || checker.isArrayType(optional) || checker.isTupleType(optional)) ? "in place" : a.text}`);
      const again = a.text.match(new RegExp(`\\b${symbol.name}\\.${tc.name}\\((.*?)\\)+`));
      if (again && again[1].replace(/^.*\(/, "") !== again[1]) throw new Failure(`${p.name} needs another ${symbol.name}.${tc.name} at each level`, [{ tc, arg: optional }]);
    }
    const changed = params.length ? [] : [...answers].filter(([, a]) => a.isNew).map(([name]) => name);
    if (changed.length) told.add(`TS9054 ${changed.join(", ")}`);
    return { text: [params.length ? `(${own.map((o) => o.name).join(", ")}) => ` : "", said.join(", ") || "nothing", ...[...told].map((w) => ` | ${w}`)].join(""), answers };
  } catch (e) { if (!(e instanceof Failure)) throw e; return { text: e.message, answers }; } finally { known = new Map(); deriving = false; instances.splice(instances.length - own.length); }
}

// ---- the goals
const goals = [];
some(sf, (n) => { if (ts.isInterfaceDeclaration(n) && n.name.text === "Goals") goals.push(...n.members); return false; });
for (const m of goals) { const a = applied(checker.getTypeFromTypeNode(m.type)); if (a) searchHome(a.tc); }
const scanned = calls, start = process.hrtime.bigint();
let wrong = 0, derived = 0;
function report(node, label, answer) {
  const want = sf.text.slice(node.end, sf.text.indexOf("\n", node.end)).split("// => ")[1]?.trim();
  const ok = want === undefined || want === answer;
  if (!ok) wrong++;
  console.log(ok ? "ok   " : "WRONG", label.padEnd(44), answer, ok ? "" : `\n      expected ${want}`);
}
for (const m of goals) {
  const warnings = [];
  let answer;
  known = new Map();
  try {
    const a = resolve(applied(checker.getTypeFromTypeNode(m.type)), [], (w) => warnings.push(w));
    const inner = a.scopes.filter((s) => !ts.isSourceFile(s)).sort((x, y) => y.pos - x.pos)[0];
    answer = a.text + (inner ? ` | in ${inner.parent.name.text}()` : "");
  } catch (e) { if (!(e instanceof Failure)) throw e; answer = e.message; }
  report(m, m.type.getText(), [answer, ...new Set(warnings)].join(" | "));
}
for (const d of sf.statements) if ((ts.isInterfaceDeclaration(d) || ts.isTypeAliasDeclaration(d) || ts.isClassDeclaration(d)) && tags(d, "derive").length && sf.text.slice(d.end, sf.text.indexOf("\n", d.end)).includes("=> ")) {
  derived++;
  const names = tags(d, "derive").flatMap((t) => ts.getTextOfJSDocComment(t.comment)?.match(/\w+/g) ?? []);
  const results = new Map(names.map((name) => [name, fields(d, typeclassAt(name, d))]));
  // Eq and Hash must agree: an Eq that isn't std's beside std's Hash is a warning.
  const [eq, hash] = [results.get("Eq")?.answers, results.get("Hash")?.answers];
  const apart = eq && hash ? [...eq].filter(([name, a]) => !a.isStd && hash.get(name)?.isStd).map(([name]) => name) : [];
  report(d, `@derive(${names.join(", ")}) ${d.name.text}`, [...results].map(([name, r]) => (names.length > 1 ? `${name} ${r.text}` : r.text)).join("; ") + (apart.length ? ` | TS9109 ${apart.join(", ")}` : ""));
}
const ms = (Number(process.hrtime.bigint() - start) / 1e6).toFixed(0);
console.log(`${goals.length} goals and ${derived} derived types, ${wrong} wrong, ${steps} steps; matching: ${ms} ms, ${calls - scanned} checker calls; reading instances: ${scanned} calls`);
process.exitCode = wrong ? 1 : 0;
