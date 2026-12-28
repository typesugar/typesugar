/**
 * Questions about the representation of an `@opaque` type, the type its tag
 * names, answered by TypeScript.
 *
 * The tag is a comment, so the checker of a program has no node, and no type,
 * for it. This makes a second program, P, from the first one's (A's) own
 * SourceFiles, in which every `@opaque` interface has one more property, of
 * the tag's type:
 *
 *     interface Box<A> { readonly value: A; "typesugar representation": A }
 *
 * There the tag means what it does where it is written, whatever syntax it is,
 * and the checker instantiates it: the property of a `Box<string>` is a
 * `string`, and that of an `@opaque Box<string>` leads on to it.
 *
 * P is asked for answers only. Its types and symbols never leave this module,
 * it is never checked or emitted, and nothing else sees its text, so no
 * diagnostic, source map, `.d.ts` or cache can come from it. It is made when a
 * question first needs it, once per program: an edit in the editor or in
 * `watch` makes a new program, and with it a new P, if anything is asked that the
 * edit can have another answer for.
 *
 * A may be another copy of TypeScript's (`tspc` runs `tsc.js`, and the editor
 * its own). Each copy numbers the symbols and nodes it has seen, on the objects
 * themselves, so two copies can't work on one SourceFile. P then has its own
 * parse of every file ({@link isOwnSourceFile}).
 */

import * as ts from "typescript";
import { hasStrictNullChecks, isErrorType } from "./checker-internals.js";
import { isSeenBy, notedFor } from "./kept.js";
import { typeInTag } from "./tag-type.js";
import { declaredRepresentations } from "./type-rewrite-registry.js";
import { hostOfProgram, resolveModuleInProgram } from "./typeclass-ref.js";
import { getOrCreateWeak } from "./weak-cache.js";

const REPRESENTATION = "typesugar representation";

/** What a value has of a property's name. `"open"`: an index signature, or `any`. */
export type HasMember = boolean | "open" | undefined;

/**
 * What reading `value` of an `@opaque` type gives. `reads`:
 *
 * - `"representation"`: the value itself (`m.value` is `m`), and the read is erased;
 * - `"member"`: a member that the representation has (`value: number` on
 *   `@opaque { value: number; currency: string }`), and the read stays.
 *
 * A read stays only when the representation is known to have the member: left
 * where there is none, it gives `undefined`. `problem` is what to report at
 * the declaration:
 *
 * - `"mismatch"`: its declared type is neither the representation's nor the
 *   member's (`value: number` on `@opaque string`);
 * - `"partial"`: it is the member's, and the value can be one without the member
 *   (`value: string` on `@opaque { value: string } | string`), where the read
 *   gives `undefined` or throws;
 * - `"unknown"`: TypeScript has no type for the tag (a name that isn't in scope).
 */
export interface ValueAccessor {
  readonly reads: "representation" | "member";
  readonly problem?: "mismatch" | "partial" | "unknown";
  /** With `"partial"`: its declared type is the whole representation's as well as the member's. */
  readonly isWhole?: boolean;
}

const UNKNOWN: ValueAccessor = { reads: "representation", problem: "unknown" };

/** What P says of `value`, of an `@opaque` interface of `program` with the tag's type `tag`. */
export function askValue(
  program: ts.Program,
  opaque: ts.InterfaceDeclaration,
  tag: string
): ValueAccessor {
  return (
    ask(program, opaque, tag, "value", (probe) => {
      const { checker } = probe;
      const type = probe.declaredType(opaque);
      const whole = type && probe.representationOf(type);
      const property = type && checker.getPropertyOfType(type, "value");
      if (!whole || !property || isErrorType(whole)) return undefined;
      const declared = checker.getTypeOfSymbol(property);
      const own = probe.partsOf(whole).flatMap((t) => {
        const member = checker.getPropertyOfType(t, "value");
        const type = member ? checker.getTypeOfSymbol(member) : openMember(checker, t);
        return type ? [{ type, isDeclared: member !== undefined }] : [];
      });
      if (own.length > 0 && declared.flags & ts.TypeFlags.Any) {
        return { reads: own.some((m) => m.isDeclared) ? "member" : "representation" };
      }
      // What a read of the member gives where there is none: `undefined`, or it throws.
      const isPartial = probe
        .partsOf(whole)
        .some(
          (t) =>
            hasMember(checker, t, "value") === false &&
            (isNullish(t) || !checker.isTypeAssignableTo(checker.getUndefinedType(), declared))
        );
      const member: ValueAccessor = isPartial
        ? { reads: "member", problem: "partial", isWhole: probe.fits[0]!(whole, declared) }
        : { reads: "member" };
      // An `any` is assignable both ways, which says nothing.
      const known = own.filter((m) => !(m.type.flags & ts.TypeFlags.Any));
      for (const fits of probe.fits) {
        const isMember = (m: (typeof own)[number]): boolean => fits(m.type, declared);
        // Of two that fit alike, a member that is declared (`Tree`, with a
        // `value: Tree`), then the representation, then a member of any name.
        if (known.some((m) => m.isDeclared && isMember(m))) return member;
        if (fits(whole, declared)) return { reads: "representation" };
        if (known.some(isMember)) return member;
      }
      if (own.length === 0) return { reads: "representation", problem: "mismatch" };
      return { reads: "member", problem: known.length < own.length ? undefined : "mismatch" };
    }) ?? UNKNOWN
  );
}

