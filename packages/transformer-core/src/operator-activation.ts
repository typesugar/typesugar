/**
 * TS9804 "operator syntax not activated" hint (PEP-052 follow-up) — the
 * operator counterpart of `label-activation.ts`'s TS9224.
 *
 * PEP-052 made operator syntax opt-in per file: `a + b` only dispatches to a
 * typeclass's `@op +` method when the file imports that typeclass's `/ops`
 * marker module (or declares the typeclass). Without the import the operator
 * stays native, which on an object is almost always a bug (`a + b` on two
 * complex numbers is string concatenation), and typesugar said nothing.
 *
 * {@link findInactiveOperatorMatch} answers "would activating some typeclass
 * make this expression rewrite?" with the same machinery the rewrite itself
 * uses (`getOperatorCandidates`' per-typeclass lookup + `resolveInstance` +
 * the right-operand check), so the hint fires exactly when adding the named
 * import would change the output. It is only reached from the operator
 * rewrite in `rewriting.ts`, after the operand type has been resolved and
 * found to be non-primitive — no second scanner, no extra checker calls on
 * primitive arithmetic.
 *
 * Resolution shape (CLAUDE.md "Resolving things a macro just generated"):
 * instance lookup goes through `resolveInstance`, which reads the
 * pre-transform local scan PLUS `InstanceScanner.getSynthesized` — the LIVE,
 * same-pass side-table — so an instance a `@derive` generated earlier in this
 * pass is seen. The marker-module lookup below scans the program's source
 * files; that is a snapshot, which is safe here because marker modules are
 * hand-written files no macro synthesizes.
 */

import * as ts from "typescript";
import {
  findSyntaxMarkerSpecifiers,
  globalResolutionScope,
  importEdit,
  isInOptedOutScope,
  isSyntheticNode,
  resolveMarkerTypeclass,
  resolveModuleFileName,
  sameTypeclassRef,
  typeclassModuleOf,
  TS9804,
  type DiagnosticFix,
  type MacroContextImpl,
  type TypeclassRef,
} from "@typesugar/core";
import { getInactiveOperatorCandidates, resolveInstance } from "@typesugar/macros";

const PRIMITIVE_FLAGS =
  ts.TypeFlags.NumberLike |
  ts.TypeFlags.StringLike |
  ts.TypeFlags.BooleanLike |
  ts.TypeFlags.BigIntLike |
  ts.TypeFlags.EnumLike |
  ts.TypeFlags.ESSymbolLike |
  ts.TypeFlags.Null |
  ts.TypeFlags.Undefined |
  ts.TypeFlags.Void |
  ts.TypeFlags.Never |
  ts.TypeFlags.Any |
  ts.TypeFlags.Unknown;

/** Primitive, literal, `any`/`unknown`, or a union made only of those. */
function isPrimitiveLike(type: ts.Type): boolean {
  if (type.isUnion()) return type.types.every(isPrimitiveLike);
  return (type.flags & PRIMITIVE_FLAGS) !== 0;
}

/** The slice of the operator-rewrite state the hint needs. */
export interface InactiveOperatorQuery {
  operator: string;
  arity: "binary" | "unary";
  /** Typeclasses already activated (or declared) in this file — already tried. */
  activated: Iterable<TypeclassRef>;
  /** The (left) operand's type; the rewrite resolves instances from it. */
  operandType: ts.Type;
  /** Binary only: the right operand's type, for the same check the rewrite does. */
  rightType?: ts.Type;
}

/**
 * Cheap pre-check, before any checker call: is there any non-activated
 * typeclass that maps this operator, in a file/line not opted out of
 * operators? Uses only the program's cached typeclass index.
 */
export function mayNeedOperatorActivationHint(
  ctx: MacroContextImpl,
  node: ts.Node,
  operator: string,
  arity: "binary" | "unary",
  activated: Iterable<TypeclassRef>
): boolean {
  if (getInactiveOperatorCandidates(ctx.program, activated, operator, arity).length === 0) {
    return false;
  }
  return !isInOptedOutScope(ctx.sourceFile, node, globalResolutionScope, "operators");
}

/**
 * The non-activated typeclass whose operator mapping WOULD rewrite this
 * expression if the file activated it, or `undefined`. Mirrors the rewrite's
 * own checks: an instance for the operand type must resolve from scope, and
 * for a method whose right parameter is the type parameter, the right operand
 * must be assignable to the instance type.
 */
