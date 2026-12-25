/**
 * A refined value comes from a check, or says that it doesn't (PEP-069 D5,
 * BUILD-TIME ONLY).
 *
 * The contracts prover removes a check on `x: Positive` because `x` is
 * positive. That is only as good as the ways to make a `Positive`. The checked
 * ones are a refinement's `refine`, `from`, `safe` and `is`. TypeScript has
 * others that check nothing, and this reports them, over every expression of
 * a file:
 *
 * - a cast to a refined type, of a value whose own type doesn't say that it is;
 * - a write to a refined variable or property through a cast (`(p as number) = -5`);
 * - `any` where a refined type is expected;
 * - `++`/`--` on a refined variable (the result is an unchecked number, which
 *   TypeScript lets through);
 * - a copy of a frozen value that has its type and is not frozen:
 *   `structuredClone(v)`, `Object.assign({}, v)`, and `{ ...v }` where the type of
 *   `v` is a type parameter.
 *
 * `unsafeRefine<T>(value)`, or `unsafeFrozenRefine<T>(value)` for a frozen type,
 * is the way to do it on purpose. Their uses, and the places that define a
 * refinement, are recorded for `typesugar check --contracts-report`.
 *
 * What it can't see is listed in the contracts guide, "What a removed check
 * trusts".
 *
 * Types are read through the checker, on the source as written; nothing here
 * depends on what a macro generates.
 */

import * as ts from "typescript";
import {
  declaredOnceAt,
  declaringFileOf,
  declaringFiles,
  declaresGlobals,
  excludesRefined,
  ImportedUses,
  isErrorType,
  isFrozenType,
  isSyntheticNode,
  keepFor,
  packageNameOfFile,
  recordUncheckedRoute,
  refinedBrandOf,
  type MacroContext,
  getOrCreateWeak,
} from "@typesugar/core";

const TYPE_SYSTEM = "@typesugar/type-system";

// ---------------------------------------------------------------------------
// Which files can hold a refined value
// ---------------------------------------------------------------------------

/** Program → the files that reach a declaration of the brand (undefined: none, or all). */
const reaching = new WeakMap<ts.Program, ReadonlySet<ts.SourceFile> | "all" | "none">();

/**
 * Can `file` have a refined value in it: does it reach, through any chain of
 * imports, a file that declares the brand? It need not name a refined type
 * itself (`f(JSON.parse(s))`, where `f` takes one). A declaration that reaches
 * one through a global scope can be used anywhere, so then every file can.
 */
function canHoldRefined(program: ts.Program, file: ts.SourceFile): boolean {
  let files = reaching.get(program);
  if (files === undefined) reaching.set(program, (files = filesReachingBrand(program)));
  return files === "all" || (files !== "none" && files.has(file));
}

function filesReachingBrand(program: ts.Program): ReadonlySet<ts.SourceFile> | "all" | "none" {
  const all = program.getSourceFiles();
  const found = new Set(all.filter((f) => f.text.includes("__refined__")));
  if (found.size === 0) return "none";

  const importers = new Map<ts.SourceFile, ts.SourceFile[]>();
  const reaches = (from: ts.SourceFile, to: ts.SourceFile): void => {
    const list = importers.get(to);
    if (list) list.push(from);
    else importers.set(to, [from]);
  };
  // Scripts, by the modules they declare. One with a `*` can be any.
  const declaring = new Map<string, ts.SourceFile[]>();
  for (const file of all) {
    for (const name of modulesDeclaredIn(file)) {
      const key = name.includes("*") ? "*" : name;
      declaring.set(key, [...(declaring.get(key) ?? []), file]);
    }
  }
  for (const file of all) {
    const { imports = [], moduleAugmentations = [] } = collected(file);
    // The file that a name leads to, and a `declare module "x"` that it can mean: TypeScript takes
    // that one if there are both.
    const named = (name: ts.StringLiteralLike): ts.SourceFile[] =>
      [moduleFile(program, file, name), declaring.get(name.text), declaring.get("*")]
        .flat()
        .filter((f) => f !== undefined);
    for (const specifier of imports) for (const target of named(specifier)) reaches(file, target);
    // What a file adds to a module, all who import that have.
    for (const name of moduleAugmentations) {
      if (ts.isStringLiteral(name)) for (const target of named(name)) reaches(target, file);
    }
  }
  const queue = [...found];
  while (queue.length > 0) {
    for (const importer of importers.get(queue.pop()!) ?? []) {
      if (!found.has(importer)) {
        found.add(importer);
        queue.push(importer);
      }
    }
  }
  return [...found].some(declaresGlobals) ? "all" : found;
}

/**
 * What TypeScript collected from a file to make the program: the specifiers of its imports,
 * re-exports, `import(...)` types and calls, the names in the `declare module` and `declare
 * global` of a module, and the modules that a script declares. Its statements may not be parsed
 * yet (PEP-072).
 */
const collected = (file: ts.SourceFile) =>
  file as {
    readonly imports?: readonly ts.StringLiteralLike[];
    readonly moduleAugmentations?: readonly (ts.StringLiteral | ts.Identifier)[];
    readonly ambientModuleNames?: readonly string[];
  };

/** The names of the modules that a script declares. TypeScript only collects a declaration file's. */
function modulesDeclaredIn(file: ts.SourceFile): readonly string[] {
  if (file.isDeclarationFile) return collected(file).ambientModuleNames ?? [];
  if (ts.isExternalModule(file)) return []; // There it adds to a module.
  return file.statements.flatMap((s) =>
    ts.isModuleDeclaration(s) && ts.isStringLiteral(s.name) ? s.name.text : []
  );
}

/** The file that the program resolved `specifier` to. */
function moduleFile(
  program: ts.Program,
  file: ts.SourceFile,
  specifier: ts.StringLiteralLike
): ts.SourceFile | undefined {
  // One that TypeScript added (`react/jsx-runtime`) isn't in the text, and has no refined values.
  if (isSyntheticNode(specifier)) return undefined;
  const { getResolvedModuleFromModuleSpecifier: resolve } = program as unknown as {
    getResolvedModuleFromModuleSpecifier(
      specifier: ts.StringLiteralLike,
      file: ts.SourceFile
    ): ts.ResolvedModuleWithFailedLookupLocations | undefined;
  };
  const found = resolve(specifier, file)?.resolvedModule;
  const target = found && program.getSourceFile(found.resolvedFileName);
  // Of a package that is installed twice, TypeScript reads one copy, and has only its imports.
  const { redirectInfo } = (target ?? {}) as { redirectInfo?: { redirectTarget: ts.SourceFile } };
  return redirectInfo?.redirectTarget ?? target;
}

/**
 * Is `file` the module that declares the brand? It defines `unsafeRefine` and
 * the checked constructors, and its casts are how they work.
 */
function declaresBrand(file: ts.SourceFile): boolean {
  return (
    packageNameOfFile(file.fileName) === TYPE_SYSTEM &&
    file.statements.some(
      (s) =>
        ts.isVariableStatement(s) &&
        s.declarationList.declarations.some(
          (d) => ts.isIdentifier(d.name) && d.name.text === "__refined__"
        )
    )
  );
}

// ---------------------------------------------------------------------------
// Does a type hold a refined one
// ---------------------------------------------------------------------------

const isAny = (type: ts.Type): boolean =>
  // The type of a name TypeScript could not resolve is reported as that.
  (type.flags & ts.TypeFlags.Any) !== 0 && !isErrorType(type);

/** A value inside another: an array element, a tuple member or a property. */
interface Part {
  readonly type: ts.Type;
  /** The property it is; undefined for an element or a promised value. */
  readonly property?: string;
  /** The types the same part of another type may have; none if it has no such part. */
  of(other: ts.Type): readonly ts.Type[];
}

class RefinedTypes {
  /** By how many levels were looked at, then by type. */
  private readonly held: Map<ts.Type, ts.Type | undefined>[] = [];
  private readonly holdsAny = new Map<ts.Type, boolean>();