/**
 * Has a value of `opaque` a property `name`, for each type its representation
 * can be: an answer, or a number for whatever type parameter `i` stands for.
 * Undefined when that can't be told. With `copied`: has a copy of it (`{ ...x }`)?
 */
export function askMember(
  program: ts.Program,
  opaque: ts.InterfaceDeclaration,
  tag: string,
  name: string,
  copied = false
): readonly (HasMember | number)[] | undefined {
  return ask(program, opaque, tag, `${copied ? "copied " : ""}member ${name}`, (probe) => {
    const type = probe.declaredType(opaque);
    const whole = type && probe.representationOf(type);
    if (!whole || isErrorType(whole)) return undefined;
    const parameters = (type as ts.InterfaceType).typeParameters ?? [];
    return probe.partsOf(whole, parameters).map((t) => {
      const parameter = parameters.indexOf(t as ts.TypeParameter);
      return parameter >= 0 ? parameter : hasMember(probe.checker, t, name, copied);
    });
  });
}

/** `null` or `undefined`, or the index of a type parameter that says whether it can be either. */
export type NullishPart = "null" | "undefined" | number;

/**
 * Which of `null` and `undefined` a value of `opaque` can be at run time.
 * Undefined when that can't be told. Without `strictNullChecks` no type says it,
 * so this asks a P that has it.
 */
export function askNullish(
  program: ts.Program,
  opaque: ts.InterfaceDeclaration,
  tag: string
): readonly NullishPart[] | undefined {
  const question = (probe: Probe): readonly NullishPart[] | undefined => {
    const type = probe.declaredType(opaque);
    const whole = type && probe.representationOf(type);
    if (!whole || isErrorType(whole)) return undefined;
    const parameters = (type as ts.InterfaceType).typeParameters ?? [];
    return probe.partsOf(whole, parameters).flatMap((t): NullishPart[] => {
      const parameter = parameters.indexOf(t as ts.TypeParameter);
      if (parameter >= 0) return [parameter];
      if (t.flags & ts.TypeFlags.Null) return ["null"];
      return t.flags & ts.TypeFlags.Undefined ? ["undefined"] : [];
    });
  };
  const madeStrict = !hasStrictNullChecks(program.getTypeChecker());
  return ask(program, opaque, tag, "nullish", question, { madeStrict });
}

/** The one value the declared type of a constant allows, if it is `null` or `undefined`. */
export function askOnlyValue(
  program: ts.Program,
  opaque: ts.InterfaceDeclaration | ts.TypeAliasDeclaration,
  tag: string,
  constant: ts.VariableDeclaration
): string | undefined {
  const what = `constant ${constant.pos}`;
  const question = (probe: Probe): string | undefined => {
    const there = probe.counterpart(constant, ts.isVariableDeclaration);
    if (!there) return undefined;
    const parts = probe.partsOf(probe.checker.getTypeAtLocation(there.name));
    const [only, ...others] = new Set(
      parts.map((t) => t.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined))
    );
    if (others.length > 0 || !only) return undefined;
    return only === ts.TypeFlags.Null ? "null" : "undefined";
  };
  return ask(program, opaque, tag, what, question, { about: constant.getSourceFile() });
}

/**
 * Has a value of `type` a property of this name, or with `copied`, a spread of
 * it? A checker's own answer, of any program.
 */
