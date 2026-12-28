/**
 * 7's types, symbols and signatures in the shape of TypeScript 6's. Each has one
 * object here, so that `===` says whether two are the same. The methods are
 * TypeScript 6's own, which ask the checker they are given; the properties are
 * getters, as most have to be fetched.
 *
 * A property that isn't here is an error that names it (`refusingUnknown`), not
 * `undefined`: a macro that reads an internal would take that for an answer.
 */

import * as ts from "typescript";
import type { Api, Signature7, Sync, Symbol7, Type7 } from "./api.js";
import type { Failures } from "./failure.js";
import { isJSDocOverload } from "./jsdoc-nodes.js";
import { sourceOfMapped, type MappedType } from "./mapped-source.js";
import type { Nodes } from "./nodes.js";
import type { Questions } from "./questions.js";

/** What the objects need of the checker they belong to. */
export interface Owner {
  readonly checker: ts.TypeChecker;
  readonly nodes: Nodes;
  readonly questions: Questions;
  readonly failures: Failures;
}

/** Every field a type can have in 7. Which it has depends on its flags. */
type AnyType7 = Type7 &
  Partial<
    Omit<Sync.TupleType, keyof Type7 | "getTarget"> &
      Omit<Sync.FreshableType, keyof Type7> &
      Omit<Sync.IndexedAccessType, keyof Type7> &
      Omit<Sync.ConditionalType, keyof Type7> &
      Omit<Sync.MappedType, keyof Type7> &
      Omit<Sync.UnionOrIntersectionType, keyof Type7> & {
        getTarget(): Type7;
        texts: readonly string[];
        value: string | number | boolean | bigint;
        intrinsicName: string;
        escapedName: string;
        isThisType: boolean;
      }
  >;

/** Asked of any object: by a test runner, `await`, `console.log` and the like. */
const HARMLESS = new Set<PropertyKey>(["then", "toJSON", "inspect", "nodeType", "asymmetricMatch"]);

/** An object to inherit from that throws for a property nothing before it has. */
export function refusingUnknown(what: string, failuresOf: (of: unknown) => Failures): object {
  return new Proxy(Object.create(Object.prototype) as object, {
    get(target, key, receiver) {
      if (typeof key === "symbol" || HARMLESS.has(key) || key in target) {
        return Reflect.get(target, key, receiver);
      }
      throw failuresOf(receiver).record(`it has no \`${key}\` for a ${what}`);
    },
  });
}

const { objectAllocator } = ts as unknown as {
  objectAllocator: Record<
    "getTypeConstructor" | "getSymbolConstructor" | "getSignatureConstructor",
    () => { prototype: object }
  >;
};

/** Gives a class TypeScript 6's methods, then an error for anything else. */
function complete(
  shape: { prototype: object },
  what: string,
  six: { prototype: object },
  optional: readonly string[]
): void {
  const refusing = refusingUnknown(what, (of) => (of as { owner: Owner }).owner.failures);
  const base = Object.create(refusing, Object.getOwnPropertyDescriptors(six.prototype)) as object;
  // Writable, as TypeScript 6's methods keep what they find on the object.
  for (const name of optional) {
    Object.defineProperty(base, name, { value: undefined, writable: true, configurable: true });
  }
  Object.setPrototypeOf(shape.prototype, base);
}

const { TypeFlags, ObjectFlags, ElementFlags } = ts;

class ProjectType {
  readonly flags: ts.TypeFlags;
  readonly id: number;
  private readonly owner: Owner;

  constructor(
    private readonly objects: Objects,
    private readonly seven: AnyType7
  ) {
    this.owner = objects.owner;
    this.flags = seven.flags as number;
    this.id = seven.id;
  }

  get checker(): ts.TypeChecker {
    return this.owner.checker;
  }
  get objectFlags(): ts.ObjectFlags {
    const flags = (this.seven as { objectFlags?: number }).objectFlags ?? 0;
    return keep(this, "objectFlags", this.objects.objectFlags(flags));
  }

  get symbol(): ts.Symbol | undefined {
    return keep(this, "symbol", this.objects.symbol(this.fetch("getSymbol")));
  }
  get aliasSymbol(): ts.Symbol | undefined {
    return keep(this, "aliasSymbol", this.objects.symbol(this.fetch("getAliasSymbol")));
  }
  get aliasTypeArguments(): readonly ts.Type[] | undefined {
    const types = this.aliasSymbol && this.fetchAll("getAliasTypeArguments");
    return keep(this, "aliasTypeArguments", types?.length ? types : undefined);
  }

