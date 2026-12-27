/**
 * Calls of extensions, written as the calls of functions that they are: `p.same(q)` is
 * `same(p, q)` in the text that TypeScript parses.
 *
 * Which instance goes to an `= implicit()` parameter is decided by what TypeScript infers for the
 * call: `A` in `same<A>(self: A, other: A, E: Eq<A> = implicit())`. For `p.same(q)` it infers
 * nothing, as it knows no such method, and a call that the transformer makes is none that it can
 * be asked about. So the call is in the program as one of the function, and gets what that gets.
 *
 * All calls of extensions are, not only those with such a parameter: `const z = p.copy()` and
 * `if (u.isCat())` leave a type, and by that the calls after them get their instances, here and
 * in the files that import `z`.
 *
 * It is a rewrite of the text (CLAUDE.md), as the one of label expressions is, for the same
 * reason: it has to be there before the program is. What each call is comes from the types of the
 * program before, by the choices of the transformer's own rewrite (rewriting.ts). A type that
 * is known only once another call is written (`xs.kept().same(ys)`) needs one more program, and
 * so does one that is another then: `if (u.isCat()) u.same(q)`.
 *
 * A call also gets the instance that TypeScript needs to know its types: `nodeList(links)` is
 * `nodeList(links, linksGraph)`, where only `GraphLike<Links, number, Link>` says that the nodes
 * are numbers (`@typesugar/macros`, deciding-instances.ts). The transformer takes it out again.
 *
 * `it?.same(q)` is written as its checked text (chain-start.ts), and the transformer makes the
 * JavaScript of it (optional-chain.ts, by written-calls.ts).
 */

import * as ts from "typescript";
import {
  FileBindingCache,
  forEachDescendant,
  isInOptedOutScope,
  isOptionalLink,
  linkedType,
  type ChainLink,
  type MacroDefinition,
  type MacroContext,
  type OfferedMethod,
  type RawSourceMap,
  skipNonNull,
} from "@typesugar/core";
import {
  argumentTexts,
  askingContext,
  assignedType,
  calledFunctionName,
  type Deciding,
  decidingInstances,
  type FillableCall,
  madeTypes,
  recordAddedText,
  type ResolvedInstance,
  takesDecidingInstance,
  unknownPlaces,
  chooseExtensionMatch,
  activatedMethodTypeclasses,
  constantForMethod,
  typeclassesOfMethod,
  type ExtensionCalls,
  extensionCallSite,
  type ExtensionCallSite,
  extensionCallsOf,
  importClauseBindings,
  isMethodCall,
  localExtensionDeclarations,
  takesInstance,
  type MethodCall,
  operatorActivation,
  type Receiver,
} from "@typesugar/macros";
import { ChainTypes, chainLinkText, type CheckedStart, isCutShort } from "./chain-start.js";
import { filesThatMayAsk } from "./deciding-files.js";
import { resolveMacroFromSymbol, startsMacroChain } from "./import-resolution.js";
import {
  companionFor,
  companionModuleSpecifier,
  companionType,
  programTypeRewrites,
} from "./rewriting.js";
import { encodeMappings, type SourceSegment } from "./source-map-utils.js";
import { isDirective, isJavaScript } from "./transformer-utils.js";
import { recordWrittenCalls, type WrittenChain } from "./written-calls.js";

/** The function that a call is written as one of. */
interface Callee {
  /** `same`, or `ops` for `ops.same`. */
  readonly root: string;
  readonly member?: string;
  /** For an instance, whose method an import offers. */
  readonly offers?: OfferedMethod;
}

type Answer =
  | Callee
  /** No extension's, or for the transformer to say what is wrong with it. */
  | "none"
  /** TypeScript has no type for what it is called on, so far. */
  | "unknown";

/**
 * How often a call can be found to be one of another function, or to need other instances: that of
 * `x = x.flip()` in a loop could go on. A check that finds fewer such calls than the last one doesn't
 * count.
 */
const MAX_CHANGES = 4;

/** A piece of the written text. */
interface Piece {
  readonly text: string;
  /** Where it is from: each character of a copy, or all of what is `made` for the place. */
  readonly from: number;
  /** Where what it is written for ends in the source, where that is something. */
  readonly to?: number;
  readonly kind: "copy" | "moved" | "made";
  readonly at: number;
}

export interface WrittenFile {
  /** The text that the calls were found in. */
  readonly original: string;
  readonly source: string;
  readonly sourceMap: RawSourceMap;
}

interface KnownFile {
  /** What it has in the program, and what it had in the one before. */
  text: string;
  before?: string;
  readonly calls?: CallsOfFile;
}

/** A call that can still get an instance. */
interface OpenCall {
  /** In the file of the program. */
  readonly node: FillableCall;
  /** Can no other call that gets an instance still say something of its arguments? */
  readonly isReady: boolean;
  /** Gives it the instances that it needs by the types there are. The `last` time, also for types that aren't known. */
  ask(last?: boolean): void;
  /** Has the next program ignore what it gives, once, if that can say its own arguments ({@link callsInLoops}). */
  ignore(): void;
}

interface FileSearch {
  readonly known: KnownFile;
  readonly calls: CallsOfFile;
  readonly search: CallSearch;
}

/**
 * The files of a build whose extension calls are written as calls of functions. A new one for
 * each build: what the calls are depends on every file.
 */
export class FunctionCalls {
  private readonly files = new Map<string, KnownFile>();
  private isPrepared = false;
  /** What the last {@link check} found. */
  private lastDoubts: readonly string[] = [];

  constructor(
    private readonly isProjectFile: (file: ts.SourceFile) => boolean,
    /** Loads the macros of the program: `extend(p)` is no value to call a function with. */
    private readonly prepare: () => void
  ) {}

  /**
   * The files with calls that `program` tells the function of and that aren't written yet.
   * The next program is to have those texts. None: `program` is the last one.
   */
  next(program: ts.Program): Map<ts.SourceFile, WrittenFile> {
    const found = new Map<ts.SourceFile, WrittenFile>();
    const searches = this.searchesIn(program);
    const isIgnoring = searches.some(({ calls }) => calls.isIgnoring);
    for (const { calls, search } of searches) calls.start(search, isIgnoring);
    this.findInstances(searches, isIgnoring);
    for (const { known, calls, search } of searches) {
      const written = calls.finish(search);
      if (!written) continue;
      known.before = known.text;
      known.text = written.source;
      found.set(search.file, written);
    }
    return found;
  }

  /**
   * Finds the instances that calls need for their types. A call is asked once the types of its
   * arguments are known: `kind(first(xs))` after `first(xs)`, which is `unknown` until it has its
   * own. Where that gives nothing new, the others are asked too, the outer ones first: they can say
   * the parameters of a callback in them. One that was asked too early is asked again at the end.
   */
  private findInstances(searches: readonly FileSearch[], isIgnoring: boolean): void {
    const hasChanged = (): boolean => searches.some(({ calls }) => calls.hasChanged);
    let open = searches.flatMap(({ calls, search }) => calls.openIn(search, isIgnoring));
    for (const one of open) if (one.isReady) one.ask();
    if (!hasChanged()) for (const one of open) one.ignore();
    while (open.length > 0 && !hasChanged()) {
      const nodes = new Set<ts.Node>(open.map(({ node }) => node));
      const [inner, outer] = partition(open, ({ node }) => isInOneOf(nodes, node));
      for (const one of outer) one.ask(true);
      open = inner;
    }
    if (!hasChanged()) for (const { calls } of searches) calls.stopIgnoring();
    if (!hasChanged()) this.check(searches);
  }