export function hasMember(
  checker: ts.TypeChecker,
  type: ts.Type,
  name: string,
  copied = false
): HasMember {
  if (copied && isCopiedEmpty(checker, type)) return false;
  if (checker.getPropertyOfType(type, name)) return true;
  if (openMember(checker, type)) return "open";
  // A type that depends on a type parameter (`Partial<A>`) may have it once that is known.
  const objectFlags = (type as ts.ObjectType).objectFlags ?? 0;
  const isOpenMapping =
    (objectFlags & ts.ObjectFlags.Mapped) !== 0 && checker.getPropertiesOfType(type).length === 0;
  const depends = (t: ts.Type): boolean =>
    (t.flags & ts.TypeFlags.Instantiable) !== 0 || (t.isIntersection() && t.types.some(depends));
  return isOpenMapping || depends(type) ? undefined : false;
}

/** Has `{ ...x }` no named member, for an `x` of this type? A primitive's and an array's aren't its own. */
function isCopiedEmpty(checker: ts.TypeChecker, type: ts.Type): boolean {
  const primitive =
    ts.TypeFlags.StringLike |
    ts.TypeFlags.NumberLike |
    ts.TypeFlags.BigIntLike |
    ts.TypeFlags.BooleanLike |
    ts.TypeFlags.ESSymbolLike |
    ts.TypeFlags.VoidLike |
    ts.TypeFlags.Null;
  return (type.flags & primitive) !== 0 || checker.isArrayType(type) || checker.isTupleType(type);
}

/** The type of a member of any name, if `type` allows that. */
function openMember(checker: ts.TypeChecker, type: ts.Type): ts.Type | undefined {
  if (type.flags & ts.TypeFlags.Any) return type;
  return checker.getIndexTypeOfType(type, ts.IndexKind.String);
}

function isNullish(type: ts.Type): boolean {
  return (type.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined)) !== 0;
}

// ---------------------------------------------------------------------------
// P
// ---------------------------------------------------------------------------

type Representations = ReadonlyMap<ts.InterfaceDeclaration, string>;

type Probes = WeakMap<ts.Program, { tags: Representations; probe: Probe | undefined }>;
const ownProbes: Probes = new WeakMap();
/** Those with `strictNullChecks`, of programs without it. */
const strictProbes: Probes = new WeakMap();

/**
 * `question`'s answer; undefined, with a warning, when TypeScript fails on it.
 * `opaque` and `tag` are what is asked about, in case no provider names it.
 *
 * An answer is kept over an edit that the file of `opaque`, or `about`, can't see: most are about an
 * installed file, and P takes as long to make as the rest of what an edit needs of one. `what` tells
 * the questions about a type apart.
 */
function ask<T extends string | boolean | readonly unknown[] | ValueAccessor>(
  program: ts.Program,
  opaque: ts.InterfaceDeclaration | ts.TypeAliasDeclaration,
  tag: string,
  what: string,
  question: (probe: Probe) => T | undefined,
  { madeStrict = false, about = opaque.getSourceFile() } = {}
): T | undefined {
  const probes = madeStrict ? strictProbes : ownProbes;
  const find = (): T | undefined => {
    let made = probes.get(program);
    if (!made || (ts.isInterfaceDeclaration(opaque) && !made.tags.has(opaque))) {
      const tags = new Map(made?.tags ?? declaredTags(program));
      if (ts.isInterfaceDeclaration(opaque) && !tags.has(opaque)) tags.set(opaque, tag);
      probes.set(program, (made = { tags, probe: undefined }));
      made.probe = new Probe(program, tags, madeStrict ? { strictNullChecks: true } : {});
    }
    // One that couldn't be made was reported then.
    return made.probe && question(made.probe);
  };
  const { fileName } = opaque.getSourceFile();
  const asked = ["representation", fileName, opaque.name.text, opaque.pos, tag, what, madeStrict];
  try {
    const tags = () => probes.get(program)?.tags ?? new Map();
    return keepWithTags(program, JSON.stringify(asked), about.fileName, find, tags);
  } catch (error) {
    failed.add(program);
    console.warn(
      `[typesugar] could not ask TypeScript about the type in the @opaque tag of ` +
        `'${opaque.name.text}' in ${opaque.getSourceFile().fileName}: ` +
        `${error instanceof Error ? error.message : String(error)}`
    );
    return undefined;
  }
}

const declaredIn = new WeakMap<ts.Program, Representations>();
const declaredTags = (program: ts.Program): Representations =>
  getOrCreateWeak(declaredIn, program, () => declaredRepresentations(program));