  constructor(
    private readonly program: ts.Program,
    private readonly checker = program.getTypeChecker()
  ) {}

  /**
   * The refined type that `type` is, or holds as an array element, tuple
   * member, property or promised value, `levels` deep; members of a union are
   * looked through.
   */
  heldBy(type: ts.Type, levels = 1): ts.Type | undefined {
    const known = (this.held[levels] ??= new Map());
    if (!known.has(type)) {
      let held: ts.Type | undefined;
      const find = () =>
        (held =
          this.oneOf(type) ??
          (levels > 0 && !this.isOnlyLibrary(type)
            ? type.isUnion()
              ? firstOf(type.types, (member) => this.heldBy(member, levels))
              : firstOf(this.partsOf(type), (part) => this.heldBy(part.type, levels - 1))
            : undefined));
      const isSome = this.saidOnceOf(type, `holds a refined type ${levels} deep`, () => !!find());
      known.set(type, isSome ? (held ?? find()) : undefined);
    }
    return known.get(type);
  }

  /** The frozen type that `type` is, or holds up to `levels` deep. */
  frozenIn(type: ts.Type, levels = LEVELS_OF_ANY): ts.Type | undefined {
    const itself = membersOf(type).find((member) =>
      // `T extends Interval | Bounds`, `T & { hi: number }`: ask what `T` is bound to.
      membersOf(this.checker.getBaseConstraintOfType(member) ?? member).some(isFrozenType)
    );
    if (itself || levels === 0 || this.isOnlyLibrary(type)) return itself;
    return firstOf(this.partsOf(type), (part) => this.frozenIn(part.type, levels - 1));
  }

  /**
   * `find()`, or what it said before an edit that the file declaring `type` can't see: for a type
   * with one declaration, and nothing filled in, which says all there is to know.
   */
  private saidOnceOf(type: ts.Type, what: string, find: () => boolean): boolean {
    const isDeclared = !type.aliasSymbol && type.isClassOrInterface() && !type.typeParameters;
    const declared = isDeclared ? declaredOnceAt(type.symbol) : undefined;
    if (!declared) return find();
    const { file, place } = declared;
    return keepFor(this.program)(`${what}: the type at ${place}`, file.fileName, find);
  }

  /** Is `type` one the standard library declares, with nothing filled in (`Date`, `HTMLElement`)? */
  private isOnlyLibrary(type: ts.Type): boolean {
    const files = type.symbol ? declaringFiles(type.symbol) : [];
    return (
      files.length > 0 &&
      !type.aliasSymbol &&
      files.every((f) => this.program.isSourceFileDefaultLibrary(f)) &&
      type.isClassOrInterface() &&
      !type.typeParameters
    );
  }

  /**
   * Would `any` reach a refined type if a value of type `from` were used as
   * `to`? The refined type it would reach. The properties in `written` don't
   * count: something else gives their value.
   */
  reachedByAny(from: ts.Type, to: ts.Type, written?: ReadonlySet<string>): ts.Type | undefined {
    if (isAny(from) && !written) return this.heldBy(to, LEVELS_OF_ANY);
    if (from.isUnion()) {
      return firstOf(from.types, (member) => this.reachedByAny(member, to, written));
    }
    if (!this.heldBy(to, LEVELS_OF_ANY)) return undefined;
    return firstOf(this.partsOf(to), (part) => {
      if (part.property !== undefined && written?.has(part.property)) return undefined;
      const refined = this.heldBy(part.type, LEVELS_OF_ANY - 1);
      return refined && (isAny(from) || part.of(from).flatMap(membersOf).some(isAny))
        ? refined
        : undefined;
    });
  }

  /** The types property `name` may have in a value of `type`. */
  propertyIn(type: ts.Type, name: string): readonly ts.Type[] {
    return [...this.partsOf(type)].filter((p) => p.property === name).map((p) => p.type);
  }

  /**
   * The refined type a cast from `from` to `to` claims and `from` does not
   * already say; undefined when it says all of them. Compared part by part, so
   * a cast that is about something else is no claim: `(shape as Circle).radius`,
   * where the only `radius` in `Shape` is the refined one of its `Circle`. Every
   * member of a union counts: nothing says that the value's tag was tested, and
   * where it was, TypeScript has left the others out.
   */
  claimedByCast(from: ts.Type, to: ts.Type): ts.Type | undefined {
    const { checker } = this;
    if (isAny(from)) return this.heldBy(to, LEVELS_OF_ANY);
    if (!this.heldBy(to) || checker.isTypeAssignableTo(from, to)) return undefined;
    // `x as Positive`, from `Positive | undefined`, is `x!`.
    const sources = membersOf(checker.getNonNullableType(from));
    return firstOf(membersOf(to), (target) => {
      const itself = this.oneOf(target);
      if (itself) {
        return sources.every((s) => checker.isTypeAssignableTo(s, to)) ? undefined : itself;
      }
      return firstOf(this.partsOf(target), (part) => {
        const refined = this.oneOf(part.type);
        if (!refined) return undefined;
        // `xs.filter(Boolean) as Positive[]` is `!` for each element. A
        // property that may be missing is not the same: `{} as Config`.
        const had = sources
          .flatMap((source) => part.of(source))
          .map((t) => (part.property === undefined ? this.withoutNullish(t) : t));
        return had.length > 0 && had.every((t) => checker.isTypeAssignableTo(t, part.type))
          ? undefined
          : refined;
      });
    });
  }

  /** `type` without null and undefined, unless it is nothing else. */
  private withoutNullish(type: ts.Type): ts.Type {
    const rest = this.checker.getNonNullableType(type);
    return rest.flags & ts.TypeFlags.Never ? type : rest;
  }