  /**
   * Has the calls asked again that seem to need other instances now. A type can hide that it wasn't
   * known, and calls that are asked at once can rest on each other: each time, the next one of a chain
   * gets the right instance. If the same ones seem to need the same again, they don't.
   */
  private check(searches: readonly FileSearch[]): void {
    const doubts = searches.flatMap(({ calls, search }) => calls.doubtsIn(search));
    const texts = doubts.map((doubt) => doubt.text).sort();
    const last = this.lastDoubts;
    this.lastDoubts = texts;
    if (texts.join("\n") === last.join("\n")) return;
    const areFewer = texts.length < last.length;
    for (const doubt of doubts) doubt.takeOut(areFewer);
  }

  private callsOf(program: ts.Program, file: ts.SourceFile): CallsOfFile | undefined {
    const named = methodCallsOf(file);
    const names = named.size > 0 ? extensionNames(program, file, named) : [];
    const methods = [...names].flatMap((name) => named.get(name) ?? []);
    const asks = asksOf(program, file);
    if (methods.length === 0 && asks.length === 0) return undefined;
    if (!this.isPrepared) this.prepare();
    this.isPrepared = true;
    return CallsOfFile.in(program, file, methods, asks);
  }

  /** The files of `program` that have such calls. */
  private searchesIn(program: ts.Program): FileSearch[] {
    const searches: FileSearch[] = [];
    const files = program.getSourceFiles().filter(this.isProjectFile);
    // Before anything else is asked: a file can have the type of another one's function.
    for (const file of files) resolveInOrder(program.getTypeChecker(), file);
    for (const file of files) {
      let known = this.files.get(file.fileName);
      // Another text than it was given: the file was saved in between.
      if (known?.text !== file.text) {
        if (known?.before === file.text) {
          throw new Error(
            `typesugar can't give TypeScript the text that it wrote for ${file.fileName}`
          );
        }
        known = { text: file.text, calls: this.callsOf(program, file) };
        this.files.set(file.fileName, known);
      }
      const { calls } = known;
      if (calls) searches.push({ known, calls, search: calls.searchIn(program, file) });
    }
    return searches;
  }
}

/** The start of a chain, and what tells it from another. */
interface Start {
  readonly start: CheckedStart | undefined;
  readonly text: string | undefined;
}

/** An instance as a call has it in the text: `near(undefined!)`, by the `name` `near`. */
interface WrittenInstance {
  readonly name: string;
  /** For one that a function makes: what it is called with, and the types that the call asks for. */
  readonly made?: { readonly args: string; readonly types: string | undefined };
  /** Are its types in the text? */
  readonly hasTypes?: boolean;
}

/** The place of a parameter whose instance isn't decided this way. */
const NO_INSTANCE: WrittenInstance = { name: "undefined" };

function textOf({ name, made, hasTypes }: WrittenInstance): string {
  return made ? `${name}${hasTypes ? `<${made.types}>` : ""}${made.args}` : name;
}

/** The instances of a call, up to the last that it has. */
interface CallInstances {
  readonly all: readonly WrittenInstance[];
  /** What the types of its arguments were when it got those ({@link argumentTexts}). */
  readonly argumentTypes: readonly (string | undefined)[];
}

/** A call that seems to need other instances than it has. */
interface Doubt {
  /** The call, what it seems to need, and the types that it got its instances by. */
  readonly text: string;
  /** Takes the instances out, for it to be asked again, or gives it the others. That counts as a change unless it `isFree`. */
  takeOut(isFree: boolean): void;
}

/** What is known of a call that had its instances taken out. */
interface TakenOut {
  /**
   * The places in its arguments that were still unknown when every call had its instances. No call can
   * say them, so it doesn't wait for them.
   */
  readonly neverKnown: readonly string[];
  /**
   * The types of its arguments that it was asked by too early. A type can hide that it isn't known yet:
   * `typeof a === "string"` makes a `string` of the `unknown` that a call without its instance gives.
   */
  readonly wrongTypes: string | undefined;
}

/** What a call asks for, whether its text has the types or not. */
function wantedText(all: readonly WrittenInstance[]): string {
  return all.map((one) => textOf({ ...one, hasTypes: true })).join(", ");
}

/** The calls of a file that are written in another way, by the text that they were found in. */
class CallsOfFile {
  private readonly callees = new Map<MethodCall, Callee>();
  /** How the chain after a `?.` starts, by the link with it. */
  private readonly starts = new Map<ChainLink, Start>();
  private readonly changeCounts = new Map<ts.Node, number>();
  /** The instances that calls get for their types ({@link decidingInstances}). */
  private readonly instances = new Map<FillableCall, CallInstances>();
  /** The calls that had their instances taken out, as of the last time. */
  private readonly takenOut = new Map<FillableCall, TakenOut>();
  /**
   * The calls that can say their own arguments, while TypeScript has to ignore that. For
   * `xs.push(next(xs[0]))` in a loop, `next` gives `unknown` without its instance, and so does `xs[0]`.
   * As `next(xs[0]) as never` it adds nothing, and `xs[0]` has the type that the other values say.
   */
  private readonly ignored = new Set<FillableCall>();
  private readonly wereIgnored = new Set<FillableCall>();
  /** The calls that the next text has written in another way than the last one. */
  private changed = new Set<FillableCall>();
  private text: CallText;

  private constructor(
    private readonly base: ts.SourceFile,
    /** Those that may be of an extension. */
    private readonly calls: readonly MethodCall[],
    /** Those of a function that may need an instance for its types. */
    private readonly asks: readonly FillableCall[],
    private readonly bindings: () => FileBindingCache
  ) {
    this.text = this.textWith([]);
  }

  private textWith(imports: readonly ts.ImportDeclaration[]): CallText {
    const { base, callees, starts, instances, ignored } = this;
    return new CallText(base, callees, starts, instances, ignored, imports);
  }

  static in(
    program: ts.Program,
    file: ts.SourceFile,
    named: readonly MethodCall[],
    asks: readonly FillableCall[]
  ): CallsOfFile {
    let made: FileBindingCache | undefined;
    const bindings = (): FileBindingCache => (made ??= new FileBindingCache(file));
    const search = new CallSearch(program, file, bindings);
    const calls = named.filter((call) => search.canBeExtension(call));
    return new CallsOfFile(file, calls, asks, bindings);
  }

  searchIn(program: ts.Program, file: ts.SourceFile): CallSearch {
    return new CallSearch(program, file, this.bindings);
  }