export function findInactiveOperatorMatch(
  ctx: MacroContextImpl,
  query: InactiveOperatorQuery
): { typeclass: TypeclassRef; method: string } | undefined {
  // Only now, with the operand known to be non-primitive, look up instances.
  if (isPrimitiveLike(query.operandType)) return undefined;
  const candidates = getInactiveOperatorCandidates(
    ctx.program,
    query.activated,
    query.operator,
    query.arity
  );
  for (const candidate of candidates) {
    const result = resolveInstance(ctx, candidate.typeclass, query.operandType);
    if (!result) continue;
    if (candidate.rightOperandIsSelf && query.rightType) {
      const instanceType = result.kind === "resolved" ? result.forType : query.operandType;
      if (!ctx.typeChecker.isTypeAssignableTo(query.rightType, instanceType)) continue;
    }
    return { typeclass: candidate.typeclass, method: candidate.method };
  }
  return undefined;
}

// Marker modules declared in the program, per typeclass declaration — memoized per program.
const markerFileCache = new WeakMap<ts.Program, Map<ts.Symbol, string | undefined>>();

/**
 * A program source file carrying a `@syntax-operators <TC>` marker whose
 * `<TC>` resolves, in that module, to `typeclass`'s declaration (PEP-060
 * item 13): another module's typeclass of the same name is not it.
 */
function findOperatorMarkerFile(program: ts.Program, typeclass: ts.Symbol): string | undefined {
  let byTc = markerFileCache.get(program);
  if (!byTc) {
    byTc = new Map();
    markerFileCache.set(program, byTc);
  }
  if (byTc.has(typeclass)) return byTc.get(typeclass);
  const checker = program.getTypeChecker();
  let found: string | undefined;
  for (const sf of program.getSourceFiles()) {
    if (program.isSourceFileDefaultLibrary(sf) || !sf.text.includes("@syntax-operators")) continue;
    const moduleSymbol = checker.getSymbolAtLocation(sf);
    if (!moduleSymbol) continue;
    const hit = sf.statements.some((stmt) =>
      ts.getJSDocTags(stmt).some((tag) => {
        if (tag.tagName.text !== "syntax-operators") return false;
        const text =
          typeof tag.comment === "string" ? tag.comment : ts.getTextOfJSDocComment(tag.comment);
        const name = text?.trim();
        if (!name) return false;
        try {
          return resolveMarkerTypeclass(checker, moduleSymbol, stmt, name)?.symbol === typeclass;
        } catch {
          return false; // hint only: an unresolvable marker names nothing
        }
      })
    );
    if (hit) {
      found = sf.fileName;
      break;
    }
  }
  byTc.set(typeclass, found);
  return found;
}

/**
 * The import specifier that activates `typeclass`'s operator syntax, if one
 * can be named exactly: a provider-registered marker specifier for its
 * `(module, name)` first (std registers `@typesugar/std/syntax/<tc>/ops`),
 * else a marker module in this project that activates its declaration, as a
 * path relative to the using file. A marker inside `node_modules` has no
 * reliably derivable public specifier, so it yields `undefined` and the hint
 * names the marker tag instead.
 */
export function operatorActivationSpecifier(
  ctx: MacroContextImpl,
  typeclass: TypeclassRef
): string | undefined {
  const module =
    typeclass.module ?? (typeclass.symbol ? typeclassModuleOf(typeclass.symbol) : undefined);
  if (module) {
    const registered = findSyntaxMarkerSpecifiers("operators", { module, name: typeclass.name });
    if (registered.length > 0) return registered[0];
  }
  const markerFile = typeclass.symbol
    ? findOperatorMarkerFile(ctx.program, typeclass.symbol)
    : undefined;
  if (!markerFile || /[\\/]node_modules[\\/]/.test(markerFile)) return undefined;
  const fromDir = ctx.sourceFile.fileName.replace(/\\/g, "/").replace(/\/[^/]*$/, "");
  const target = markerFile.replace(/\\/g, "/").replace(/(\.d)?\.[cm]?[jt]sx?$/, "");
  let rel = relativePath(fromDir, target);
  if (!rel.startsWith(".")) rel = `./${rel}`;
  return rel;
}

/** POSIX `path.relative` over `/`-normalized paths, kept free of `node:path`. */
function relativePath(fromDir: string, to: string): string {
  const a = fromDir.split("/").filter(Boolean);
  const b = to.split("/").filter(Boolean);
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  const up = a.slice(i).map(() => "..");
  return [...up, ...b.slice(i)].join("/") || ".";
}