  /** What `for…of` or `for await` reads from a value of `type`, or indexing by number. */
  elementOf(type: ts.Type): ts.Type | undefined {
    const { checker } = this;
    if (isAny(type)) return type;
    // `getIndexTypeOfType` looks in the same list, which `partsOf` reads anyway.
    const byNumber = checker
      .getIndexInfosOfType(type)
      .find(({ keyType }) => keyType.flags & ts.TypeFlags.Number);
    if (byNumber) return byNumber.type;
    // [Symbol.iterator](): Iterator<T>, IterableIterator<T>, ArrayIterator<T>, ...
    // [Symbol.asyncIterator](): AsyncIterator<T>, AsyncGenerator<T>, ...
    const iterate = checker
      .getPropertiesOfType(type)
      .find((p) => /^__@(asyncI|i)terator(@|$)/.test(String(p.escapedName)));
    const iterator =
      iterate && checker.getTypeOfSymbol(iterate).getCallSignatures()[0]?.getReturnType();
    return iterator && (iterator as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference
      ? checker.getTypeArguments(iterator as ts.TypeReference)[0]
      : undefined;
  }

  /**
   * Is `type` any, or something that holds one? Asked of every expression
   * before its contextual type, which costs more: most stop here.
   */
  mayHoldAny(type: ts.Type): boolean {
    let holds = this.holdsAny.get(type);
    if (holds === undefined) {
      const find = () =>
        isAny(type) ||
        firstOf(this.partsOf(type), (part) => membersOf(part.type).some(isAny) || undefined) ===
          true;
      holds = type.isUnion()
        ? type.types.some((member) => this.mayHoldAny(member))
        : this.saidOnceOf(type, "may hold any", find);
      this.holdsAny.set(type, holds);
    }
    return holds;
  }

  /**
   * `type` itself, or the member of a union, or a type parameter's bound, that
   * is refined, or frozen: that is a claim about the value too.
   */
  private oneOf(type: ts.Type): ts.Type | undefined {
    const isRefined = (t: ts.Type) =>
      this.saidOnceOf(t, "is refined", () => refinedBrandOf(t) !== undefined || isFrozenType(t));
    return firstOf(membersOf(type), (member) => {
      if (isRefined(member)) return member;
      if (!(member.flags & BOUNDED)) return undefined;
      const bound = this.checker.getBaseConstraintOfType(member);
      return bound && bound !== member && membersOf(bound).some(isRefined) ? member : undefined;
    });
  }

  /** The types of a tuple's elements; a rest element gives the type of each. */
  private membersOfTuple(tuple: ts.Type): readonly ts.Type[] {
    const { elementFlags } = (tuple as ts.TupleTypeReference).target;
    return this.checker
      .getTypeArguments(tuple as ts.TypeReference)
      .map((type, i) =>
        elementFlags[i] & ts.ElementFlags.Variadic ? (this.elementOf(type) ?? type) : type
      );
  }

  /** What may be at `index` of a tuple: from its first rest element on, any of the later ones. */
  private tupleAt(tuple: ts.Type, index: number): readonly ts.Type[] {
    const { fixedLength } = (tuple as ts.TupleTypeReference).target;
    return index < fixedLength
      ? listOf(this.membersOfTuple(tuple)[index])
      : this.tupleFrom(tuple, index);
  }

  /** What may be at `index` of a tuple or after it. */
  private tupleFrom(tuple: ts.Type, index: number): readonly ts.Type[] {
    const { fixedLength } = (tuple as ts.TupleTypeReference).target;
    return this.membersOfTuple(tuple).slice(Math.min(index, fixedLength));
  }

  /** Has an object type a `then`? Its properties are asked for anyway, so this costs no other question. */
  private mayBeAwaited(type: ts.Type): boolean {
    return (
      (type.flags & ts.TypeFlags.Intersection) !== 0 || // `T & { … }` is awaited as an `Awaited<…>`
      this.checker.getPropertiesOfType(type).some((p) => p.name === "then")
    );
  }

  private *partsOf(type: ts.Type): Iterable<Part> {
    const { checker } = this;
    for (const member of membersOf(type)) {
      const target =
        member.flags & BOUNDED ? (checker.getBaseConstraintOfType(member) ?? member) : member;
      if (!(target.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection))) continue;
      const element = (other: ts.Type): readonly ts.Type[] => listOf(this.elementOf(other));
      if (checker.isTupleType(target)) {
        const { fixedLength } = (target as ts.TupleTypeReference).target;
        for (const [i, type] of this.membersOfTuple(target).entries()) {
          yield {
            type,
            of: (other) =>
              !checker.isTupleType(other)
                ? element(other)
                : i < fixedLength
                  ? this.tupleAt(other, i)
                  : this.tupleFrom(other, fixedLength),
          };
        }
        continue;
      }
      // A function is not data that `any` came in with.
      if (target.getCallSignatures().length > 0) continue;
      const isArray = checker.isArrayType(target);
      const awaited = !isArray && this.mayBeAwaited(target) && checker.getAwaitedType(target);
      if (awaited && awaited !== target) {
        yield { type: awaited, of: (other) => listOf(checker.getAwaitedType(other)) };
        continue;
      }
      // An array, a `Set`, an `Iterable`, an `ArrayLike`.
      const elements = this.elementOf(target);
      if (elements) yield { type: elements, of: element };
      if (isArray) continue;
      for (const { keyType, type } of checker.getIndexInfosOfType(target)) {
        if (keyType.flags & ts.TypeFlags.Number) continue; // an element, above
        yield {
          type,
          of: (other) => {
            // By the same keys, by more, or by some of them: `Record<`d-${string}`, T>`.
            const all = checker
              .getIndexInfosOfType(other)
              .filter(
                (info) =>
                  checker.isTypeAssignableTo(keyType, info.keyType) ||
                  checker.isTypeAssignableTo(info.keyType, keyType)
              )
              .map((info) => info.type);
            return all.length > 0
              ? all
              : other.getProperties().map((p) => checker.getTypeOfSymbol(p));
          },
        };
      }
      for (const property of checker.getPropertiesOfType(target)) {
        if (property.flags & ts.SymbolFlags.Method) continue;
        yield {
          type: checker.getTypeOfSymbol(property),
          property: property.name,
          of: (other) => {
            const same = other.getProperty(property.name);
            return listOf(
              same
                ? checker.getTypeOfSymbol(same)
                : checker.getIndexTypeOfType(other, ts.IndexKind.String)
            );
          },
        };
      }
    }
  }
}

/**
 * How deep a refined type is looked for in what an `any` is used as: rows in a
 * page of parsed JSON (`{ items: Row[] }`) are three deep.
 */
const LEVELS_OF_ANY = 3;

/** Types with a bound to ask about instead. */
const BOUNDED = ts.TypeFlags.TypeParameter | ts.TypeFlags.IndexedAccess;

const membersOf = (type: ts.Type): readonly ts.Type[] => (type.isUnion() ? type.types : [type]);

const listOf = <T>(item: T | undefined): readonly T[] => (item === undefined ? [] : [item]);

function firstOf<A, B>(items: Iterable<A>, f: (item: A) => B | undefined): B | undefined {
  for (const item of items) {
    const found = f(item);
    if (found !== undefined) return found;
  }
  return undefined;
}

const typesOf = new WeakMap<ts.Program, RefinedTypes>();

function refinedTypes(program: ts.Program): RefinedTypes {
  let types = typesOf.get(program);
  if (!types) typesOf.set(program, (types = new RefinedTypes(program)));
  return types;
}

// ---------------------------------------------------------------------------
// The check
// ---------------------------------------------------------------------------

const HOW =
  "Use the refinement's .refine() (throws), .from() or .safe(), or test the value with .is(). " +
  "If you know that it holds, say so with unsafeRefine<T>(value), or unsafeFrozenRefine<T>(value) " +
  `for a frozen type, from "${TYPE_SYSTEM}", which --contracts-report lists.`;

/** What to do instead of taking a value for `held`. */
const insteadOf = (held: ts.Type): string =>
  isOnlyFrozen(held) ? `Use freeze(value) from "${TYPE_SYSTEM}".` : HOW;

const isOnlyFrozen = (type: ts.Type): boolean => isFrozenType(type) && !refinedBrandOf(type);