  /** Has the text a call whose result TypeScript ignores? */
  get isIgnoring(): boolean {
    return this.ignored.size > 0;
  }

  /** Finds what the calls are, by the types that `search` has. Not by those of a program that ignores some. */
  start(search: CallSearch, isIgnoring: boolean): void {
    // Every round has to tell this from what the user wrote.
    const { imports } = this.text;
    if (this.instances.size > 0 || imports) {
      const counts = [...this.instances].map(
        ([call, { all }]) => [this.text.nameOf(call), all.length] as const
      );
      recordAddedText(search.file, { instances: new Map(counts), imports });
    }
    const before = this.changed;
    this.changed = new Set();
    if (!isIgnoring) {
      this.findCallees(search);
      this.findStarts(search);
    }
    for (const call of before) this.addTypes(call, search);
  }

  /** The text for the next program, if it is another one than `search` has. */
  finish(search: CallSearch): WrittenFile | undefined {
    if (this.changed.size > 0) {
      const imports = this.bindings().getPendingImports((name) => this.isUsed(name));
      this.text = this.textWith(imports);
      return { original: this.base.text, ...this.text.written() };
    }
    if (this.callees.size > 0 || this.instances.size > 0) {
      const qualifiers = [...this.callees.values()].flatMap((c) => (c.member ? [c.root] : []));
      recordWrittenCalls(search.file, {
        qualifiers: new Set(qualifiers),
        chains: this.text.chains,
        offered: new Map(
          [...this.callees].flatMap(([call, { offers }]) =>
            offers ? [[this.text.nameOf(call), offers]] : []
          )
        ),
        source: this.base.text,
        rangeOf: (start, end) => this.text.rangeOf(start, end),
      });
    }
    return undefined;
  }

  /** Is `name` in a call that is written? An earlier round can have added an import for another one. */
  private isUsed(name: string): boolean {
    const functions = [...this.callees.values()].map(({ root }) => root);
    const instances = [...this.instances.values()].flatMap(({ all }) =>
      all.map(({ name }) => name)
    );
    // `Money.Join` is in the import of `Money`.
    return [...functions, ...instances].some((written) => written.split(".")[0] === name);
  }

  /** Finds what each call is, by the types there are with the others written. */
  private findCallees(search: CallSearch): void {
    for (const call of this.calls) {
      const before = this.callees.get(call);
      const node = this.nodeOf(call, search);
      if (!node || !this.canChange(call)) continue;
      const answer = before
        ? search.calleeOfWritten(node as ts.CallExpression, call.expression.name.text)
        : search.calleeOf(node as MethodCall);
      if (answer === "unknown") continue;
      // `{ Money.Join }` can't be handed along in the start of a chain (chain-start.ts).
      const isLeft = answer !== "none" && answer.root.includes(".") && isOptionalLink(call);
      const after = answer === "none" || isLeft ? undefined : answer;
      if (after?.root === before?.root && after?.member === before?.member) {
        // What it says of the instance is of this program.
        if (after) this.callees.set(call, after);
        continue;
      }
      this.count(call);
      // One that goes on changing is left as it is, and the transformer says what is wrong with it.
      if (after && this.canChange(call)) this.callees.set(call, after);
      else this.callees.delete(call);
      this.instances.delete(call);
      this.changed.add(call);
    }
  }

  /** Does the next text have another call in it than the last one? */
  get hasChanged(): boolean {
    return this.changed.size > 0;
  }

  /** The calls that can need an instance. An extension's is one of a function once it is written. */
  private mayNeed(): readonly FillableCall[] {
    return [...new Set([...this.asks, ...this.callees.keys()])];
  }

  /** Those of them that have none, or that have a callback which got nothing known. */
  openIn(search: CallSearch, isIgnoring: boolean): OpenCall[] {
    const open: OpenCall[] = [];
    for (const call of this.mayNeed()) {
      const isDecided = this.instances.get(call)?.argumentTypes.includes(undefined) === false;
      if (isDecided || this.changed.has(call)) continue;
      const node = this.nodeOf(call, search);
      if (!node || !search.mayAsk(node)) continue;
      open.push({
        node,
        isReady: this.isReady(call, node, search, isIgnoring),
        ask: (last) => this.ask(call, node, search, last),
        ignore: () => this.ignore(call),
      });
    }
    return open;
  }

  private isReady(
    call: FillableCall,
    node: FillableCall,
    { checker }: CallSearch,
    isIgnoring: boolean
  ): boolean {
    const { neverKnown = [], wrongTypes } = this.takenOut.get(call) ?? {};
    const places = unknownPlaces(checker, node, isIgnoring);
    if (places.some((place) => !neverKnown.includes(place))) return false;
    return wrongTypes === undefined || wrongTypes !== argumentTexts(checker, node).join("; ");
  }

  private ignore(call: FillableCall): void {
    if (this.wereIgnored.has(call) || !callsInLoops(this.base).has(call)) return;
    // What a statement starts with says nothing, and a `(` there can go with the line before.
    const statement = ts.findAncestor(call, ts.isStatement);
    if (statement?.getStart(this.base) === call.getStart(this.base)) return;
    this.wereIgnored.add(call);
    this.ignored.add(call);
    this.changed.add(call);
  }

  /** Of the calls that weren't asked again: the last program is to have the types that they give. */
  stopIgnoring(): void {
    for (const call of this.ignored) this.changed.add(call);
    this.ignored.clear();
  }

  private ask(call: FillableCall, node: FillableCall, search: CallSearch, last = false): void {
    if (this.ignored.delete(call)) this.changed.add(call);
    const argumentTypes = argumentTexts(search.checker, node);
    const found = search.instancesFor(node, argumentTypes.includes(undefined) && !last);
    const before = this.instances.get(call)?.all ?? [];
    const all = [...before];
    found.forEach((one, i) => {
      if ((all[i] ?? NO_INSTANCE) === NO_INSTANCE) all[i] = one;
    });
    // Without a new one, the types that it got the others by stay, for `doubtsIn`.
    if (all.every((one, i) => one === before[i])) return;
    this.instances.set(call, { all, argumentTypes });
    this.changed.add(call);
  }

  /**
   * The calls that seem to need other instances now than they have. They can be wrong about that: an
   * instance in a call says something of its types too.
   */
  doubtsIn(search: CallSearch): Doubt[] {
    const doubts: Doubt[] = [];
    for (const [call, { all, argumentTypes }] of this.instances) {
      const node = this.nodeOf(call, search);
      if (!node || !this.canChange(call)) continue;
      const needed = search.instancesFor(node);
      const needs = wantedText(needed);
      const types = argumentTexts(search.checker, node);
      const isSame = argumentTypes.every((type, i) => type === undefined || type === types[i]);
      if (isSame && needs === wantedText(all)) continue;
      doubts.push({
        text: [
          this.base.fileName,
          call.pos,
          call.end,
          needs,
          ...types,
          "by",
          ...argumentTypes,
        ].join("; "),
        takeOut: (isFree) => {
          if (!isFree) this.count(call);
          this.changed.add(call);
          // Without one, it would give `unknown` to itself. What it gives with the one it has can only add a type.
          if (this.wereIgnored.has(call) && needed.length > 0) {
            this.instances.set(call, { all: needed, argumentTypes: types });
            return;
          }
          const neverKnown = unknownPlaces(search.checker, node);
          const wrongTypes = isSame ? undefined : argumentTypes.join("; ");
          this.takenOut.set(call, { neverKnown, wrongTypes });
          this.instances.delete(call);
        },
      });
    }
    return doubts;
  }