  get value(): string | number | ts.PseudoBigInt | undefined {
    const { value } = this.seven;
    if (typeof value === "boolean") return undefined; // `true` is known by its name.
    if (typeof value !== "bigint") return value;
    return { negative: value < 0n, base10Value: String(value < 0n ? -value : value) };
  }
  get intrinsicName(): string | undefined {
    const { value, intrinsicName } = this.seven;
    return typeof value === "boolean" ? String(value) : intrinsicName;
  }
  get escapedName(): string | undefined {
    return this.seven.escapedName;
  }
  get texts(): readonly string[] | undefined {
    return this.seven.texts;
  }
  get types(): ts.Type[] | undefined {
    const has = TypeFlags.UnionOrIntersection | TypeFlags.TemplateLiteral;
    return keep(this, "types", this.flags & has ? this.fetchAll("getTypes") : undefined);
  }

  /** What a reference, `keyof T` or `Uppercase<T>` is of. */
  get target(): ts.Type | undefined {
    const has = this.objectFlags & (ObjectFlags.Reference | ObjectFlags.Tuple);
    return keep(this, "target", has ? this.fetchType("getTarget") : undefined);
  }
  get type(): ts.Type | undefined {
    const has = this.flags & (TypeFlags.Index | TypeFlags.StringMapping);
    return keep(this, "type", has ? this.fetchType("getTarget") : undefined);
  }
  get resolvedTypeArguments(): readonly ts.Type[] | undefined {
    if (!(this.objectFlags & ObjectFlags.Reference)) return undefined;
    return this.checker.getTypeArguments(this as unknown as ts.TypeReference);
  }

  get typeParameters(): ts.Type[] | undefined {
    return this.parameters("getTypeParameters");
  }
  get outerTypeParameters(): ts.Type[] | undefined {
    return this.parameters("getOuterTypeParameters");
  }
  get localTypeParameters(): ts.Type[] | undefined {
    return this.parameters("getLocalTypeParameters");
  }
  get thisType(): ts.Type | undefined {
    return this.isGeneric ? this.fetchType("getThisType") : undefined;
  }
  get isThisType(): boolean | undefined {
    return this.seven.isThisType || undefined;
  }

  get elementFlags(): readonly ts.ElementFlags[] | undefined {
    return this.seven.elementFlags as readonly number[] | undefined;
  }
  get fixedLength(): number | undefined {
    return this.seven.fixedLength;
  }
  get minLength(): number | undefined {
    const needed = ElementFlags.Required | ElementFlags.Variadic;
    return this.elementFlags?.filter((f) => f & needed).length;
  }
  get hasRestElement(): boolean | undefined {
    return this.elementFlags?.some((f) => (f & ElementFlags.Variable) !== 0);
  }
  get combinedFlags(): ts.ElementFlags | undefined {
    return this.elementFlags?.reduce<number>((all, f) => all | f, 0);
  }
  get readonly(): boolean | undefined {
    return this.seven.readonly;
  }
  get labeledElementDeclarations(): readonly (ts.Node | undefined)[] | undefined {
    const handles = this.seven.labeledElementDeclarations;
    return handles?.map((handle) => handle && this.owner.nodes.from(handle));
  }

  get objectType(): ts.Type | undefined {
    return this.flags & TypeFlags.IndexedAccess ? this.fetchType("getObjectType") : undefined;
  }
  get indexType(): ts.Type | undefined {
    return this.flags & TypeFlags.IndexedAccess ? this.fetchType("getIndexType") : undefined;
  }
  get checkType(): ts.Type | undefined {
    return this.flags & TypeFlags.Conditional ? this.fetchType("getCheckType") : undefined;
  }
  get extendsType(): ts.Type | undefined {
    return this.flags & TypeFlags.Conditional ? this.fetchType("getExtendsType") : undefined;
  }
  get resolvedTrueType(): ts.Type | undefined {
    return this.flags & TypeFlags.Conditional ? this.fetchType("getTrueType") : undefined;
  }
  get resolvedFalseType(): ts.Type | undefined {
    return this.flags & TypeFlags.Conditional ? this.fetchType("getFalseType") : undefined;
  }
  get freshType(): ts.Type | undefined {
    return this.flags & TypeFlags.Freshable ? this.fetchType("getFreshType") : undefined;
  }
  get regularType(): ts.Type | undefined {
    return this.flags & TypeFlags.Freshable ? this.fetchType("getRegularType") : undefined;
  }
  get typeParameter(): ts.Type | undefined {
    return this.isMapped ? this.fetchType("getTypeParameter") : undefined;
  }
  get constraintType(): ts.Type | undefined {
    return this.isMapped ? this.fetchType("getConstraintType") : undefined;
  }