/** Report every unchecked way into a refined type in `ctx.sourceFile`. */
export function checkRefinedRoutes(ctx: MacroContext): void {
  const { program, sourceFile, typeChecker: checker } = ctx;
  if (!canHoldRefined(program, sourceFile) || declaresBrand(sourceFile)) return;
  const types = refinedTypes(program);
  const uses = new ImportedUses(checker, sourceFile, TYPE_SYSTEM, RECORDED);

  const nameOf = (type: ts.Type, held: ts.Type): string => {
    const name = checker.typeToString(type, sourceFile);
    return type === held || type.isUnion()
      ? name
      : `${name} (which holds ${checker.typeToString(held, sourceFile)})`;
  };

  const refinedType = (type: ts.Type, held: ts.Type): string =>
    `the ${isOnlyFrozen(held) ? "frozen" : "refined"} type ${nameOf(type, held)}`;

  const reported = new Set<ts.Node>();
  const reportAny = (node: ts.Expression, expected: ts.Type, held: ts.Type): void => {
    if (reported.has(node)) return;
    reported.add(node);
    ctx.reportError(
      node,
      `This has type any, or holds one, and is used as ${refinedType(expected, held)}, ` +
        `so nothing checks the value. The contracts prover removes checks on the strength of that ` +
        `type. ${insteadOf(held)}`
    );
  };

  /** A value that TypeScript does not compare with the refined type, because of an `any` beside it. */
  const reportUnchecked = (node: ts.Expression, expected: ts.Type, held: ts.Type): void => {
    if (reported.has(node)) return;
    reported.add(node);
    ctx.reportError(
      node,
      `This is used as ${refinedType(expected, held)}, and nothing checks that it is one: ` +
        `the any beside it keeps TypeScript from comparing them. The contracts prover removes ` +
        `checks on the strength of that type. ${insteadOf(held)}`
    );
  };

  /** Report `value` if it goes, unseen by TypeScript, where one of `wanted` is expected. */
  const unseen = (value: ts.Expression, wanted: readonly ts.Type[]): void =>
    unseenType(value, checker.getTypeAtLocation(value), wanted);

  /** The same for a value of `type` that comes with `value`: a property of what is spread. */
  const unseenType = (value: ts.Expression, type: ts.Type, wanted: readonly ts.Type[]): void => {
    if (isAny(type) || wanted.some((w) => checker.isTypeAssignableTo(type, w))) return;
    for (const w of wanted) {
      const held = types.heldBy(w);
      if (held) return reportUnchecked(value, w, held);
    }
  };

  /** `value` goes where one of `wanted` is expected, and an `any` keeps TypeScript from comparing them. */
  const placed = (value: ts.Expression, wanted: readonly ts.Type[]): void => {
    if (wanted.length === 1) flows(value, wanted[0]);
    unseen(value, wanted);
  };

  /**
   * `parts` make an object used as `wanted`. What comes later wins, so an `any`
   * spread before `level: Positive.refine(raw.level)` says nothing of `level`.
   */
  const spreadInto = (
    parts: readonly ObjectPart[],
    wanted: ts.Type,
    // An object whose own type is any: TypeScript compares none of it.
    isAnyObject = parts.some((p) => p.spread && isAny(checker.getTypeAtLocation(p.spread)))
  ): void => {
    const written = new Set<string>();
    for (const { spread, name, value } of [...parts].reverse()) {
      if (spread) {
        const type = checker.getTypeAtLocation(spread);
        const held =
          // Not a question of properties: whatever is written, the object is not frozen.
          (isAny(type) && types.frozenIn(wanted, 0)) ||
          (types.mayHoldAny(type) && types.reachedByAny(type, wanted, written));
        if (held) reportAny(spread, wanted, held);
        for (const p of checker.getPropertiesOfType(type)) {
          if (isAnyObject && !written.has(p.name)) {
            const own = checker.getTypeOfSymbol(p);
            unseenType(
              spread,
              isOptional(p) ? checker.getNonNullableType(own) : own,
              types.propertyIn(wanted, p.name)
            );
          }
          if (!isOptional(p)) written.add(p.name);
        }
      } else if (name !== undefined && (value || !isAnyObject)) {
        if (value && isAnyObject && !written.has(name)) {
          placed(value, types.propertyIn(wanted, name));
        }
        written.add(name);
      }
    }
  };

  /** `node` is used where its contextual type, or `expected`, is wanted. */
  const flows = (node: ts.Expression | undefined, expected?: ts.Type): void => {
    if (!node || ts.isSpreadElement(node) || ts.isOmittedExpression(node)) return;
    const inner = unwrap(node);
    // A literal's own parts are looked at one by one, but not what it spreads.
    // Without a contextual type, `expected` is all that says what they should be.
    const isAlone = expected !== undefined && !checker.getContextualType(inner);
    if (ts.isArrayLiteralExpression(inner) && !inner.elements.some(ts.isSpreadElement)) {
      const elements = isAlone
        ? membersOf(expected).flatMap((w) => listOf(types.elementOf(w)))
        : [];
      if (isAlone) for (const element of inner.elements) placed(element, elements);
      return;
    }
    if (ts.isObjectLiteralExpression(inner)) {
      if (!isAlone && !inner.properties.some(ts.isSpreadAssignment)) return;
      const wanted = expected ?? checker.getContextualType(node);
      if (wanted) spreadInto(partsOfLiteral(inner), wanted, isAlone || undefined);
      return;
    }
    if (isLiteral(inner)) return;
    const type = checker.getTypeAtLocation(node);
    if (!types.mayHoldAny(type)) return;
    const wanted = expected ?? checker.getContextualType(node);
    const held = wanted && types.reachedByAny(type, wanted);
    if (!held) return;
    // `new Array(3)` is typed any[], but holds nothing yet.
    if (isNewArray(ctx.program, inner)) return;
    const elements = membersOf(wanted).flatMap((w) => listOf(types.elementOf(w)));
    const filled = filledWith(ctx.program, inner);
    if (filled && !isAny(checker.getTypeAtLocation(filled))) {
      unseen(filled, elements);
      return;
    }
    // `rows.map((r) => ({ ...r, id: Positive.refine(r.id) }))` is any[], because
    // of `r`. What it holds is what the function returns.
    const [element, ...others] = elements;
    const mapped =
      element &&
      others.length === 0 &&
      mappedTo(
        ctx.program,
        inner,
        (t) => !types.reachedByAny(t, element) && checker.isTypeAssignableTo(t, element)
      );
    if (mapped) {
      for (const value of mapped) placed(value, elements);
      return;
    }
    reportAny(filled ?? node, wanted, held);
  };

  const cast = (node: ts.AsExpression | ts.TypeAssertion): void => {
    if (ts.isConstTypeReference(node.type)) return;
    const target = checker.getTypeFromTypeNode(node.type);
    const source = checker.getTypeAtLocation(node.expression);
    const inner = unwrap(node.expression);
    if (ts.isObjectLiteralExpression(inner) && isAny(source)) {
      spreadInto(partsOfLiteral(inner), target);
      return;
    }
    const held = types.claimedByCast(source, target);
    if (held) {
      ctx.reportError(
        node,
        `This casts to ${refinedType(target, held)}, which checks nothing. The ` +
          `contracts prover removes checks on the strength of that type. ${insteadOf(held)}`
      );
      return;
    }
    flows(node.expression, target);
  };

  /**
   * `target` is given a value of type `given` (undefined: a number that `++` or
   * a compound assignment works out). A cast around the target hides its type
   * from TypeScript, not from what reads the variable later.
   */
  const write = (node: ts.Node, target: ts.Expression, given: ts.Type | undefined): void => {
    const inner = withoutCasts(target);
    if (given && inner === unwrap(target)) return; // TypeScript has compared them
    const type = checker.getTypeAtLocation(inner);
    const held = types.heldBy(type);
    if (!held || (given && !isAny(given) && checker.isTypeAssignableTo(given, type))) return;
    ctx.reportError(
      node,
      `This changes a value of ${refinedType(type, held)} to one that nothing checks. ` +
        `Compute the new value and refine it. ${insteadOf(held)}`
    );
  };

  /**
   * The places a destructuring writes to through a cast: `[(p as number)] = [-5]`.
   * TypeScript has compared each value with the type of the cast.
   */
  const writePattern = (pattern: ts.Expression): void => {
    for (const place of placesIn(pattern)) {
      if (withoutCasts(place) !== unwrap(place)) {
        write(place, place, checker.getTypeAtLocation(place));
      }
    }
  };

  /** `let c;` or `const a = [];`, which has the type of what is put in it: is `target` that? */
  const isUntyped = (target: ts.Expression): boolean => {
    const inner = unwrap(target);
    if (ts.isElementAccessExpression(inner)) return isUntyped(inner.expression);
    const variable = ts.isIdentifier(inner) ? checker.getSymbolAtLocation(inner) : undefined;
    const declaration = variable?.valueDeclaration;
    return (
      declaration !== undefined &&
      ts.isVariableDeclaration(declaration) &&
      !declaration.type &&
      startsEmpty(declaration) &&
      types.mayHoldAny(checker.getTypeOfSymbol(variable!))
    );
  };

  /**
   * Does the value of `node`, of type `made`, go on with a type that says it is
   * frozen? Not where a type is written that says less, as in
   * `Interval.refine(structuredClone(i))`, which takes the copy for a plain object.
   */
  const isTakenAsFrozen = (node: ts.Expression, made: ts.Type): boolean => {
    const { value, place, isResult } = arrivesAt(node);
    if (isDiscarded(place, value)) return false;
    // `{ ...copy, hi: 3 }`, `copy.hi`: what is taken of the copy may not be frozen.
    const taken = ts.isSpreadAssignment(node.parent) ? node.parent.parent : place;
    if (ts.isObjectLiteralExpression(taken) || isPropertyRead(taken)) {
      if (!types.frozenIn(checker.getTypeAtLocation(taken))) return false;
    }
    if (ts.isBinaryExpression(place) && isPlainAssignment(place.operatorToken.kind)) {
      // `a = (b = copy)`: the assignment's own value has the type of the copy.
      if (isUntyped(place.left) || isTakenAsFrozen(place, made)) return true;
    }
    // `const a = []; a.push(copy);`
    if (
      ts.isCallExpression(place) &&
      ts.isPropertyAccessExpression(place.expression) &&
      isUntyped(place.expression.expression)
    ) {
      return true;
    }
    if (isDeclaredByPattern(place)) {
      return (
        isResult || namesIn(place.name).some((n) => types.frozenIn(checker.getTypeAtLocation(n)))
      );
    }
    const wanted = hasWrittenType(place, value) ? checker.getContextualType(node) : undefined;
    return (
      !wanted ||
      types.frozenIn(wanted) !== undefined ||
      // `Pick<T, keyof T>`, where `T extends Interval`, is a `T` again to TypeScript.
      (!isAny(wanted) &&
        types.frozenIn(made, 0) !== undefined &&
        checker.isTypeAssignableTo(wanted, made))
    );
  };

  /** Report `node`, which makes a copy, if the copy has a type that says it is frozen. */
  const copied = (node: ts.Expression | ts.BindingElement, by: string, levels?: number): void => {
    const made = checker.getTypeAtLocation(node);
    const frozen = types.frozenIn(made, levels);
    if (!frozen || (!ts.isBindingElement(node) && !isTakenAsFrozen(node, made))) return;
    reportCopy(node, by, made, frozen);
  };

  const reportCopy = (node: ts.Node, by: string, made: ts.Type, frozen: ts.Type): void =>
    ctx.reportError(
      node,
      `${by} makes a copy that is not frozen, and gives it the type ${nameOf(made, frozen)}, ` +
        `which says that it is. The contracts prover removes checks on the strength of that type. ` +
        `Give the copy to freeze(), or to the refinement's .refine(), .from() or .safe(), which ` +
        `freeze it, or to a variable with a type that is not Frozen.`
    );

  /**
   * `freeze(x)`, where the type of `x` is a type parameter that may be a refined
   * type, or `frozen(r)`, where that is so of the type that `r` refines.
   */
  const freezing = (call: ts.CallExpression): void => {
    const [value] = call.arguments;
    const by = value && freezerOf(checker, call);
    if (!by) return;
    const given = checker.getTypeAtLocation(value);
    const type = by === "freeze" ? given : checker.getTypeArguments(given as ts.TypeReference)[0];
    if (!type) return;
    const isOpen = membersOf(type).some((member) => {
      if (isFrozenType(member)) return false;
      const bound = checker.getBaseConstraintOfType(member);
      return bound !== undefined && bound !== member && !excludesRefined(bound);
    });
    if (!isOpen) return;
    ctx.reportError(
      value,
      `${checker.typeToString(type, sourceFile)} may be a refined type, whose value may have ` +
        `changed since it was tested. Frozen, it would have a type that says it has not. Bound ` +
        `the type parameter by Freezable, which no refined type is.`
    );
  };

  /** `<Width {...x} />`: the props are a new object, though TypeScript gives them the type of `x`. */
  const props = (parts: readonly ObjectPart[], wanted: ts.Type): void => {
    if (!types.frozenIn(wanted, 0)) return;
    for (const { spread } of parts) {
      const type = spread && checker.getTypeAtLocation(spread);
      const frozen = type && types.frozenIn(type, 0);
      if (frozen) reportCopy(spread, "{ ...x }", type, frozen);
    }
  };

  /** `structuredClone(v)` and `Object.assign({}, v)`. */
  const copyingCall = (call: ts.CallExpression, called: string | undefined): void => {
    if (called !== undefined && !COPIERS.has(called)) return;
    const by = copierOf(ctx.program, call);
    if (by === "structuredClone") copied(call, by);
    // It returns its target, and what the others hold is still what it was.
    const [target] = call.arguments;
    if (by === "Object.assign" && target && !types.frozenIn(checker.getTypeAtLocation(target), 0)) {
      copied(call, by, 0);
    }
  };

  /** `f.call(self, any)` and `f.bind(self, any)`: `any` where `f` has a parameter. */
  const passedOn = (call: ts.CallExpression): void => {
    const callee = unwrap(call.expression);
    if (!ts.isPropertyAccessExpression(callee) || !isCallOrBind(ctx.program, call)) return;
    const signatures = checker.getTypeAtLocation(callee.expression).getCallSignatures();
    for (const [i, arg] of call.arguments.slice(1).entries()) {
      if (ts.isSpreadElement(arg)) {
        const rest = signatures.flatMap(({ parameters }) => parameters.slice(i));
        spreadArgument(call, arg, rest);
        continue;
      }
      const type = checker.getTypeAtLocation(arg);
      if (!types.mayHoldAny(type)) continue;
      const wanted = firstOf(signatures, ({ parameters }) => {
        const parameter = parameters[Math.min(i, parameters.length - 1)];
        const declared = parameter && checker.getTypeOfSymbolAtLocation(parameter, call);
        const expected = i < parameters.length ? declared : undefined;
        return expected && types.reachedByAny(type, expected) ? expected : undefined;
      });
      const held = wanted && types.reachedByAny(type, wanted);
      if (held) reportAny(arg, wanted, held);
    }
  };

  /** `...anys` where any of `parameters` may be filled by it. */
  const spreadArgument = (
    call: ts.CallExpression | ts.NewExpression,
    arg: ts.SpreadElement,
    parameters: readonly ts.Symbol[]
  ): void => {
    const element = types.elementOf(checker.getTypeAtLocation(arg.expression));
    if (!element || !membersOf(element).some(isAny)) return;
    const wanted = firstOf(parameters, (p) => {
      const parameter = checker.getTypeOfSymbolAtLocation(p, call);
      const held = types.heldBy(parameter);
      return held && { parameter, held };
    });
    if (wanted) reportAny(arg.expression, wanted.parameter, wanted.held);
  };

  /** Spread arguments: which parameters they fill isn't known, so any may be one. */
  const spread = (call: ts.CallExpression | ts.NewExpression): void => {
    const args = call.arguments ?? [];
    const first = args.findIndex(ts.isSpreadElement);
    if (first < 0) return;
    const parameters = checker.getResolvedSignature(call)?.getParameters().slice(first) ?? [];
    for (const arg of args) if (ts.isSpreadElement(arg)) spreadArgument(call, arg, parameters);
  };

  const visit = (node: ts.Node): void => {
    if (ts.isTypeNode(node)) return;
    // Where the type of `x` is a `T extends Interval`, TypeScript calls the copy a `T` too.
    if (ts.isObjectLiteralExpression(node) && node.properties.some(ts.isSpreadAssignment)) {
      copied(node, "{ ...x }", 0);
    } else if (ts.isBindingElement(node) && node.dotDotDotToken) {
      if (ts.isObjectBindingPattern(node.parent)) copied(node, "{ ...x }", 0);
    }
    if (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) {
      cast(node);
    } else if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      for (const arg of node.arguments ?? []) flows(arg);
      spread(node);
      if (ts.isCallExpression(node)) {
        const called = functionCalled(checker, node);
        passedOn(node);
        copyingCall(node, called);
        if (called === undefined || FREEZERS.has(called)) freezing(node);
      }
    } else if (
      ts.isVariableDeclaration(node) ||
      ts.isParameter(node) ||
      ts.isPropertyDeclaration(node) ||
      ts.isBindingElement(node) ||
      ts.isPropertyAssignment(node)
    ) {
      flows(node.initializer);
    } else if (ts.isShorthandPropertyAssignment(node)) {
      const symbol = checker.getShorthandAssignmentValueSymbol(node);
      const type = symbol && checker.getTypeOfSymbolAtLocation(symbol, node.name);
      if (type && types.mayHoldAny(type)) {
        const object = checker.getContextualType(node.parent);
        const wanted = firstOf(object ? membersOf(object) : [], (m) => {
          const property = m.getProperty(node.name.text);
          return property && checker.getTypeOfSymbol(property);
        });
        const held = wanted && types.reachedByAny(type, wanted);
        if (held) reportAny(node.name, wanted, held);
      }
    } else if (ts.isArrayLiteralExpression(node)) {
      for (const element of node.elements) flows(element);
    } else if (ts.isReturnStatement(node) || ts.isYieldExpression(node)) {
      flows(node.expression);
    } else if (ts.isArrowFunction(node) && !ts.isBlock(node.body)) {
      flows(node.body);
    } else if (ts.isTaggedTemplateExpression(node) && ts.isTemplateExpression(node.template)) {
      for (const span of node.template.templateSpans) flows(span.expression);
    } else if (ts.isJsxExpression(node) && ts.isJsxAttribute(node.parent)) {
      flows(node.expression);
    } else if (ts.isJsxAttributes(node) && node.properties.some(ts.isJsxSpreadAttribute)) {
      const wanted = checker.getContextualType(node);
      if (wanted) {
        const parts = partsOfAttributes(node);
        spreadInto(parts, wanted);
        props(parts, wanted);
      }
    } else if (ts.isBinaryExpression(node) && isPlainAssignment(node.operatorToken.kind)) {
      flows(node.right, checker.getTypeAtLocation(node.left));
      write(node, node.left, checker.getTypeAtLocation(node.right));
      writePattern(node.left);
    } else if (ts.isBinaryExpression(node) && isAssignment(node.operatorToken.kind)) {
      // `p += 1` is TypeScript's to refuse; `(p as number) += 1` is not.
      if (withoutCasts(node.left) !== unwrap(node.left)) write(node, node.left, undefined);
    } else if (ts.isForOfStatement(node) && !ts.isVariableDeclarationList(node.initializer)) {
      const read = types.elementOf(checker.getTypeAtLocation(node.expression));
      const element = read && node.awaitModifier ? checker.getAwaitedType(read) : read;
      const target = checker.getTypeAtLocation(node.initializer);
      const held = element && types.reachedByAny(element, target);
      if (held) reportAny(node.expression, target, held);
      else write(node.initializer, node.initializer, element);
      writePattern(node.initializer);
    } else if (
      (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
      (node.operator === ts.SyntaxKind.PlusPlusToken ||
        node.operator === ts.SyntaxKind.MinusMinusToken)
    ) {
      write(node, node.operand, undefined);
    }
    recordRoute(ctx, uses, node);
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
}

const isOptional = (property: ts.Symbol): boolean =>
  (property.flags & ts.SymbolFlags.Optional) !== 0;

/** `=`, `??=`, `||=`, `&&=`: the right side's value is stored as it is. */
function isPlainAssignment(kind: ts.SyntaxKind): boolean {
  return (
    kind === ts.SyntaxKind.EqualsToken ||
    kind === ts.SyntaxKind.QuestionQuestionEqualsToken ||
    kind === ts.SyntaxKind.BarBarEqualsToken ||
    kind === ts.SyntaxKind.AmpersandAmpersandEqualsToken
  );
}

function isAssignment(kind: ts.SyntaxKind): boolean {
  return kind >= ts.SyntaxKind.FirstAssignment && kind <= ts.SyntaxKind.LastAssignment;
}

/** A property of an object literal, or an attribute of a JSX element. */
interface ObjectPart {
  /** What `...` spreads. */
  readonly spread?: ts.Expression;
  /** The name written, where it is known. */
  readonly name?: string;
  readonly value?: ts.Expression;
}

function partsOfLiteral(literal: ts.ObjectLiteralExpression): readonly ObjectPart[] {
  return literal.properties.map((property) => {
    if (ts.isSpreadAssignment(property)) return { spread: property.expression };
    const { name } = property;
    const isKnown = ts.isIdentifier(name) || ts.isStringLiteralLike(name);
    return {
      name: isKnown ? name.text : undefined,
      value: ts.isPropertyAssignment(property)
        ? property.initializer
        : ts.isShorthandPropertyAssignment(property)
          ? property.name
          : undefined,
    };
  });
}

function partsOfAttributes(attributes: ts.JsxAttributes): readonly ObjectPart[] {
  return attributes.properties.map((attribute) => {
    if (ts.isJsxSpreadAttribute(attribute)) return { spread: attribute.expression };
    const { initializer, name } = attribute;
    return {
      name: ts.isIdentifier(name) ? name.text : undefined,
      value: initializer && ts.isJsxExpression(initializer) ? initializer.expression : initializer,
    };
  });
}

/** The places a destructuring pattern assigns, as written; none for anything else. */
function placesIn(pattern: ts.Expression): readonly ts.Expression[] {
  const inner = unwrap(pattern);
  const placesOf = (part: ts.Expression): readonly ts.Expression[] => {
    const target = ts.isBinaryExpression(part) ? part.left : part; // `[a = 1]`: a default
    const inside = unwrap(target);
    return ts.isArrayLiteralExpression(inside) || ts.isObjectLiteralExpression(inside)
      ? placesIn(inside)
      : [target];
  };
  if (ts.isArrayLiteralExpression(inner)) {
    return inner.elements
      .filter((e) => !ts.isOmittedExpression(e))
      .flatMap((e) => placesOf(ts.isSpreadElement(e) ? e.expression : e));
  }
  if (!ts.isObjectLiteralExpression(inner)) return [];
  return inner.properties.flatMap((p) =>
    ts.isPropertyAssignment(p)
      ? placesOf(p.initializer)
      : ts.isSpreadAssignment(p)
        ? placesOf(p.expression)
        : []
  );
}

/** `new Array()`, `new Array(n)` or `Array(n)`: an array with nothing in it. */
function isNewArray(program: ts.Program, node: ts.Expression): boolean {
  if (!ts.isNewExpression(node) && !ts.isCallExpression(node)) return false;
  const checker = program.getTypeChecker();
  if (functionCalled(checker, node) !== undefined) return false;
  const called = checker.getResolvedSignature(node)?.declaration;
  const args = node.arguments ?? [];
  return (
    called !== undefined &&
    ts.isInterfaceDeclaration(called.parent) &&
    called.parent.name.text === "ArrayConstructor" &&
    program.isSourceFileDefaultLibrary(called.getSourceFile()) &&
    !ts.isMethodSignature(called) &&
    (args.length === 0 ||
      (args.length === 1 &&
        (checker.getTypeAtLocation(args[0]).flags & ts.TypeFlags.NumberLike) !== 0))
  );
}

/** Array methods whose result holds only elements of the array. */
const KEEPS_ELEMENTS = /^(filter|slice|sort|reverse|toSorted|toReversed)$/;

/**
 * What the array that `node` makes holds, as written in the functions that make
 * it: `xs.map((x) => …)`, `xs.flatMap((x) => […])` or `Array.from(xs, (x) => …)`,
 * then perhaps `.filter(…)` or `.sort(…)`. `xs` is an array, or an `any` with a
 * method of that name (`JSON.parse(s).map(…)`). A function written elsewhere
 * (`raws.map(toRow)`) leaves nothing to look at when `isElement` says that what
 * it returns is right. Undefined for anything else.
 */
function mappedTo(
  program: ts.Program,
  node: ts.Expression,
  isElement: (type: ts.Type) => boolean
): readonly ts.Expression[] | undefined {
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) {
    return undefined;
  }
  const { expression: array, name } = node.expression;
  if (!/^(from|map|flatMap)$/.test(name.text) && !KEEPS_ELEMENTS.test(name.text)) return undefined;
  const checker = program.getTypeChecker();
  const called = checker.getResolvedSignature(node)?.declaration;
  const owner =
    called &&
    ts.isInterfaceDeclaration(called.parent) &&
    program.isSourceFileDefaultLibrary(called.getSourceFile())
      ? called.parent.name.text
      : undefined;
  const madeBy = (f: ts.Expression | undefined): readonly ts.Expression[] | undefined => {
    if (!f) return undefined;
    const written = returnedBy(f);
    if (written) return written;
    const signatures = checker.getTypeAtLocation(f).getCallSignatures();
    const isRight = signatures.length > 0 && signatures.every((g) => isElement(g.getReturnType()));
    return isRight ? [] : undefined;
  };
  if (owner === "ArrayConstructor" && name.text === "from") return madeBy(node.arguments[1]);
  const isArray = /^(Readonly)?Array$/.test(owner ?? "");
  if (!isArray && !isAny(checker.getTypeAtLocation(array))) return undefined;
  if (KEEPS_ELEMENTS.test(name.text)) return mappedTo(program, unwrap(array), isElement);
  if (name.text === "map") return madeBy(node.arguments[0]);
  if (name.text !== "flatMap") return undefined;
  const lists = returnedBy(node.arguments[0])?.flatMap(armsOf);
  return lists?.every(
    (l): l is ts.ArrayLiteralExpression =>
      ts.isArrayLiteralExpression(l) && !l.elements.some(ts.isSpreadElement)
  )
    ? lists.flatMap((l) => [...l.elements])
    : undefined;
}