  /** Writes the types of the instances of `call`, where TypeScript has made one of other types. */
  private addTypes(call: FillableCall, search: CallSearch): void {
    const node = this.nodeOf(call, search);
    const instances = this.instances.get(call);
    if (!node || !instances || this.changed.has(call)) return;
    const { all } = instances;
    const typed = all.map((one, i) =>
      search.hasOtherTypes(node, one, i) ? { ...one, hasTypes: true } : one
    );
    if (typed.every((one, i) => one === all[i])) return;
    this.instances.set(call, { ...instances, all: typed });
    this.changed.add(call);
  }

  private nodeOf(call: FillableCall, { file }: CallSearch): FillableCall | undefined {
    return callsByName(file).get(this.text.nameOf(call));
  }

  private canChange(node: ts.Node): boolean {
    return (this.changeCounts.get(node) ?? 0) < MAX_CHANGES;
  }

  private count(node: ts.Node): void {
    this.changeCounts.set(node, (this.changeCounts.get(node) ?? 0) + 1);
  }

  /** Finds how the chains of the calls start. */
  private findStarts({ program, file }: CallSearch): void {
    const checker = program.getTypeChecker();
    const typeOf = (e: ts.Expression): ts.Type | undefined => {
      const node = this.text.expressionIn(file, e);
      return node && checker.getTypeAtLocation(node);
    };
    const types = new ChainTypes(program, checker, ts.factory, typeOf, {
      has: (call) => this.callees.has(call as MethodCall),
    });
    for (const [question, call] of lastCalls(this.callees)) {
      if (!this.canChange(question)) continue;
      const { expression: value } = question;
      const started = this.text.last.get(question);
      const written = started && callsByName(file).get(this.text.nameOf(started));
      // Once the start is written, the value is asked about after it, where it is there.
      const isMissing = written !== undefined && isCutShort(checker, written as ts.CallExpression);
      const start = types.checkedStart(call, value, (e) => {
        const type = typeOf(e);
        return type && isMissing && e === value
          ? checker.getNullableType(type, ts.TypeFlags.Undefined)
          : type;
      });
      const text = start && chainLinkText(ts.factory.createIdentifier("f"), start, this.base);
      const before = this.starts.get(question);
      if (before && before.text === text) continue;
      this.starts.set(question, { start, text });
      this.count(question);
      this.changed.add(call);
    }
  }
}

function partition<T>(all: readonly T[], test: (one: T) => boolean): [T[], T[]] {
  const [yes, no]: [T[], T[]] = [[], []];
  for (const one of all) (test(one) ? yes : no).push(one);
  return [yes, no];
}

function isInOneOf(nodes: ReadonlySet<ts.Node>, node: ts.Node): boolean {
  return ts.findAncestor(node.parent, (around) => nodes.has(around)) !== undefined;
}

/** The last call after each `?.`, which has the start of the chain. */
function lastCalls(written: ReadonlyMap<MethodCall, unknown>): Map<ChainLink, MethodCall> {
  const last = new Map<ChainLink, MethodCall>();
  for (const call of written.keys()) {
    const question = questionBefore(call, written);
    const other = question && last.get(question);
    if (question && (!other || other.end < call.end)) last.set(question, call);
  }
  return last;
}

/**
 * The link with the `?.` that decides whether `call` is reached. Not one that is before the `(` of
 * a call in `written`: its function is there.
 */
function questionBefore(
  call: MethodCall,
  written: ReadonlyMap<ts.Node, unknown>
): ChainLink | undefined {
  for (
    let link: ts.Expression = call.expression;
    isOptionalLink(link);
    link = skipNonNull(link.expression)
  ) {
    if (link.questionDotToken && !written.has(link)) return link;
  }
  return undefined;
}

const namedCalls = new WeakMap<ts.SourceFile, ReadonlyMap<string, readonly MethodCall[]>>();

/** The method calls of `file`, by the method's name. */
function methodCallsOf(file: ts.SourceFile): ReadonlyMap<string, readonly MethodCall[]> {
  let named = namedCalls.get(file);
  if (!named) {
    const found = new Map<string, MethodCall[]>();
    forEachDescendant(file, (node) => {
      if (!isMethodCall(node) || !ts.isIdentifier(node.expression.name)) return;
      const name = node.expression.name.text;
      const calls = found.get(name);
      if (calls) calls.push(node);
      else found.set(name, [node]);
    });
    namedCalls.set(file, (named = found));
  }
  return named;
}

/** The calls of `file` whose function may need an instance for its types, or isn't known yet. */
function asksOf(program: ts.Program, file: ts.SourceFile): readonly FillableCall[] {
  // The transformer skips such a file, and would leave them in.
  if (operatorActivation(program, file).tracker.getScope(file.fileName).optedOut) return [];
  if (!filesThatMayAsk(program)(file)) return [];
  const mayAsk = asker(program);
  const checker = program.getTypeChecker();
  // A function that such a call gives is known once that has its instance.
  const isUnknown = (name: ts.Node): boolean => {
    const type = checker.getTypeAtLocation(name);
    return type.getCallSignatures().length === 0 && type.getConstructSignatures().length === 0;
  };
  return [...callsByName(file).values()].filter(
    (call) => mayAsk(call) || isUnknown(calledFunctionName(call)!)
  );
}

/** Tells whether the function of a call may need an instance for its types. */
function asker(program: ts.Program): (call: FillableCall) => boolean {
  const checker = program.getTypeChecker();
  const known = new Map<ts.Symbol, boolean>();
  return (call) => {
    const name = calledFunctionName(call);
    const symbol = name && checker.getSymbolAtLocation(name);
    if (!symbol) return false;
    let takes = known.get(symbol);
    if (takes === undefined) {
      // Without the `undefined` of `o.cb?.(links)`.
      const type = checker.getNonNullableType(checker.getTypeOfSymbolAtLocation(symbol, name));
      const isNew = ts.isNewExpression(call);
      const signatures = isNew ? type.getConstructSignatures() : type.getCallSignatures();
      const functions = signatures.map((s) => s.getDeclaration() as ts.SignatureDeclaration);
      known.set(symbol, (takes = takesDecidingInstance(checker, functions)));
    }
    return takes;
  };
}

/**
 * Has TypeScript work out the calls that go with a variable which gets its type from what is put in it,
 * in their order. For `const xs = []; xs.push(f(1)); xs.push(f(xs[0]))` it gives `any` for `xs[1]`, and
 * says nothing, if it is asked about the second call before it knows the first.
 */
function resolveInOrder(checker: ts.TypeChecker, file: ts.SourceFile): void {
  for (const call of callsWithUntyped(file)) checker.getResolvedSignature(call);
}