/** Programs that TypeScript failed to answer something about. */
const failed = new WeakSet<ts.Program>();

/**
 * {@link keepFor}, for an answer that may rest on what `@opaque` tags mean. A tag can name a module
 * that `program` doesn't have (`import("./stats.js").Stats`), or that who keeps answers doesn't know
 * its file to rest on ({@link isSeenBy}). P has it, but an edit to it goes unnoticed, so nothing is
 * kept then. Nor is what was found after a failure, which has been reported.
 */
export function keepWithTags<T>(
  program: ts.Program,
  what: string,
  fileName: string,
  find: () => T,
  tags: () => Representations = () => declaredTags(program)
): T {
  const kept = notedFor<Kept<T>>(program)(what, fileName);
  const { last } = kept;
  if (last?.modules.every((named) => leadsTo(program, named) === named.to)) return last.answer;
  // An edit from here on may go unnoticed for the last one, also when its modules are back.
  kept.last = undefined;
  const answer = find();
  if (failed.has(program)) return answer;
  const modules = modulesInTags(program, tags());
  if (modules.every(({ to }) => to !== undefined)) kept.last = { answer, modules };
  return answer;
}

/** An answer, with what it rests on besides what the file it is about can see. */
interface Kept<T> {
  readonly answer: T;
  readonly modules: readonly NamedModule[];
}

/** A module that a tag in the file `from` names, and where it {@link leadsTo}. */
interface NamedModule {
  readonly from: string;
  readonly name: string;
  readonly to: string | undefined;
}

/** The file of the program, if there is one that `from` is known to rest on. */
function leadsTo(
  program: ts.Program,
  { from, name }: Pick<NamedModule, "from" | "name">
): string | undefined {
  const file = program.getSourceFile(from);
  const to = file && resolveModuleInProgram(program, name, file);
  return to && isSeenBy(program, file, to) ? to.fileName : undefined;
}

function modulesInTags(program: ts.Program, tags: Representations): NamedModule[] {
  const found: NamedModule[] = [];
  for (const [declaration, comment] of tags) {
    const type = comment.includes("import") ? typeInTag(comment)?.node : undefined;
    const from = declaration.getSourceFile().fileName;
    const visit = (node: ts.Node): void => {
      if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
        const { literal } = node.argument;
        const name = ts.isStringLiteral(literal) ? literal.text : "";
        // With a `resolution-mode` it can lead elsewhere than an import in this file does.
        const to = node.attributes ? undefined : leadsTo(program, { from, name });
        found.push({ from, name, to });
      }
      ts.forEachChild(node, visit);
    };
    if (type) visit(type);
  }
  return found;
}

class Probe {
  readonly checker: ts.TypeChecker;
  private readonly P: ts.Program;
  private readonly added: Insertions;

  constructor(program: ts.Program, tags: Representations, options: ChangedOptions) {
    this.added = insertionsOf(tags);
    this.P = programWithInsertions(program, this.added, options);
    this.checker = this.P.getTypeChecker();
  }

  /** The type `declaration`, a node of A's, declares in P. */
  declaredType(declaration: ts.InterfaceDeclaration): ts.Type | undefined {
    const there = this.counterpart(declaration, ts.isInterfaceDeclaration);
    const symbol = there && this.checker.getSymbolAtLocation(there.name);
    return symbol && this.checker.getDeclaredTypeOfSymbol(symbol);
  }

  /** The type of the tag, over `type`'s arguments. */
  representationOf(type: ts.Type): ts.Type | undefined {
    if (type.flags & ts.TypeFlags.Any) return undefined;
    const property = this.checker.getPropertyOfType(type, REPRESENTATION);
    return property && this.checker.getTypeOfSymbol(property);
  }

  /**
   * The types a value of `type` can be at run time: a union's members, and for
   * an `@opaque` one what it is represented by, down to the innermost. Not
   * past `parameters`.
   */
  partsOf(type: ts.Type, parameters: readonly ts.Type[] = []): ts.Type[] {
    const parts = new Set<ts.Type>();
    const seen = new Set<ts.Type>();
    const walk = (t: ts.Type): void => {
      if (seen.has(t)) return;
      seen.add(t);
      if (t.isUnion()) return t.types.forEach(walk);
      const representation = parameters.includes(t) ? undefined : this.representationOf(t);
      if (representation) walk(representation);
      else parts.add(t);
    };
    walk(type);
    return [...parts];
  }