/** `a` and `b` in `c ? a : b`; anything else as it is. */
function armsOf(node: ts.Expression): readonly ts.Expression[] {
  const inner = unwrap(node);
  return ts.isConditionalExpression(inner)
    ? [...armsOf(inner.whenTrue), ...armsOf(inner.whenFalse)]
    : [inner];
}

/** What a function written here, with no return type of its own, returns. */
function returnedBy(node: ts.Expression | undefined): readonly ts.Expression[] | undefined {
  const f = node && unwrap(node);
  if (
    !f ||
    !(ts.isArrowFunction(f) || ts.isFunctionExpression(f)) ||
    f.type ||
    f.asteriskToken ||
    f.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword)
  ) {
    return undefined;
  }
  if (!ts.isBlock(f.body)) return [f.body];
  const returned: ts.Expression[] = [];
  const visit = (inside: ts.Node): void => {
    if (ts.isReturnStatement(inside) && inside.expression) returned.push(inside.expression);
    if (!ts.isFunctionLike(inside) && !ts.isClassLike(inside)) ts.forEachChild(inside, visit);
  };
  visit(f.body);
  return returned;
}

/** `v` in `new Array(n).fill(v)`. */
function filledWith(program: ts.Program, node: ts.Expression): ts.Expression | undefined {
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) {
    return undefined;
  }
  const { expression: array, name } = node.expression;
  return name.text === "fill" && isNewArray(program, unwrap(array)) ? node.arguments[0] : undefined;
}