const withUntyped = new WeakMap<ts.SourceFile, ReadonlySet<ts.CallLikeExpression>>();

/**
 * The calls in the statements that use such a variable. Not all calls around it: that took a build with
 * many files out of memory.
 */
function callsWithUntyped(file: ts.SourceFile): ReadonlySet<ts.CallLikeExpression> {
  let calls = withUntyped.get(file);
  if (!calls) {
    const statements = usesOfUntyped(file).map(
      ({ use, around }) => ts.findAncestor(use, ts.isStatement) ?? around
    );
    withUntyped.set(file, (calls = callsWithin(statements)));
  }
  return calls;
}

const inLoops = new WeakMap<ts.SourceFile, ReadonlySet<ts.CallLikeExpression>>();

/** The calls in the loops that use such a variable. What one gives can be in the variable at the next turn. */
function callsInLoops(file: ts.SourceFile): ReadonlySet<ts.CallLikeExpression> {
  let calls = inLoops.get(file);
  if (!calls) {
    const loops = usesOfUntyped(file).flatMap(({ use, around }) => {
      const found: ts.Node[] = [];
      for (let node: ts.Node = use; node !== around; node = node.parent) {
        if (ts.isIterationStatement(node, false)) found.push(node);
      }
      return found;
    });
    inLoops.set(file, (calls = callsWithin(loops)));
  }
  return calls;
}

/** Where the variables of `file` are named whose types are those of what is put in them, with the function around each. */
function usesOfUntyped(file: ts.SourceFile): readonly { use: ts.Node; around: ts.Node }[] {
  const names = new Map<ts.Node, Set<string>>();
  forEachDescendant(file, (node) => {
    if (!ts.isVariableDeclaration(node) || !isUntyped(node)) return;
    const around = ts.findAncestor(node, ts.isFunctionLike) ?? file;
    names.set(around, (names.get(around) ?? new Set()).add(node.name.getText(file)));
  });
  const uses: { use: ts.Node; around: ts.Node }[] = [];
  for (const [around, own] of names) {
    forEachWithin(around, (node) => {
      if (ts.isIdentifier(node) && own.has(node.text)) uses.push({ use: node, around });
    });
  }
  return uses;
}

function callsWithin(roots: readonly ts.Node[]): ReadonlySet<ts.CallLikeExpression> {
  const found = new Set<ts.CallLikeExpression>();
  for (const root of new Set(roots)) {
    forEachWithin(root, (node) => {
      if (ts.isCallExpression(node) || ts.isNewExpression(node)) found.add(node);
    });
  }
  return found;
}

/** Calls `fn` for what is in `root`, but not in a function there: that doesn't change what a variable holds here. */
function forEachWithin(root: ts.Node, fn: (node: ts.Node) => void): void {
  forEachDescendant(root, (node) => {
    if (node !== root && ts.isFunctionLike(node)) return false;
    fn(node);
  });
}

/** Does TypeScript give the variable the type of what is put in it, as for `const xs = []` and `let x`? */
function isUntyped({ name, type, initializer, parent }: ts.VariableDeclaration): boolean {
  if (type || !ts.isIdentifier(name) || !ts.isVariableDeclarationList(parent)) return false;
  let value = initializer;
  while (value && ts.isParenthesizedExpression(value)) value = value.expression;
  if (!value) return !ts.isForInStatement(parent.parent) && !ts.isForOfStatement(parent.parent);
  return (
    value.kind === ts.SyntaxKind.NullKeyword ||
    (ts.isIdentifier(value) && value.text === "undefined") ||
    (ts.isArrayLiteralExpression(value) && value.elements.length === 0)
  );
}

const callsAt = new WeakMap<ts.SourceFile, ReadonlyMap<number, FillableCall>>();

/** The calls of `file`, by where the name before the `(` starts, or the last one of `ops.same(`. */
function callsByName(file: ts.SourceFile): ReadonlyMap<number, FillableCall> {
  let calls = callsAt.get(file);
  if (!calls) {
    const found = new Map<number, FillableCall>();
    forEachDescendant(file, (node) => {
      if (!ts.isCallExpression(node) && !ts.isNewExpression(node)) return;
      const name = calledFunctionName(node);
      if (name) found.set(name.getStart(file), node);
    });
    callsAt.set(file, (calls = found));
  }
  return calls;
}

/**
 * Those of the methods `named` that `file` may have an extension for, by its imports, its own
 * declarations and the `@opaque` types of the program. More than there are: what a call is
 * decided by is `CallSearch`.
 */
function extensionNames(
  program: ts.Program,
  file: ts.SourceFile,
  named: ReadonlyMap<string, unknown>
): ReadonlySet<string> {
  const checker = program.getTypeChecker();
  const names = new Set<string>();
  const add = (name: string, type: ts.Type | undefined): void => {
    if (type && type.getCallSignatures().length > 0) names.add(name);
  };
  const addValue = (name: ts.Identifier): void => {
    const symbol = checker.getSymbolAtLocation(name);
    if (!symbol) return;
    const type = checker.getTypeOfSymbolAtLocation(symbol, name);
    if (named.has(name.text)) add(name.text, type);
    for (const method of named.keys()) {
      const member = type.getProperty(method);
      if (member) add(method, checker.getTypeOfSymbolAtLocation(member, name));
    }
  };
  for (const statement of file.statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    if (statement.importClause) importClauseBindings(statement.importClause).forEach(addValue);
  }
  for (const { name } of localExtensionDeclarations(file)) addValue(name);
  for (const entry of programTypeRewrites({ program })) {
    for (const [method, companion] of entry.methods ?? []) {
      if (named.has(method)) add(method, companionType(program, entry, companion));
    }
  }
  return names;
}

/** What the method calls of a file are, by the types of a program. */
class CallSearch {
  readonly checker: ts.TypeChecker;
  private readonly calls: ExtensionCalls;
  private readonly macros = new Map<string, MacroDefinition | null>();
  private asking: MacroContext | undefined;
  readonly mayAsk: (call: FillableCall) => boolean;
  private readonly canHaveTypes: boolean;

  constructor(
    readonly program: ts.Program,
    readonly file: ts.SourceFile,
    /** Of the text that the calls were found in. */
    private readonly bindings: () => FileBindingCache
  ) {
    this.checker = program.getTypeChecker();
    this.mayAsk = asker(program);
    this.canHaveTypes = !isJavaScript(file);
    // The transformer asks the same again, and says what failed.
    const warn = (): void => {};
    this.calls = extensionCallsOf({ checker: this.checker, program, sourceFile: file, warn });
  }

  /** Can `call` be one of an extension, whatever the types are? */
  canBeExtension(call: MethodCall): boolean {
    const { checker, program, file } = this;
    const receiver = call.expression.expression;
    if (receiver.kind === ts.SyntaxKind.SuperKeyword) return false;
    const { tracker } = operatorActivation(program, file);
    if (isInOptedOutScope(file, call, tracker, "extensions")) return false;
    // JavaScript has no `it!` to write.
    if (isJavaScript(file) && questionBefore(call, new Map())) return false;
    const scope = { program, typeChecker: checker };
    return !startsMacroChain(scope, receiver, (callee, name) =>
      resolveMacroFromSymbol(
        checker,
        file,
        this.macros,
        callee,
        name,
        "expression",
        undefined,
        program
      )
    );
  }