  /** The `as` clause of a mapped type, and what its members are made from. */
  get nameType(): ts.Type | undefined {
    return this.isMapped ? this.fetchType("getNameType") : undefined;
  }
  get templateType(): ts.Type | undefined {
    return this.isMapped ? this.fetchType("getTemplateType") : undefined;
  }

  /** What a mapped type goes over the fields of; null where that can't be told. */
  get modifiersType(): ts.Type | null | undefined {
    const source = this.isMapped
      ? sourceOfMapped(this as unknown as MappedType, this.checker)
      : undefined;
    return keep(this, "modifiersType", source);
  }

  getApparentProperties(): ts.Symbol[] {
    return this.objects.symbols(this.fetch("getApparentProperties"));
  }

  private get isMapped(): boolean {
    return (this.objectFlags & ObjectFlags.Mapped) !== 0;
  }
  private get isGeneric(): boolean {
    return (this.objectFlags & (ObjectFlags.ClassOrInterface | ObjectFlags.Tuple)) !== 0;
  }
  private parameters(
    method: "getTypeParameters" | "getOuterTypeParameters" | "getLocalTypeParameters"
  ): ts.Type[] | undefined {
    const types = this.isGeneric ? this.fetchAll(method) : [];
    return types.length > 0 ? types : undefined;
  }

  private fetch<T>(method: keyof AnyType7): T {
    const { seven } = this;
    const question = () => (seven[method] as unknown as () => T).call(seven);
    return this.owner.questions.ask(method, [seven], question);
  }
  private fetchType(method: keyof AnyType7): ts.Type | undefined {
    return this.objects.type(this.fetch<Type7 | undefined>(method));
  }
  private fetchAll(method: keyof AnyType7): ts.Type[] {
    return this.objects.types(this.fetch<readonly Type7[] | undefined>(method));
  }
}

class ProjectSymbol {
  readonly flags: ts.SymbolFlags;
  readonly escapedName: ts.__String;
  readonly id: number;
  private readonly owner: Owner;

  constructor(
    private readonly objects: Objects,
    private readonly seven: Symbol7
  ) {
    this.owner = objects.owner;
    this.flags = seven.flags as number;
    this.escapedName = seven.escapedName as string as ts.__String;
    this.id = seven.id;
  }

  /** `escapedName` as it is written. */
  get name(): string {
    return this.seven.name;
  }
  get declarations(): ts.Declaration[] | undefined {
    const nodes = this.seven.declarations
      .map((d) => this.owner.nodes.from(d) as ts.Declaration | undefined)
      // TypeScript 6 has only the function that an `@overload` is on.
      .filter((node) => node !== undefined && !isJSDocOverload(node)) as ts.Declaration[];
    return keep(this, "declarations", nodes.length > 0 ? nodes : undefined);
  }
  /** See `declaringFiles` of `@typesugar/core`. */
  get declaringFiles(): readonly ts.SourceFile[] {
    const files = this.seven.declarations.map((d) => this.owner.nodes.fileOf(d));
    return keep(this, "declaringFiles", files);
  }
  /** See `declaredOnceAt` there. */
  get declarationPlaces(): readonly number[] {
    return this.seven.declarations.map((d) => d.index);
  }
  get valueDeclaration(): ts.Declaration | undefined {
    const { valueDeclaration: handle } = this.seven;
    const node = handle && (this.owner.nodes.from(handle) as ts.Declaration | undefined);
    const own = node && isJSDocOverload(node) ? this.declarations?.[0] : node;
    return keep(this, "valueDeclaration", own);
  }
  get parent(): ts.Symbol | undefined {
    return keep(this, "parent", this.objects.symbol(this.fetch("getParent")));
  }
  get members(): ts.SymbolTable | undefined {
    return this.table("members", "getMembers");
  }
  get exports(): ts.SymbolTable | undefined {
    return this.table("exports", "getExports");
  }
  /** What the checker computed about a symbol that has no declaration of its own. */
  get links(): { checkFlags: number } | undefined {
    if (!(this.flags & ts.SymbolFlags.Transient)) return undefined;
    return { checkFlags: this.objects.checkFlags(this.seven.checkFlags) };
  }