/** The variable or property in `(p as number)`, `(<any>p)` and `p!`. */
function withoutCasts(node: ts.Expression): ts.Expression {
  for (;;) {
    const inner = unwrap(node);
    if (
      !ts.isAsExpression(inner) &&
      !ts.isTypeAssertionExpression(inner) &&
      !ts.isNonNullExpression(inner)
    ) {
      return inner;
    }
    node = inner.expression;
  }
}

/** What has a type of its own that isn't any, and holds none: text, a number, a function. */
const isLiteral = (node: ts.Expression): boolean =>
  ts.isLiteralExpression(node) ||
  ts.isTemplateExpression(node) ||
  ts.isFunctionExpression(node) ||
  ts.isArrowFunction(node) ||
  ts.isTypeOfExpression(node) ||
  ts.isPrefixUnaryExpression(node) ||
  node.kind === ts.SyntaxKind.TrueKeyword ||
  node.kind === ts.SyntaxKind.FalseKeyword ||
  node.kind === ts.SyntaxKind.NullKeyword;

/**
 * The name of the function that `call` calls, where it is declared; undefined when the type of the
 * callee doesn't say. Which of its signatures a call has is a question of its own for every call,
 * and only a few functions are of interest here. A function has one name of its own, whatever it is
 * called by; what it is is then read from the signature's declaration.
 */