  calleeOf(call: MethodCall): Answer {
    const { checker } = this;
    return this.ask(extensionCallSite(call), call.expression.expression, (receiver) => {
      const type = checker.getTypeAtLocation(receiver);
      const isUntyped = type.flags & ts.TypeFlags.Any;
      // Once the call is written, it's asked again with the type that the variable has then.
      const known = (isUntyped && assignedType(checker, receiver)) || type;
      return linkedType(checker, call.expression, known);
    });
  }

  /** The same for `same(p, q)`, which was written for a call of the method `method`. */
  calleeOfWritten(call: ts.CallExpression, method: string): Answer {
    const { arguments: args } = call;
    const argumentCount = args.some(ts.isSpreadElement) ? undefined : args.length;
    return this.ask({ method, argumentCount, at: call }, args[0], (receiver) =>
      this.checker.getTypeAtLocation(receiver)
    );
  }

  private ask(
    call: ExtensionCallSite,
    receiver: ts.Expression,
    typeOf: (receiver: ts.Expression) => ts.Type
  ): Answer {
    const type = typeOf(receiver);
    // Also of a parameter: `xs.kept().map((x) => x.same(y))`.
    if (type.flags & ts.TypeFlags.Any) return "unknown";
    return this.companionOf(call, type) ?? this.extensionOf(call, receiver, type) ?? "none";
  }

  private extensionOf(
    call: ExtensionCallSite,
    receiver: ts.Expression,
    type: ts.Type
  ): Callee | undefined {
    const { calls } = this;
    const own = chooseExtensionMatch(calls.localFor(call, type));
    // Several fit: an error, which the transformer reports.
    if (own.ambiguous) return undefined;
    const imported = own.match ? undefined : chooseExtensionMatch(calls.importedFor(call, type));
    if (imported?.ambiguous) return undefined;
    if (imported?.match && !calls.inScope(call, imported.match)) return undefined;
    const ext = (own.match ?? imported?.match)?.ext;
    if (!ext) return undefined;
    // An import's member called on that import itself.
    if (!own.match && ts.isIdentifier(receiver) && receiver.text === ext.qualifier)
      return undefined;
    const { qualifier, offers } = ext;
    if (offers) {
      const root = this.nameOffered(offers, { type, expression: receiver }, call);
      return root === undefined ? undefined : { root, member: call.method, offers };
    }
    return qualifier === undefined
      ? { root: call.method }
      : { root: qualifier, member: call.method };
  }

  /**
   * How to write the instance whose method is called where an import offers it: that import, or
   * another constant that is nearer. TypeScript then knows what the call gives. One that a function
   * makes, or that a `@derive` of the program does, is for the transformer to write.
   */
  private nameOffered(
    offers: OfferedMethod,
    receiver: Receiver,
    { method, at }: ExtensionCallSite
  ): string | undefined {
    const { program, file } = this;
    const ctx = this.askingAs();
    const active = activatedMethodTypeclasses(program, file);
    const typeclasses = typeclassesOfMethod(ctx, method, receiver.type, offers, active);
    const constant = constantForMethod(ctx, typeclasses, receiver, method, at);
    return constant && this.nameOfInstance(constant, at);
  }

  private askingAs(): MacroContext {
    return (this.asking ??= askingContext(this.program, this.file));
  }

  /** The instances that `call` needs for its types. */
  instancesFor(call: FillableCall, onlyKnown = false): readonly WrittenInstance[] {
    const found = decidingInstances(this.askingAs(), call, onlyKnown);
    const all = found.map((one) => this.writtenAs(one, call));
    return all.every((one) => one !== undefined) ? all : [];
  }

  /** Does TypeScript make the instance `at` a place in `call` for other types than the call asks for? */
  hasOtherTypes(call: FillableCall, { made, hasTypes }: WrittenInstance, at: number): boolean {
    if (!made?.types || hasTypes || !this.canHaveTypes) return false;
    return madeTypes(this.askingAs(), call, at) !== made.types;
  }

  /** An instance as the text has it. Undefined for one that the file can't name. */
  private writtenAs(one: Deciding, call: FillableCall): WrittenInstance | undefined {
    if (!one) return NO_INSTANCE;
    if ("parameter" in one) return { name: one.parameter };
    const name = this.nameOfInstance(one.instance, call);
    if (name === undefined) return undefined;
    if (!one.generic) return { name };
    const { needs, types } = one.generic;
    // An instance that isn't known yet, for TypeScript to infer nothing from.
    const open = this.canHaveTypes ? "undefined!" : "/** @type {never} */ (undefined)";
    return { name, made: { args: `(${Array(needs).fill(open).join(", ")})`, types } };
  }

  /** What the file calls an instance `at` a place, with an import where it has no name for it. */
  private nameOfInstance(constant: ResolvedInstance, at: ts.Node): string | undefined {
    const { source, localName, exportName, importSpecifier, typeOnlyImport } = constant;
    const isImport = source === "explicit-import" && localName && !typeOnlyImport;
    const name = isImport ? localName : source === "local-scope" ? exportName : undefined;
    if (name !== undefined && this.isValueAt(name, constant.origin, at)) return name;
    if (source === "local-scope" || !importSpecifier || exportName === "default") return undefined;
    const [base, ...rest] = exportName.split(".");
    return [this.bindings().ensureImport(base, importSpecifier).text, ...rest].join(".");
  }

  /** Is `name` (`near`, `Money.Join`) the value that `origin` declares, where it is used `at`? */
  private isValueAt(name: string, origin: ts.Node | undefined, at: ts.Node): boolean {
    const { checker } = this;
    const [base, ...rest] = name.split(".");
    let symbol = checker.resolveName(base, at, ts.SymbolFlags.Value, false);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
    for (const part of rest) {
      symbol = symbol && checker.getTypeOfSymbolAtLocation(symbol, at).getProperty(part);
    }
    return !!symbol?.declarations?.some((d) => d === origin);
  }

  /** "none" for a method of an `@opaque` type that the transformer makes the call of itself. */
  private companionOf({ method }: ExtensionCallSite, type: ts.Type): Callee | "none" | undefined {
    const { program, checker, file } = this;
    if (!programTypeRewrites({ program }).some((e) => e.methods?.has(method))) return undefined;
    const scope = { program, typeChecker: checker, sourceFile: file };
    const companion = companionFor(scope, type, method);
    if (!companion) return undefined;
    const { entry, name } = companion;
    const signatures = companionType(program, entry, name)?.getCallSignatures() ?? [];
    if (!signatures.some((s) => takesInstance(checker, s))) return "none";
    const module = companionModuleSpecifier(scope, entry, name);
    return module ? { root: this.bindings().ensureImport(name, module).text } : "none";
  }
}