  private table(
    name: "members" | "exports",
    method: "getMembers" | "getExports"
  ): ts.SymbolTable | undefined {
    const table = new Map<ts.__String, ts.Symbol>();
    for (const [key, symbol] of this.fetch<ReadonlyMap<string, Symbol7>>(method)) {
      table.set(key as ts.__String, this.objects.symbol(symbol)!);
    }
    return keep(this, name, table.size > 0 ? table : undefined);
  }
  private fetch<T>(method: "getParent" | "getMembers" | "getExports"): T {
    const { seven } = this;
    return this.owner.questions.ask(method, [seven], () => seven[method]() as T);
  }
}

class ProjectSignature {
  private readonly owner: Owner;

  constructor(
    private readonly objects: Objects,
    private readonly seven: Signature7
  ) {
    this.owner = objects.owner;
  }

  get checker(): ts.TypeChecker {
    return this.owner.checker;
  }
  get declaration(): ts.SignatureDeclaration | undefined {
    const { declaration: handle } = this.seven;
    const node = handle && (this.owner.nodes.from(handle) as ts.SignatureDeclaration);
    return keep(this, "declaration", node);
  }
  /** See `declaringFileOf` of `@typesugar/core`. */
  get declaringFile(): ts.SourceFile | undefined {
    const { declaration: handle } = this.seven;
    return handle && this.owner.nodes.fileOf(handle);
  }
  /** See `hasRestParameter` there. */
  get hasRestParameter(): boolean {
    return this.seven.hasRestParameter;
  }
  get parameters(): ts.Symbol[] {
    return keep(this, "parameters", this.objects.symbols(this.fetch("getParameters")));
  }
  get typeParameters(): ts.TypeParameter[] | undefined {
    const types = this.objects.types(this.fetch<readonly Type7[]>("getTypeParameters"));
    return keep(this, "typeParameters", types.length > 0 ? types : undefined);
  }
  get thisParameter(): ts.Symbol | undefined {
    return this.objects.symbol(this.fetch("getThisParameter"));
  }
  get target(): ts.Signature | undefined {
    return this.objects.signature(this.fetch("getTarget"));
  }
  getTypeParameterAtPosition(position: number): ts.Type {
    const { seven, objects } = this;
    const type = this.owner.questions.ask("getTypeParameterAtPosition", [seven, position], () =>
      seven.getTypeParameterAtPosition(position)
    );
    return objects.type(type)!;
  }

  private fetch<T>(
    method: "getParameters" | "getTypeParameters" | "getThisParameter" | "getTarget"
  ): T {
    const { seven } = this;
    return this.owner.questions.ask(method, [seven], () => seven[method]() as T);
  }
}

// What TypeScript 6's declarations say a type can have, and what its methods keep on an object.
complete(ProjectType, "type", objectAllocator.getTypeConstructor(), [
  "pattern",
  "debugIntrinsicName",
]);
complete(ProjectSymbol, "symbol", objectAllocator.getSymbolConstructor(), [
  ...["globalExports", "documentationComment", "tags"],
  ...["contextualGetAccessorDocumentationComment", "contextualSetAccessorDocumentationComment"],
  ...["contextualGetAccessorTags", "contextualSetAccessorTags"],
]);
complete(ProjectSignature, "signature", objectAllocator.getSignatureConstructor(), [
  ...["documentationComment", "jsDocTags"],
]);

/** The objects of one program. */
export class Objects {
  private readonly typeOf = new Map<Type7, ts.Type>();
  private readonly symbolOf = new Map<Symbol7, ts.Symbol>();
  private readonly localOf = new Map<ts.Symbol, ts.Symbol>();
  private readonly signatureOf = new Map<Signature7, ts.Signature>();
  readonly objectFlags: (flags: number) => ts.ObjectFlags;
  readonly checkFlags: (flags: number) => number;