function functionCalled(
  checker: ts.TypeChecker,
  call: ts.CallExpression | ts.NewExpression
): string | undefined {
  const type = checker.getTypeAtLocation(call.expression);
  if (type.isUnionOrIntersection() || type.flags & BOUNDED) return undefined;
  const { symbol } = type;
  if (!symbol) return "";
  // These can have the signatures of a function with another name: `f<number>`, and
  // `interface I extends TypeOfF {}`.
  const hasOthers =
    symbol.flags & (ts.SymbolFlags.Interface | ts.SymbolFlags.Class) ||
    symbol.escapedName === ts.InternalSymbolName.InstantiationExpression;
  return hasOthers ? undefined : symbol.name;
}

/** By {@link functionCalled}: what {@link copierOf} and {@link freezerOf} tell apart further. */
const COPIERS: ReadonlySet<string> = new Set(["assign", "structuredClone"]);
const FREEZERS: ReadonlySet<string> = new Set(["freeze", "frozen"]);

const withCopiers = new WeakMap<ts.SourceFile, boolean>();
/** By its text, as a library file is large and isn't parsed before something reads its syntax. */
const mayDeclareCopier = (file: ts.SourceFile): boolean =>
  getOrCreateWeak(withCopiers, file, () => /\b(assign|structuredClone)\b/.test(file.text));

/** The standard function that `call` runs, if it is one that copies a value and keeps its type. */
function copierOf(
  program: ts.Program,
  call: ts.CallExpression
): "Object.assign" | "structuredClone" | undefined {
  const checker = program.getTypeChecker();
  const signature = checker.getResolvedSignature(call);
  const file = signature && declaringFileOf(signature);
  if (!file || !mayDeclareCopier(file)) return undefined;
  const called = signature.declaration;
  if (!called || ts.isJSDocSignature(called)) return undefined;
  const { fileName } = file;
  const isLibrary = program.isSourceFileDefaultLibrary(file);
  const name = called.name && ts.isIdentifier(called.name) ? called.name.text : undefined;
  if (name === "structuredClone") {
    // A global of the DOM's types and of Node's.
    return isLibrary || packageNameOfFile(fileName) === "@types/node" ? name : undefined;
  }
  return name === "assign" &&
    isLibrary &&
    ts.isInterfaceDeclaration(called.parent) &&
    called.parent.name.text === "ObjectConstructor"
    ? "Object.assign"
    : undefined;
}

/** `let c;`, `let c = null;` or `const a = [];` */
function startsEmpty({ initializer }: ts.VariableDeclaration): boolean {
  return (
    !initializer ||
    initializer.kind === ts.SyntaxKind.NullKeyword ||
    (ts.isIdentifier(initializer) && initializer.text === "undefined") ||
    (ts.isArrayLiteralExpression(initializer) && initializer.elements.length === 0)
  );
}

/** Is `signature` declared in this package? */
function isOurs(signature: ts.Signature): boolean {
  const file = declaringFileOf(signature);
  return file !== undefined && packageNameOfFile(file.fileName) === TYPE_SYSTEM;
}

/** Does `call` run `freeze` or `frozen` of this package, whatever the callee is called? */
function freezerOf(
  checker: ts.TypeChecker,
  call: ts.CallExpression
): "freeze" | "frozen" | undefined {
  const signature = checker.getResolvedSignature(call);
  if (!signature || !isOurs(signature)) return undefined;
  const { declaration: called } = signature;
  const name = called && ts.isFunctionDeclaration(called) ? called.name?.text : undefined;
  return name === "freeze" || name === "frozen" ? name : undefined;
}