/** Something of the source that is written in another way. */
interface Change {
  readonly start: number;
  readonly end: number;
  /** Where the call ends that it is written before. */
  readonly until?: number;
  readonly write: () => void;
}

/** The text of a file with some of its calls written as calls of functions. */
class CallText {
  readonly chains: WrittenChain[] = [];
  /** Where the imports are that the written calls need. */
  imports?: ts.TextRange;
  /** The calls that have the start of a chain, by its `?.`. */
  readonly last: ReadonlyMap<ChainLink, MethodCall>;
  private readonly pieces: Piece[] = [];
  private length = 0;
  /** By where they start, the longest first. */
  private readonly changes: Change[];
  private readonly calls = new Map<
    MethodCall,
    { readonly start: number; readonly name: number; readonly end: number }
  >();
  /** The ends of the values that a `?.` tests, by the link with it. */
  private readonly values = new Map<ChainLink, number>();

  constructor(
    private readonly base: ts.SourceFile,
    callees: ReadonlyMap<MethodCall, Callee>,
    private readonly starts: ReadonlyMap<ChainLink, Start>,
    instances: ReadonlyMap<FillableCall, CallInstances>,
    private readonly ignored: ReadonlySet<FillableCall>,
    imports: readonly ts.ImportDeclaration[]
  ) {
    this.last = lastCalls(callees);
    const { last } = this;
    const changes: Change[] = [
      ...(imports.length > 0 ? [this.importing(imports)] : []),
      ...[...callees].map(([call, callee]) => {
        const question = questionBefore(call, callees);
        const chain = question && last.get(question) === call ? question : undefined;
        const write = (): void => this.writeCall(call, callee, chain);
        return { start: call.getStart(base), end: call.end, write };
      }),
      ...[...last.keys()].map((link) => this.valueBefore(link)),
      ...[...ignored]
        .filter((call) => !callees.has(call as MethodCall))
        .flatMap((call) => this.asNever(call)),
      // The inner call's first, where two end at one place: `f(new Foo)`.
      ...[...instances]
        .sort(([a], [b]) => b.pos - a.pos)
        .map(([call, { all }]) => this.argumentsAfter(call, all.map(textOf), callees)),
    ];
    const endOf = ({ end, until = end }: Change): number => until;
    this.changes = changes.sort((a, b) => a.start - b.start || endOf(b) - endOf(a));
    const end = base.text.length;
    this.writeRange(0, end);
    // Of a `new Foo` that ends the file.
    for (const { start, write } of this.changes) if (start === end) write();
  }

  written(): { readonly source: string; readonly sourceMap: RawSourceMap } {
    const { base, pieces } = this;
    const source = pieces.map(({ text }) => text).join("");
    const names = new Map<string, number>();
    const lines: SourceSegment[][] = [[]];
    let column = 0;
    for (const { text, from, kind } of pieces) {
      const isMade = kind === "made";
      // Without a name, a map that this one is composed with has a single segment for what is
      // made and for a copy after it from the same place, and what is in the copy is misplaced.
      const name = isMade ? nameAt(base.text, from) : undefined;
      if (name !== undefined && !names.has(name)) names.set(name, names.size);
      const nameIndex = name === undefined ? undefined : names.get(name);
      for (let i = 0; i < text.length; i++) {
        if (isMade || i === 0 || isBoundary(text, i)) {
          const at = base.getLineAndCharacterOfPosition(isMade ? from : from + i);
          const { line: sourceLine, character: sourceColumn } = at;
          const segment = { generatedColumn: column, sourceLine, sourceColumn, nameIndex };
          lines[lines.length - 1].push(segment);
        }
        column++;
        if (text[i] === "\n") {
          lines.push([]);
          column = 0;
        }
      }
    }
    const sourceMap: RawSourceMap = {
      version: 3,
      sources: [base.fileName],
      sourcesContent: [base.text],
      names: [...names.keys()],
      mappings: encodeMappings(lines),
    };
    return { source, sourceMap };
  }

  /** Where the text has the name of the function that `call` calls, or of its method. */
  nameOf(call: FillableCall): number {
    const written = this.calls.get(call as MethodCall)?.name;
    return written ?? this.startOf(calledFunctionName(call)!.getStart(this.base));
  }

  /** `e` in `file`, the program's file with this text. */
  expressionIn(file: ts.SourceFile, e: ts.Expression): ts.Expression | undefined {
    const from = e.getStart(this.base);
    const calls = [...this.calls].filter(([call]) => call.pos >= e.pos && call.end <= e.end);
    const start = Math.min(
      this.startOf(from),
      ...calls.filter(([call]) => call.getStart(this.base) === from).map(([, at]) => at.start)
    );
    const end = this.endOf(e.end);
    let found: ts.Expression | undefined;
    const visit = (node: ts.Node): void => {
      if (node.end < end || node.getStart(file) > start) return;
      if (node.end === end && node.getStart(file) === start && ts.isExpression(node)) found = node;
      ts.forEachChild(node, visit);
    };
    visit(file);
    return found;
  }

  /** Where in the source the text from `start` to `end` is from. */
  rangeOf(start: number, end: number): ts.TextRange {
    let [pos, last] = [Infinity, 0];
    for (const { at, text, from, kind, to = from } of this.pieces) {
      if (at + text.length <= start || at >= end) continue;
      const isMade = kind === "made";
      pos = Math.min(pos, isMade ? from : from + Math.max(start - at, 0));
      last = Math.max(last, isMade ? to : from + Math.min(end - at, text.length));
    }
    return { pos, end: Math.max(pos, last) };
  }

  private startOf(position: number): number {
    const piece = this.copyBefore(position);
    return piece.at + (position - piece.from);
  }

  private endOf(position: number): number {
    const piece = this.copyBefore(position - 1);
    return piece.at + (position - piece.from);
  }