  /** Ways a type can be the declared one, the closest first. */
  readonly fits: readonly ((type: ts.Type, declared: ts.Type) => boolean)[] = [
    (a, b) => this.isAssignable(a, b) && this.isAssignable(b, a),
    (a, b) => this.isAssignable(a, b),
    (a, b) => this.isAssignable(b, a),
    // `A | null` declared as `A | undefined`.
    (a, b) =>
      this.partsOf(a).some((x) =>
        this.partsOf(b).some(
          (y) => this.checker.isTypeAssignableTo(x, y) || this.checker.isTypeAssignableTo(y, x)
        )
      ),
  ];

  /** Is `a` a `b`, as declared or as each is at run time? */
  private isAssignable(a: ts.Type, b: ts.Type): boolean {
    const { checker } = this;
    if (checker.isTypeAssignableTo(a, b)) return true;
    const to = this.partsOf(b);
    return this.partsOf(a).every((x) => to.some((y) => checker.isTypeAssignableTo(x, y)));
  }

  /**
   * The node of P, of the kind that `is` tells, for a node of A: the same one in
   * a file they share, else the one in the same place. Only the position is
   * taken from A's node, which another copy of TypeScript may have made.
   */
  counterpart<T extends ts.Node>(node: T, is: (n: ts.Node) => n is T): T | undefined {
    const file = node.getSourceFile();
    const there = this.P.getSourceFile(file.fileName);
    if (!there || there === file) return there && node;
    const moved = (position: number): number =>
      (this.added.get(file) ?? []).reduce(
        (sum, { at, text }) => (at < position ? sum + text.length : sum),
        position
      );
    const [pos, end] = [moved(node.pos), moved(node.end)];
    const find = (n: ts.Node): T | undefined => {
      if (n.pos > pos || n.end < end) return undefined;
      return n.pos === pos && n.end === end && is(n) ? n : ts.forEachChild(n, find);
    };
    return find(there);
  }
}

/** The text added to each of a program's files, and where. */
export type Insertions = ReadonlyMap<ts.SourceFile, readonly Insertion[]>;

interface Insertion {
  readonly at: number;
  readonly text: string;
}

function insertionsOf(tags: Representations): Insertions {
  const added = new Map<ts.SourceFile, { at: number; text: string }[]>();
  for (const [declaration, comment] of tags) {
    const tag = typeInTag(comment);
    if (!tag) continue; // Reported by the macro.
    const file = declaration.getSourceFile();
    const at = declaration.end - 1; // its closing brace
    if (file.text[at] !== "}") continue;
    const text = `\n${JSON.stringify(REPRESENTATION)}: ${tag.text}\n`;
    added.set(file, [...(added.get(file) ?? []), { at, text }]);
  }
  return added;
}

/**
 * Did this copy of TypeScript make `file`? Another's can't go into a program
 * made here. TypeScript doesn't document how to tell; if it no longer lets us,
 * no file counts as our own, which is slower but right.
 */
export function isOwnSourceFile(file: ts.SourceFile): boolean {
  const { objectAllocator } = ts as unknown as {
    objectAllocator?: { getSourceFileConstructor?(): new () => ts.SourceFile };
  };
  const SourceFile = objectAllocator?.getSourceFileConstructor?.();
  return SourceFile !== undefined && file instanceof SourceFile;
}

function withText(file: ts.SourceFile, insertions: readonly Insertion[]): string {
  return [...insertions]
    .sort((a, b) => b.at - a.at)
    .reduce((text, { at, text: added }) => text.slice(0, at) + added + text.slice(at), file.text);
}

/** This copy's parse of another's file. An edit changes few of a program's files. */
const reparsed = new WeakMap<ts.SourceFile, ts.SourceFile>();

/** What a program keeps of the host it was made with (internal to TypeScript). */
type HostOfProgram = Pick<ts.CompilerHost, "fileExists" | "readFile" | "directoryExists"> & {
  realpath?: ts.CompilerHost["realpath"];
  useCaseSensitiveFileNames(): boolean;
  getCanonicalFileName(fileName: string): string;
};

/** What a SourceFile keeps of how it was made (internal to TypeScript). */
interface MadeSourceFile extends ts.SourceFile {
  redirectInfo?: { unredirected: ts.SourceFile };
  scriptKind?: ts.ScriptKind;
  version?: string;
  packageJsonLocations?: readonly string[];
  packageJsonScope?: unknown;
}