/** `value;`, `void value`, `(value, other)`: does nothing at `place` use the value? */
function isDiscarded(place: ts.Node, value: ts.Node): boolean {
  return (
    ts.isExpressionStatement(place) ||
    ts.isVoidExpression(place) ||
    (ts.isBinaryExpression(place) &&
      place.operatorToken.kind === ts.SyntaxKind.CommaToken &&
      place.left === value)
  );
}

/** `x.hi` or `x[0]`, unless it is a method that is called, which may give out `x` or a part of it. */
const isPropertyRead = (node: ts.Node): node is ts.Expression =>
  (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) &&
  !(ts.isCallExpression(node.parent) && node.parent.expression === node);

/** Is the value of `parent` that of its part `node`, or may it be? */
function givesValueOf(parent: ts.Node, node: ts.Node): boolean {
  if (ts.isBinaryExpression(parent)) {
    const { kind } = parent.operatorToken;
    return (
      kind === ts.SyntaxKind.QuestionQuestionToken ||
      kind === ts.SyntaxKind.BarBarToken ||
      (parent.right === node &&
        (kind === ts.SyntaxKind.AmpersandAmpersandToken || kind === ts.SyntaxKind.CommaToken))
    );
  }
  return (
    ts.isParenthesizedExpression(parent) ||
    ts.isSatisfiesExpression(parent) ||
    ts.isNonNullExpression(parent) ||
    ((ts.isAsExpression(parent) || ts.isTypeAssertionExpression(parent)) &&
      ts.isConstTypeReference(parent.type)) ||
    (ts.isConditionalExpression(parent) && parent.condition !== node)
  );
}

/**
 * Where the value of `node` goes, and the expression it goes there in: out of
 * the literals and functions that it is a part or the result (`isResult`) of,
 * whose types TypeScript works out from it.
 */
function arrivesAt(node: ts.Expression): {
  readonly value: ts.Node;
  readonly place: ts.Node;
  readonly isResult: boolean;
} {
  let value: ts.Node = node;
  let isResult = false;
  for (;;) {
    const place: ts.Node = value.parent;
    if (
      ts.isReturnStatement(place) ||
      (ts.isYieldExpression(place) && place.expression === value)
    ) {
      const from = ts.findAncestor(place, ts.isFunctionLike);
      if (!from || from.type) return { value, place: from ?? place, isResult };
      value = from;
      isResult = true;
    } else if (ts.isArrowFunction(place) && place.body === value && !place.type) {
      value = place;
      isResult = true;
    } else if (
      givesValueOf(place, value) ||
      ts.isArrayLiteralExpression(place) ||
      ts.isObjectLiteralExpression(place) ||
      ts.isSpreadElement(place) ||
      ts.isSpreadAssignment(place) ||
      (ts.isPropertyAssignment(place) && place.initializer === value)
    ) {
      value = place;
    } else {
      return { value, place, isResult };
    }
  }
}

/** Is there a type for `value` at `place` that isn't the type of `value`? */
function hasWrittenType(place: ts.Node, value: ts.Node): boolean {
  if (ts.isBindingElement(place)) {
    // `const { a = copy }: { a?: Bounds } = ...`
    const declared = ts.findAncestor(
      place,
      (n) => ts.isVariableDeclaration(n) || ts.isParameter(n)
    );
    return declared !== undefined && hasWrittenType(declared, value);
  }
  if (
    ts.isVariableDeclaration(place) ||
    ts.isParameter(place) ||
    ts.isPropertyDeclaration(place) ||
    ts.isFunctionLike(place)
  ) {
    return place.type !== undefined;
  }
  if (ts.isCallExpression(place) || ts.isNewExpression(place)) return place.expression !== value;
  return (
    ts.isAsExpression(place) ||
    ts.isTypeAssertionExpression(place) ||
    ts.isBinaryExpression(place) ||
    ts.isJsxExpression(place) ||
    ts.isTemplateSpan(place)
  );
}

/** `const { a } = ...`, which gives its names the types they have in the value. */
function isDeclaredByPattern(node: ts.Node): node is (
  | ts.VariableDeclaration
  | ts.ParameterDeclaration
) & {
  readonly name: ts.BindingPattern;
} {
  return (
    (ts.isVariableDeclaration(node) || ts.isParameter(node)) &&
    !node.type &&
    !ts.isIdentifier(node.name)
  );
}

const namesIn = (name: ts.BindingName): readonly ts.Identifier[] =>
  ts.isIdentifier(name)
    ? [name]
    : name.elements.flatMap((e) => (ts.isOmittedExpression(e) ? [] : namesIn(e.name)));

/** Is `call` a call of the lib's `Function.prototype.call` or `bind`? */
function isCallOrBind(program: ts.Program, call: ts.CallExpression): boolean {
  const callee = unwrap(call.expression);
  if (!ts.isPropertyAccessExpression(callee) || !/^(call|bind)$/.test(callee.name.text)) {
    return false;
  }
  const called = program.getTypeChecker().getResolvedSignature(call)?.declaration;
  const name = called && !ts.isJSDocSignature(called) && ts.getNameOfDeclaration(called);
  return (
    name !== undefined &&
    name !== false &&
    ts.isIdentifier(name) &&
    (name.text === "call" || name.text === "bind") &&
    ts.isInterfaceDeclaration(called!.parent) &&
    program.isSourceFileDefaultLibrary(called!.getSourceFile())
  );
}

function unwrap(node: ts.Expression): ts.Expression {
  while (ts.isParenthesizedExpression(node) || ts.isSatisfiesExpression(node)) {
    node = node.expression;
  }
  return node;
}

// ---------------------------------------------------------------------------
// Routes to record
// ---------------------------------------------------------------------------

/** The exports whose uses the report lists. */
const RECORDED: ReadonlySet<string> = new Set([
  "unsafeRefine",
  "unsafeFrozenRefine",
  "refinement",
  "composeRefinements",
]);

/** Record `node` if it uses one of them to make a refined value unchecked, or defines a refinement. */
function recordRoute(ctx: MacroContext, uses: ImportedUses, node: ts.Node): void {
  const typeOf = (call: ts.Node) =>
    ctx.typeChecker.typeToString(ctx.typeChecker.getTypeAtLocation(call), call);
  if (ts.isCallExpression(node)) {
    if (isUncheckedVecFrom(ctx.typeChecker, node)) {
      record(ctx, "Vec.from", node.expression, typeOf(node));
    }
    return;
  }
  if (ts.isSourceFile(node)) return;
  const { parent } = node;
  const called = ts.isCallExpression(parent) && parent.expression === node;
  // `x.f(…)`, where the function has another name, isn't one of them.
  const own = called ? functionCalled(ctx.typeChecker, parent) : undefined;
  if (own !== undefined && !RECORDED.has(own)) return;
  const name = uses.at(node);
  if (!name) return;
  record(ctx, name, node, called ? typeOf(parent) : undefined);
}

const VEC_FROM = "vecFrom";

/**
 * Does `call` run the deprecated `Vec.from<T, N>(array)`, which has no length to
 * check? Decided by the signature it resolves to, so it is found whatever the
 * callee is called: `Vec["from"]`, `const { from } = Vec`.
 */
function isUncheckedVecFrom(checker: ts.TypeChecker, call: ts.CallExpression): boolean {
  if ((functionCalled(checker, call) ?? VEC_FROM) !== VEC_FROM) return false;
  const called = checker.getResolvedSignature(call);
  const signature = called && isOurs(called) ? called.declaration : undefined;
  return (
    signature !== undefined &&
    ts.isFunctionDeclaration(signature) &&
    signature.name?.text === VEC_FROM &&
    signature.parameters.length === 1 &&
    signature.typeParameters?.length === 2
  );
}

function record(ctx: MacroContext, route: string, node: ts.Node, type: string | undefined): void {
  const start = node.getStart(ctx.sourceFile);
  recordUncheckedRoute(ctx.program, {
    file: ctx.sourceFile,
    start,
    length: node.end - start,
    route,
    type,
  });
}