  /** The copy with the character at `position`, or the nearest one before it. */
  private copyBefore(position: number): Piece {
    const { copies } = this;
    let low = 0;
    let high = copies.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (copies[middle].from <= position) low = middle;
      else high = middle - 1;
    }
    return copies[low];
  }

  private readonly copies: Piece[] = [];

  // -------------------------------------------------------------------------
  // Writing
  // -------------------------------------------------------------------------

  private add(kind: Piece["kind"], text: string, from: number, to?: number): void {
    if (text === "") return;
    const piece = { kind, text, from, to, at: this.length };
    this.pieces.push(piece);
    if (kind === "copy") this.copies.push(piece);
    this.length += text.length;
  }

  private copy(from: number, to: number): void {
    this.add("copy", this.base.text.slice(from, to), from);
  }

  private move(node: ts.Node): void {
    const from = node.getStart(this.base);
    this.add("moved", this.base.text.slice(from, node.end), from);
  }

  private make(text: string, from: number, to?: number): void {
    this.add("made", text, from, to);
  }

  /** The source from `from` to `to`, with the changes in it. One that starts at `to` is of a call around it. */
  private writeRange(from: number, to: number): void {
    const { changes } = this;
    let at = from;
    let low = 0;
    let high = changes.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (changes[middle].start < from) low = middle + 1;
      else high = middle;
    }
    for (let i = low; i < changes.length && changes[i].start < to; i++) {
      const { start, end, write } = changes[i];
      // In one that is written already, or around this range.
      if (start < at || end > to) continue;
      this.copy(at, start);
      write();
      at = end;
    }
    this.copy(at, to);
  }

  /** `topo(links)` as `topo(links, linksGraph)`. */
  private argumentsAfter(
    call: FillableCall,
    written: readonly string[],
    callees: ReadonlyMap<MethodCall, Callee>
  ): Change {
    const { arguments: args } = call;
    const text = written.join(", ");
    const last = args?.[args.length - 1];
    const at = last?.end ?? args?.pos ?? call.end;
    // `p.nodes()` has `p` before them.
    const isAfter = last || callees.has(call as MethodCall);
    const write = () => this.make(isAfter ? `, ${text}` : args ? text : `(${text})`, at);
    return { start: at, end: at, write };
  }

  /** `next(x)` as `(next(x) as never)`. */
  private asNever(call: FillableCall): readonly Change[] {
    const start = call.getStart(this.base);
    const { end } = call;
    return [
      { start, end: start, until: end, write: () => this.startNever(start) },
      { start: end, end, write: () => this.endNever(end) },
    ];
  }

  private startNever(at: number): void {
    this.make(isJavaScript(this.base) ? "/** @type {never} */ (" : "(", at);
  }

  private endNever(at: number): void {
    this.make(isJavaScript(this.base) ? ")" : " as never)", at);
  }

  /** `it?.` as `it!.`, where a call after it is written. */
  private valueBefore(link: ChainLink): Change {
    const { expression: value } = link;
    const question = link.questionDotToken!;
    // `a?.b!.c` is one chain, and can be missing where `a` is.
    const isChain = isOptionalLink(skipNonNull(value));
    const start = isChain ? value.getStart(this.base) : value.end;
    const write = (): void => {
      if (isChain) {
        this.make("(", start);
        this.writeRange(start, value.end);
        this.make(")", value.end);
      }
      this.writeValueEnd(link);
      this.copy(value.end, question.getStart(this.base));
      if (ts.isPropertyAccessExpression(link)) this.make(".", question.end);
    };
    return { start, end: question.end, write };
  }

  /** `it!`, for the value before the `?.` of `link`. */
  private writeValueEnd(link: ChainLink): void {
    this.make("!", link.expression.end);
    this.values.set(link, this.length);
  }

  /** `p.same<T>(q)` as `same<T>(p, q)`. `chain` is the `?.` before it, for the last call after that. */
  private writeCall(call: MethodCall, callee: Callee, chain: ChainLink | undefined): void {
    const { base } = this;
    const isIgnored = this.ignored.has(call);
    if (isIgnored) this.startNever(call.getStart(base));
    const start = this.length;
    const { expression: access } = call;
    const receiver = access.expression;
    const from = access.name.getStart(base);
    const { root, member } = callee;
    const checked = chain && this.starts.get(chain)?.start;
    const last = member ?? root;
    if (checked) {
      const f = ts.factory;
      const name = f.createIdentifier(root);
      const link = member === undefined ? name : f.createPropertyAccessExpression(name, member);
      const text = chainLinkText(link, checked, base);
      this.make(text.slice(0, -last.length), chain.expression.getStart(base));
    } else if (member !== undefined) {
      this.make(`${root}.`, from);
    }
    const name = this.length;
    if (last === access.name.text) this.move(access.name);
    else this.make(last, from, access.name.end);

    const tokens = call.getChildren(base);
    const open = tokens.findIndex((token) => token.kind === ts.SyntaxKind.OpenParenToken);
    const less = tokens.findIndex((token) => token.kind === ts.SyntaxKind.LessThanToken);
    if (less >= 0) {
      const [first, end] = [tokens[less].getStart(base), tokens[open - 1].end];
      this.add("moved", base.text.slice(first, end), first);
    }
    this.move(tokens[open]);
    this.writeRange(receiver.getStart(base), receiver.end);
    const question = access.questionDotToken && this.starts.has(access) ? access : undefined;
    if (question) this.writeValueEnd(question);
    // The comments and line breaks between them.
    let at = receiver.end;
    const between = [...access.getChildren(base).slice(1), ...tokens.slice(1, open + 1)];
    for (const token of between) {
      const space = base.text.slice(at, token.getStart(base));
      if (/[\n\S]/.test(space)) this.copy(at, token.getStart(base));
      at = token.end;
    }
    if (call.arguments.length > 0) this.make(", ", at);
    this.writeRange(at, call.end);
    this.calls.set(call, { start, name, end: this.length });
    if (isIgnored) this.endNever(call.end);
    if (chain) {
      this.chains.push({ name, value: this.values.get(chain)!, hasStart: checked !== undefined });
    }
  }

  /**
   * The functions of `@opaque` types, imported after the directives and imports that the file
   * starts with: in CommonJS an import after a call that needs it is too late.
   */
  private importing(imports: readonly ts.ImportDeclaration[]): Change {
    const { base } = this;
    const { statements, text: source } = base;
    const next = statements.findIndex((s) => !isDirective(s) && !ts.isImportDeclaration(s));
    const last = statements[next - 1];
    const printer = ts.createPrinter({ removeComments: true });
    const text = imports
      .map((node) => printer.printNode(ts.EmitHint.Unspecified, node, base))
      .join(" ");
    const make = (written: string, at: number): void => {
      const pos = this.length;
      this.make(written, at);
      this.imports = { pos, end: this.length };
    };
    if (last) {
      const at = last.end;
      const write = () => make(source[at - 1] === ";" ? ` ${text}` : `; ${text}`, at);
      return { start: at, end: at, write };
    }
    // Before the comments that are about the first statement, and after those about the file, like
    // `// @ts-nocheck` and `/** @jsx h */`.
    const first = statements[next];
    const comments = ts.getLeadingCommentRanges(source, first.pos) ?? [];
    const has = (what: RegExp) => (range: ts.CommentRange) =>
      what.test(source.slice(range.pos, range.end));
    const ofFile = comments.map(has(/^\/\/\/|@ts-(no)?check\b|@jsx/)).lastIndexOf(true);
    const comment = comments.slice(ofFile + 1).find(has(/^\/\*\*|@ts-(ignore|expect-error)/));
    const at = comment?.pos ?? first.getStart(base);
    // A comment that starts on the import's line is the import's.
    return { start: at, end: at, write: () => make(text + (comment ? "\n" : " "), at) };
  }
}

/** The name in the source at `position`, or the character there. */
function nameAt(source: string, position: number): string {
  return /^[\w$]+/.exec(source.slice(position, position + 80))?.[0] ?? source[position] ?? "";
}

/** Can something start at `i`: not within a word or white space? */
function isBoundary(text: string, i: number): boolean {
  return ![/[\w$]/, /\s/].some((run) => run.test(text[i]) && run.test(text[i - 1]));
}