type ChangedOptions = Pick<ts.CompilerOptions, "strictNullChecks">;
type MakeProgram = (
  texts: ReadonlyMap<string, string>,
  changed: ChangedOptions,
  more: readonly string[]
) => ts.Program;
const makers = new WeakMap<ts.Program, MakeProgram>();

/**
 * Has `make` make the programs with other texts of some of `program`'s files, by name, with
 * `changed` options and `more` files: for a program whose checker isn't this copy of TypeScript's.
 */
export function registerProgramWithTexts(program: ts.Program, make: MakeProgram): void {
  makers.set(program, make);
}

/**
 * A program of `A`'s files, options (but for `changed`) and resolutions, with text added to some
 * files. Those are parsed for it, one with nothing added too (`[]`), so that its
 * nodes and symbols are this program's own. The others are A's. `more` are files to have besides.
 */
export function programWithInsertions(
  A: ts.Program,
  added: Insertions,
  changed: ChangedOptions = {},
  more: readonly string[] = []
): ts.Program {
  const make = makers.get(A);
  if (make) {
    const texts = [...added].map(([file, list]) => [file.fileName, withText(file, list)] as const);
    return make(new Map(texts), changed, more);
  }
  const isOwn = A.getSourceFiles().every(isOwnSourceFile);
  const kept = A as unknown as HostOfProgram;
  // How that host resolves imports, which the program doesn't keep.
  const resolver = hostOfProgram(A) as Partial<ts.CompilerHost> | undefined;
  const libs = A.getSourceFiles().find((f) => A.isSourceFileDefaultLibrary(f))?.fileName ?? "";
  const libDirectory = libs.slice(0, libs.lastIndexOf("/"));
  const host: ts.CompilerHost = {
    getSourceFile(fileName, languageVersionOrOptions) {
      const known = A.getSourceFile(fileName) as MadeSourceFile | undefined;
      const file = (known?.redirectInfo?.unredirected ?? known) as MadeSourceFile | undefined;
      const insertions = file && added.get(file);
      if (file && !insertions) {
        const own = isOwn ? file : reparsed.get(file);
        if (own) return own;
      }
      // A module that only a tag names (`import("./stats.js").Stats`) isn't in A.
      const text = file ? withText(file, insertions ?? []) : kept.readFile(fileName);
      if (text === undefined) return undefined;
      const options =
        typeof languageVersionOrOptions === "object" && file
          ? { ...languageVersionOrOptions, impliedNodeFormat: file.impliedNodeFormat }
          : languageVersionOrOptions;
      const made: MadeSourceFile = ts.createSourceFile(
        fileName,
        text,
        options,
        true,
        file?.scriptKind
      );
      made.version = file?.version;
      if (file && !insertions) reparsed.set(file, made);
      return made;
    },
    resolveModuleNames: resolver?.resolveModuleNames?.bind(resolver),
    resolveModuleNameLiterals: resolver?.resolveModuleNameLiterals?.bind(resolver),
    fileExists: (f) => A.getSourceFile(f) !== undefined || kept.fileExists(f),
    readFile: (f) => A.getSourceFile(f)?.text ?? kept.readFile(f),
    directoryExists: kept.directoryExists && ((d) => kept.directoryExists!(d)),
    realpath: kept.realpath,
    getDefaultLibLocation: () => libDirectory,
    getDefaultLibFileName: (options) => `${libDirectory}/${ts.getDefaultLibFileName(options)}`,
    getCurrentDirectory: () => A.getCurrentDirectory(),
    getCanonicalFileName: (f) => kept.getCanonicalFileName(f),
    useCaseSensitiveFileNames: () => kept.useCaseSensitiveFileNames(),
    getNewLine: () => "\n",
    writeFile: () => {},
  };

  // Making a program sets these on every file, the shared ones included.
  const shared = isOwn ? (A.getSourceFiles() as readonly MadeSourceFile[]) : [];
  const before = shared.map((f) => [f.packageJsonLocations, f.packageJsonScope] as const);
  try {
    return ts.createProgram({
      rootNames: [...A.getRootFileNames(), ...more],
      options: { ...A.getCompilerOptions(), ...changed },
      projectReferences: A.getProjectReferences(),
      host,
      oldProgram: isOwn ? A : undefined,
    });
  } finally {
    shared.forEach((f, i) => ([f.packageJsonLocations, f.packageJsonScope] = before[i]!));
  }
}