  constructor(
    readonly owner: Owner,
    sync: Api["sync"]
  ) {
    const { CheckFlags } = ts as unknown as { CheckFlags: Record<string, number> };
    this.objectFlags = translator(sync.ObjectFlags, ts.ObjectFlags);
    this.checkFlags = translator(sync.CheckFlags, CheckFlags);
  }

  type(seven: Type7): ts.Type;
  type(seven: Type7 | undefined): ts.Type | undefined;
  type(seven: Type7 | undefined): ts.Type | undefined {
    if (!seven) return undefined;
    let type = this.typeOf.get(seven);
    if (!type) {
      type = new ProjectType(this, seven as AnyType7) as unknown as ts.Type;
      this.typeOf.set(seven, type);
    }
    return type;
  }
  /** Another object for the same type, with a name of its own. */
  typeNamed(seven: Type7, intrinsicName: string): ts.Type {
    const type = new ProjectType(this, seven as AnyType7);
    Object.defineProperty(type, "intrinsicName", { value: intrinsicName });
    return type as unknown as ts.Type;
  }
  symbol(seven: Symbol7): ts.Symbol;
  symbol(seven: Symbol7 | undefined): ts.Symbol | undefined;
  symbol(seven: Symbol7 | undefined): ts.Symbol | undefined {
    if (!seven) return undefined;
    let symbol = this.symbolOf.get(seven);
    if (!symbol) {
      symbol = new ProjectSymbol(this, seven) as unknown as ts.Symbol;
      this.symbolOf.set(seven, symbol);
    }
    return symbol;
  }
  /**
   * The symbol that an exported declaration has in its own file, where it has the name
   * it is written with (`default` is the other one's). As TypeScript 6's binder made it, `bound`.
   */
  localSymbol(exported: ts.Symbol, bound: ts.Symbol): ts.Symbol {
    let symbol = this.localOf.get(bound);
    if (!symbol) {
      symbol = new ProjectSymbol(this, sevenOf(exported)) as unknown as ts.Symbol;
      const { flags, escapedName, name, declarations, valueDeclaration } = bound;
      const own = { flags, escapedName, name, declarations, valueDeclaration };
      const none = { parent: undefined, members: undefined, exports: undefined };
      for (const [key, value] of Object.entries({ ...own, ...none, exportSymbol: exported })) {
        Object.defineProperty(symbol, key, { value, configurable: true });
      }
      this.localOf.set(bound, symbol);
    }
    return symbol;
  }
  signature(seven: Signature7 | undefined): ts.Signature | undefined {
    if (!seven) return undefined;
    let signature = this.signatureOf.get(seven);
    if (!signature) {
      signature = new ProjectSignature(this, seven) as unknown as ts.Signature;
      this.signatureOf.set(seven, signature);
    }
    return signature;
  }
  types = (sevens: readonly Type7[] | undefined): ts.Type[] =>
    (sevens ?? []).map((seven) => this.type(seven));
  symbols = (sevens: readonly Symbol7[] | undefined): ts.Symbol[] =>
    (sevens ?? []).map((seven) => this.symbol(seven));
}

/** 7's object behind one of these. */
export const sevenOf = <T extends Type7 | Symbol7 | Signature7>(
  object: ts.Type | ts.Symbol | ts.Signature
): T => (object as unknown as { seven: T }).seven;

/** Is it one of {@link Objects.localSymbol}? TypeScript 6 has no type for those. */
export const isLocalSymbol = (symbol: ts.Symbol): boolean => Object.hasOwn(symbol, "exportSymbol");

/** Puts what a getter found in its place. */
function keep<T>(object: object, name: string, value: T): T {
  Object.defineProperty(object, name, { value, enumerable: false, configurable: true });
  return value;
}

/** From the numbers of one version's flags to the other's, by their names. */
function translator(from: object, to: object): (flags: number) => number {
  const target = to as Record<string, number | undefined>;
  const single = Object.entries(from as Record<string, number>).flatMap(([name, flag]) => {
    const other = target[name];
    const isSingle = typeof flag === "number" && flag !== 0 && (flag & (flag - 1)) === 0;
    return isSingle && other !== undefined ? [[flag, other]] : [];
  });
  const known = new Map<number, number>();
  return (flags) => {
    let result = known.get(flags);
    if (result === undefined) {
      result = 0;
      for (const [flag, other] of single) if (flags & flag) result |= other;
      known.set(flags, result);
    }
    return result;
  };
}