/** Emit TS9804 at `anchor` (the operator token, or the unary expression). */
export function emitOperatorSyntaxNotActivatedHint(
  ctx: MacroContextImpl,
  anchor: ts.Node,
  operator: string,
  typeName: string,
  match: { typeclass: TypeclassRef; method: string }
): void {
  const specifier = operatorActivationSpecifier(ctx, match.typeclass);
  const tc = match.typeclass.name;
  const activate = specifier
    ? `Add \`import "${specifier}";\` to rewrite it to ${tc}.${match.method}(...). Without it the operator stays native JavaScript.`
    : `Import a module carrying a \`@syntax-operators ${tc}\` marker to rewrite it to ${tc}.${match.method}(...). Without it the operator stays native JavaScript.`;
  ctx
    .diagnostic(TS9804)
    .at(anchor)
    .withArgs({ operator, type: typeName, typeclass: tc, method: match.method })
    .help(activate + identityAlternative(operator))
    .fix(specifier ? operatorActivationFix(ctx, specifier, operator, match.typeclass) : undefined)
    .emit();
}

/** The operators TypeScript rejects on two objects. */
const ARITHMETIC: ReadonlySet<string> = new Set(["+", "-", "*", "/", "%", "**"]);

/**
 * The import that activates the operator. Safe only for arithmetic, which
 * TypeScript itself rejects on such operands: `===` may be meant as identity,
 * and `<` compares a `Date` natively, so for those a person decides. The
 * import is for the whole file, so nor may another operator there have a
 * meaning of its own that it would change.
 */
function operatorActivationFix(
  ctx: MacroContextImpl,
  specifier: string,
  operator: string,
  typeclass: TypeclassRef
): DiagnosticFix | undefined {
  if (!resolveModuleFileName(ctx.program, specifier, ctx.sourceFile)) return undefined;
  const edit = importEdit(ctx.sourceFile, specifier, []);
  return (
    edit && {
      id: "activate-operator-syntax",
      description: `Add import "${specifier}"`,
      preferred: true,
      safe: ARITHMETIC.has(operator) && !hasNativeOperatorUse(ctx, typeclass),
      edits: [edit],
    }
  );
}

const isAssignment = (kind: ts.SyntaxKind): boolean =>
  kind >= ts.SyntaxKind.FirstAssignment && kind <= ts.SyntaxKind.LastAssignment;

/**
 * Does the file use an operator of `typeclass` on an object where TypeScript
 * accepts it as it is: a string added to one, a comparison, a unary minus?
 * An operand whose type says nothing (`any`, `unknown`, an unconstrained type
 * parameter) may be such an object.
 */
function hasNativeOperatorUse(ctx: MacroContextImpl, typeclass: TypeclassRef): boolean {
  const checker = ctx.typeChecker;
  const mapped = (op: string, arity: "binary" | "unary"): boolean =>
    getInactiveOperatorCandidates(ctx.program, [], op, arity).some((c) =>
      sameTypeclassRef(c.typeclass, typeclass)
    );
  const isObject = (e: ts.Expression): boolean => !isPrimitiveLike(checker.getTypeAtLocation(e));
  const isString = (e: ts.Expression): boolean =>
    (checker.getBaseTypeOfLiteralType(checker.getTypeAtLocation(e)).flags &
      ts.TypeFlags.StringLike) !==
    0;
  const isUnknown = (e: ts.Expression): boolean => {
    let type: ts.Type | undefined = checker.getTypeAtLocation(e);
    if (type.flags & ts.TypeFlags.TypeParameter) type = checker.getBaseConstraintOfType(type);
    return !type || (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0;
  };
  let found = false;
  const visit = (n: ts.Node): void => {
    if (found || isSyntheticNode(n)) return;
    if (ts.isBinaryExpression(n)) {
      // `a += b` adds as `a + b` does.
      const token = ts.tokenToString(n.operatorToken.kind) ?? "";
      const op = isAssignment(n.operatorToken.kind) ? token.slice(0, -1) : token;
      if (op && mapped(op, "binary") && (isUnknown(n.left) || isUnknown(n.right))) {
        found = true;
      } else if (op === "+" && mapped(op, "binary")) {
        found = (isString(n.left) && isObject(n.right)) || (isObject(n.left) && isString(n.right));
      } else if (!ARITHMETIC.has(op) && mapped(op, "binary")) {
        found = isObject(n.left) && isObject(n.right);
      }
    } else if (ts.isPrefixUnaryExpression(n) && mapped(ts.tokenToString(n.operator)!, "unary")) {
      found = isObject(n.operand) || isUnknown(n.operand);
    }
    ts.forEachChild(n, visit);
  };
  visit(ctx.sourceFile);
  return found;
}

/**
 * For the equality operators only: how to say "reference identity" in a way
 * that survives activation. `Object.is` is a call, so no operator rewrite
 * ever touches it.
 */
function identityAlternative(operator: string): string {
  switch (operator) {
    case "===":
    case "==":
      return " If reference equality is intended, use `Object.is(a, b)`, which is never rewritten.";
    case "!==":
    case "!=":
      return " If reference inequality is intended, use `!Object.is(a, b)`, which is never rewritten.";
    default:
      return "";
  }
}
