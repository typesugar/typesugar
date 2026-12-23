/**
 * What a function's contract says to its callers: what its `ensures:` blocks
 * promise them (PEP-069 Wave 4), and what its `requires:` blocks ask of them
 * (Wave 6) (BUILD-TIME ONLY).
 *
 * After `const y = clamp(x, 0, 100)`, `clamp`'s `result >= lo` says `y >= 0`:
 * its check ran, or was proven, before the call returned. A summary holds the
 * conditions a caller can use, and those are few: about the returned value and
 * parameters that nothing assigns, all of them primitives. A condition about
 * anything else could be about another value by the time the caller reads it.
 * The same goes for what a caller can tell of a `requires`.
 *
 * Two places hold them: the contract blocks of a function in this package, and
 * the `@contractEnsures` and `@contractRequires` tags `@contract` writes on a
 * published one, whose `.d.ts` has no body. Both are read into the same form.
 *
 * Shape (CLAUDE.md "Resolving things a macro just generated"): derived from the
 * declaration and cached per `ts.Program`, keyed by the declaration node. Safe
 * because the user writes the contract blocks, and no macro but `@contract`
 * may touch the function ({@link isOnlyOurs}). The callee is found through the
 * checker (CLAUDE.md "Deciding what a type is"), never by its type or name.
 */

import * as ts from "typescript";
import {
  ResolutionScopeTracker,
  assignmentTargets,
  canUseCrossFileFacts,
  declaredExportOf,
  globalRegistry,
  isJSDocTagAtLineStart,
  packageNameOfFile,
  scanImportsForScope,
} from "@typesugar/core";
import {
  contractLabelKindIn,
  parseContractBlocks,
  type ContractLabelKind,
  type EnsuresBlock,
} from "../parser/contract-block.js";
import type { ContractCondition } from "../parser/predicate.js";
import { isLibSymbol } from "./builtin-calls.js";
import { parseExpressionText } from "./expression-text.js";
import { STANDARD_GLOBALS } from "./predicate-scope.js";
import { COMPARED, isReadOperator } from "./terms.js";
import { isPrimitive, kindOf, unwrap, type Kind } from "./values.js";
import { FunctionVariables, variableOf } from "./variables.js";

/** A function whose summary can be read: not an instance method, which a subclass may override. */
export type SummarisedFunction = ts.FunctionDeclaration | ts.MethodDeclaration;

export interface CalleeParameter {
  readonly name: string;
  readonly kind: Kind;
}

export interface CalleeCondition {
  /**
   * The condition, about `result` and the parameters by name, and made of
   * nothing else but literals, operators and built-ins.
   */
  readonly expression: ts.Expression;
  /** The condition as the user wrote it; undefined when it was read from a tag. */
  readonly written?: ts.Expression;
}

export interface CalleeSummary {
  /** `clamp`, or `Range.clamp` for a static method. */
  readonly name: string;
  readonly declaration: SummarisedFunction;
  /** By position. Undefined for one no condition may mention. */
  readonly parameters: ReadonlyArray<CalleeParameter | undefined>;
  /** The kind of the value a caller gets (once awaited). `other`: no condition mentions it. */
  readonly result: Kind;
  /** Must the caller `await` the call to have the value the conditions are about? */
  readonly isAwaited: boolean;
  readonly conditions: readonly CalleeCondition[];
  /** Set for a published function: what its own build did, from its tags. */
  readonly published?: {
    readonly package: string | undefined;
    readonly status: "proven" | "checked";
    readonly assumes: readonly string[];
  };
}

/** What a function's `requires:` blocks ask of its callers (PEP-069 Wave 6). */
export interface CalleeRequires {
  readonly name: string;
  /** By position, as in {@link CalleeSummary}. */
  readonly parameters: ReadonlyArray<CalleeParameter | undefined>;
  readonly conditions: readonly RequiredCondition[];
  /** Set for a published function, known by its tags. */
  readonly published?: { readonly package: string | undefined };
}

export interface RequiredCondition {
  /** The condition by the parameters' names; undefined when a caller can't tell what it says. */
  readonly expression: ts.Expression | undefined;
  /** The condition as the user wrote it; undefined when it was read from a tag. */
  readonly written?: ts.Expression;
  readonly text: string;
  /** What the function says when it fails, if the user wrote that. */
  readonly message?: string;
}

/** The tags that carry a summary into a `.d.ts`. */
export const REQUIRES_TAG = "contractRequires";
export const ENSURES_TAG = "contractEnsures";
export const STATUS_TAG = "contractStatus";

const RESULT = "result";

interface ProgramSummaries {
  readonly byDeclaration: Map<SummarisedFunction, CalleeSummary | null>;
  readonly contracts: Map<SummarisedFunction, WrittenContract | null>;
  readonly requires: Map<SummarisedFunction, CalleeRequires | null>;
  readonly files: Map<ts.SourceFile, FileFacts>;
  readonly calls: Map<SummarisedFunction, ReadonlySet<SummarisedFunction>>;
}

const summaries = new WeakMap<ts.Program, ProgramSummaries>();

function cacheFor(program: ts.Program): ProgramSummaries {
  let cache = summaries.get(program);
  if (!cache) {
    cache = {
      byDeclaration: new Map(),
      contracts: new Map(),
      requires: new Map(),
      files: new Map(),
      calls: new Map(),
    };
    summaries.set(program, cache);
  }
  return cache;
}

// ---------------------------------------------------------------------------
// Which function a call runs
// ---------------------------------------------------------------------------

/**
 * The function that `callee` runs, and that nothing can have replaced: a name
 * that resolves to one function declaration, or `C.m` where `C` is a class
 * declaration and `m` a static method it declares itself.
 *
 * The callee's type says neither: `g: typeof clamp` may be any function of that
 * shape, and a value of type `typeof C` a subclass.
 */
export function resolveCallee(
  program: ts.Program,
  callee: ts.Expression
): SummarisedFunction | undefined {
  const checker = program.getTypeChecker();
  if (ts.isIdentifier(callee)) {
    const declaration = soleFunction(variableOf(checker, callee), ts.isFunctionDeclaration);
    return declaration && !isWritten(program, [callee.getSourceFile(), declaration], callee.text)
      ? declaration
      : undefined;
  }
  if (!ts.isPropertyAccessExpression(callee) || ts.isOptionalChain(callee)) return undefined;
  const { expression: owner, name } = callee;
  if (!ts.isIdentifier(owner) || !ts.isIdentifier(name)) return undefined;
  const classes = variableOf(checker, owner)?.declarations?.filter((d) => !isTypeOnly(d));
  const [of] = classes ?? [];
  if (classes?.length !== 1 || !ts.isClassDeclaration(of)) return undefined;
  const method = soleFunction(checker.getSymbolAtLocation(name), ts.isMethodDeclaration);
  if (!method || method.parent !== of || !hasModifier(method, ts.SyntaxKind.StaticKeyword)) {
    return undefined; // inherited, or of an instance
  }
  const places = [callee.getSourceFile(), of];
  return isWritten(program, places, owner.text) || isMemberWritten(program, places, owner, name)
    ? undefined
    : method;
}

const isTypeOnly = (d: ts.Declaration): boolean =>
  ts.isInterfaceDeclaration(d) || ts.isTypeAliasDeclaration(d) || ts.isModuleDeclaration(d);

/**
 * The one function `symbol` declares. In a source file, overloads may stand
 * before it; in a `.d.ts` nothing says which of them the tags are about.
 */
function soleFunction<T extends SummarisedFunction>(
  symbol: ts.Symbol | undefined,
  isFunction: (d: ts.Node) => d is T
): T | undefined {
  const declarations = symbol?.declarations?.filter((d) => !isTypeOnly(d)) ?? [];
  if (!declarations.every(isFunction)) return undefined;
  const functions = declarations as readonly T[];
  const isPublished = functions.some((f) => f.getSourceFile().isDeclarationFile);
  const candidates = isPublished ? functions : functions.filter((f) => f.body !== undefined);
  return candidates.length === 1 ? candidates[0] : undefined;
}

function hasModifier(node: ts.HasModifiers, kind: ts.SyntaxKind): boolean {
  return ts.getModifiers(node)?.some((m) => m.kind === kind) === true;
}

// ---------------------------------------------------------------------------
// What a file does to its functions
// ---------------------------------------------------------------------------

/** Assignments in a file, by name: one to another variable of the name costs a fact, no more. */
interface FileFacts {
  readonly names: ReadonlySet<string>;
  readonly members: ReadonlySet<string>;
  /** Objects given a property whose name is not known (`C[k] = f`, `Object.assign(C, p)`). */
  readonly anyMember: ReadonlySet<string>;
  readonly usesEval: boolean;
}

function fileFacts(program: ts.Program, file: ts.SourceFile): FileFacts {
  const { files } = cacheFor(program);
  let facts = files.get(file);
  if (!facts) files.set(file, (facts = readFile(file)));
  return facts;
}

function readFile(file: ts.SourceFile): FileFacts {
  const names = new Set<string>();
  const members = new Set<string>();
  const anyMember = new Set<string>();
  let usesEval = false;
  const write = (target: ts.Expression): void => {
    const node = unwrap(target);
    if (ts.isIdentifier(node)) names.add(node.text);
    else if (ts.isPropertyAccessExpression(node)) members.add(node.name.text);
    else if (ts.isElementAccessExpression(node)) {
      const key = unwrap(node.argumentExpression);
      if (ts.isStringLiteralLike(key)) members.add(key.text);
      else if (!ts.isNumericLiteral(key)) anyMember.add(textOf(node.expression));
    }
  };
  const visit = (node: ts.Node): void => {
    assignmentTargets(node).forEach(write);
    if (ts.isDeleteExpression(node)) write(node.expression);
    if (ts.isIdentifier(node) && node.text === "eval") usesEval = true;
    if (ts.isCallExpression(node) && node.arguments.length > 0) {
      const callee = unwrap(node.expression);
      const isReflective =
        ts.isPropertyAccessExpression(callee) &&
        ["Object", "Reflect"].includes(textOf(callee.expression));
      if (isReflective) anyMember.add(textOf(node.arguments[0]));
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return { names, members, anyMember, usesEval };
}

/** The text of a name or `this`; empty for anything else. */
function textOf(expression: ts.Expression): string {
  const node = unwrap(expression);
  if (node.kind === ts.SyntaxKind.ThisKeyword) return "this";
  return ts.isIdentifier(node) ? node.text : "";
}

/**
 * Is the function or class assigned (`(f as any) = g`, which TypeScript
 * accepts) where it is declared, or where `name` calls it? A file in between
 * can only import it, and an import can't be assigned.
 */
function isWritten(
  program: ts.Program,
  [caller, declaration]: readonly ts.Node[],
  name: string
): boolean {
  const own = ts.getNameOfDeclaration(declaration as ts.Declaration);
  const at = fileFacts(program, declaration.getSourceFile());
  const from = fileFacts(program, caller.getSourceFile());
  return (
    at.usesEval ||
    from.usesEval ||
    from.names.has(name) ||
    (own !== undefined && ts.isIdentifier(own) && at.names.has(own.text))
  );
}

function isMemberWritten(
  program: ts.Program,
  [caller, declaration]: readonly ts.Node[],
  owner: ts.Identifier,
  member: ts.Identifier
): boolean {
  const own = (declaration as ts.ClassDeclaration).name?.text ?? "";
  return [caller.getSourceFile(), declaration.getSourceFile()].some((file) => {
    const { members, anyMember } = fileFacts(program, file);
    return (
      members.has(member.text) || [owner.text, own, "this"].some((name) => anyMember.has(name))
    );
  });
}

// ---------------------------------------------------------------------------
// Summaries
// ---------------------------------------------------------------------------

/** Does the file that declares `fn` put another function in its place, as far as can be told? */
export function isReplacedInItsFile(program: ts.Program, fn: SummarisedFunction): boolean {
  const { names, members, anyMember, usesEval } = fileFacts(program, fn.getSourceFile());
  const own = ts.isClassDeclaration(fn.parent) ? fn.parent : fn;
  const ownName = own.name && ts.isIdentifier(own.name) ? own.name.text : "";
  if (usesEval || names.has(ownName)) return true;
  if (own === fn) return false;
  const isNamed = fn.name && (ts.isIdentifier(fn.name) || ts.isStringLiteralLike(fn.name));
  return !isNamed || members.has(fn.name.text) || anyMember.has(ownName) || anyMember.has("this");
}

/** The summary of `declaration`, or undefined when it promises nothing a caller can use. */
export function summaryOf(
  program: ts.Program,
  declaration: SummarisedFunction
): CalleeSummary | undefined {
  const { byDeclaration } = cacheFor(program);
  let summary = byDeclaration.get(declaration);
  if (summary === undefined) {
    const read = declaration.getSourceFile().isDeclarationFile ? readTags : readBlocks;
    summary = read(program, declaration) ?? null;
    byDeclaration.set(declaration, summary);
  }
  return summary ?? undefined;
}

/**
 * The summary a call in `caller` may use. A function of another package is only
 * believed through its `.d.ts`: its source is built with settings of its own,
 * which may strip the check.
 */
export function usableSummary(
  program: ts.Program,
  declaration: SummarisedFunction,
  call: ts.CallExpression,
  areEnsuresChecked: () => boolean
): CalleeSummary | undefined {
  const caller = call.getSourceFile();
  const isOwnFile = declaration.getSourceFile() === caller;
  if (!isOwnFile && !canUseCrossFileFacts(program)) return undefined;
  const summary = summaryOf(program, declaration);
  if (!summary || summary.published) return summary;
  if (isOwnFile && mayBeCopied(program, declaration, call)) return undefined;
  const packageOf = (file: ts.SourceFile): string | undefined => packageNameOfFile(file.fileName);
  return packageOf(declaration.getSourceFile()) === packageOf(caller) && areEnsuresChecked()
    ? summary
    : undefined;
}

/**
 * May `call`, in the file of `fn`, be replaced by a specialized copy of `fn`'s
 * body, which has no checks? The transformer makes one when it can read an
 * argument, or what `= implicit()` fills in, as an instance. That goes by the
 * argument alone: any `const` with a generic type may be one, and the parameter
 * may have any type. This says yes to more than the transformer does
 * (`tryExtractInstanceFromSource` in `@typesugar/macros`), which costs a fact.
 * (#210 makes such a copy a call again; then this can go.)
 */
function mayBeCopied(
  program: ts.Program,
  fn: SummarisedFunction,
  call: ts.CallExpression
): boolean {
  const checker = program.getTypeChecker();
  return (
    fn.parameters.some((p) => p.initializer && ts.isCallExpression(unwrap(p.initializer))) ||
    call.arguments.some((argument) => mayNameInstance(checker, argument, new Set()))
  );
}

/** Is `expression` a name for an object literal, or can that not be told from here? */
function mayNameInstance(
  checker: ts.TypeChecker,
  expression: ts.Expression,
  seen: Set<ts.Node>
): boolean {
  const node = unwrap(expression);
  // `ns.instance`, a companion's `Point.Eq`, and `makeInstance()`.
  const isOpaque =
    ts.isPropertyAccessExpression(node) ||
    (ts.isCallExpression(node) && node.arguments.length === 0);
  if (isOpaque) return !isPrimitive(checker.getTypeAtLocation(node));
  if (!ts.isIdentifier(node)) return false;
  const declarations = variableOf(checker, node)?.declarations ?? [];
  return declarations.some((d) => {
    if (seen.has(d) || !ts.isVariableDeclaration(d) || !d.initializer) return false;
    seen.add(d);
    return (
      ts.isObjectLiteralExpression(unwrap(d.initializer)) ||
      mayNameInstance(checker, d.initializer, seen)
    );
  });
}

/** The contract blocks of a function in this program. */
interface WrittenContract {
  readonly requires: readonly ContractCondition[];
  readonly ensures: readonly EnsuresBlock[];
  /** Undefined when nothing is known of them (`arguments`, `eval`). */
  readonly parameters: ReadonlyArray<NamedParameter | undefined> | undefined;
}

type NamedParameter = CalleeParameter & { readonly symbol: ts.Symbol };

function contractOf(program: ts.Program, fn: SummarisedFunction): WrittenContract | undefined {
  const { contracts } = cacheFor(program);
  let contract = contracts.get(fn);
  if (contract === undefined) contracts.set(fn, (contract = readContract(program, fn) ?? null));
  return contract ?? undefined;
}

function readContract(program: ts.Program, fn: SummarisedFunction): WrittenContract | undefined {
  const { body, asteriskToken } = fn;
  // A generator's result is an iterator, and its checks are an error.
  if (!body?.statements.some(ts.isLabeledStatement) || asteriskToken) return undefined;
  if (!isPlainPlace(fn) || !isOnlyOurs(program, fn)) return undefined;
  const kindOfLabel = labelKindOf(program, fn);
  if (!kindOfLabel) return undefined;
  const { requires, ensures } = parseContractBlocks(body, undefined, kindOfLabel);
  if (requires.length + ensures.length === 0) return undefined;
  const checker = program.getTypeChecker();
  const variables = FunctionVariables.of(checker, fn);
  const parameters =
    variables &&
    parametersOf(checker, fn).map((p) =>
      p && variables.lasting(p.symbol) === "fixed" ? p : undefined
    );
  return { requires, ensures, parameters };
}

/**
 * Which labels of `fn` are contract blocks. Undefined in a file whose operators
 * may run other code, or that has a part that is not expanded.
 */
function labelKindOf(program: ts.Program, fn: SummarisedFunction): ContractLabelKind | undefined {
  // The file may not have been transformed yet, so its imports are read here.
  const file = fn.getSourceFile();
  const scope = new ResolutionScopeTracker();
  scanImportsForScope(file, scope, program);
  const operatorsMayDispatch =
    scope.getActivatedOperatorSyntax(file.fileName).size > 0 ||
    scope.getDefinedTypeclasses(file.fileName).size > 0;
  // `ts-no-typesugar`, `"use no typesugar"`: something in the file is not expanded.
  if (operatorsMayDispatch || /\bno[- ]typesugar\b/.test(file.text)) return undefined;
  return blockKindsIn(program.getTypeChecker(), fn, (label) =>
    scope.getLabelBinding(file.fileName, label)
  );
}

/**
 * Which labels in `fn` are contract blocks: those the file imports from
 * contracts, and in a function with `@contract` those of the plain names.
 */
export function blockKindsIn(
  checker: ts.TypeChecker,
  fn: ts.FunctionLikeDeclaration,
  labelBinding: Parameters<typeof contractLabelKindIn>[0]["labelBinding"]
): ContractLabelKind {
  const body = fn.body && ts.isBlock(fn.body) ? fn.body : undefined;
  const labelKind = contractLabelKindIn({ labelBinding }, body);
  const isDecorated = decoratorsOf(fn).some((d) => isExport(checker, d, CONTRACT));
  return (label) => (isDecorated || labelBinding(label) ? labelKind(label) : undefined);
}

/** `written`, a condition of a function with `parameters`, as a caller can read it. */
function readable(
  program: ts.Program,
  written: ts.Expression,
  parameters: ReadonlyArray<NamedParameter | undefined>,
  result?: { readonly name: string | undefined; readonly kind: Kind }
): ts.Expression | undefined {
  const checker = program.getTypeChecker();
  return portable(written, {
    nameOf: (node) => {
      // By text, as the check itself binds it.
      if (result && node.text === result.name) {
        return COMPARED.has(result.kind) ? RESULT : undefined;
      }
      const symbol = variableOf(checker, node);
      const parameter = symbol && parameters.find((p) => p?.symbol === symbol);
      if (parameter || !symbol) return parameter?.name;
      const isGlobal =
        node.text === "undefined"
          ? !symbol.declarations?.length
          : STANDARD_GLOBALS.has(node.text) && isLibSymbol(program, symbol);
      return isGlobal ? node.text : undefined;
    },
    isOld: (callee) => result !== undefined && isExport(checker, callee, OLD),
  });
}

/** From the `ensures:` blocks of a function in this program. */
function readBlocks(program: ts.Program, fn: SummarisedFunction): CalleeSummary | undefined {
  const contract = contractOf(program, fn);
  const checker = program.getTypeChecker();
  const signature = checker.getSignatureFromDeclaration(fn);
  const parameters = contract?.parameters;
  if (!contract?.ensures.length || !signature || !parameters) return undefined;
  if (parameters.some((p) => p?.name === RESULT)) return undefined;
  const isAwaited = hasModifier(fn, ts.SyntaxKind.AsyncKeyword);
  const returned = checker.getReturnTypeOfSignature(signature);
  const result = kindOf(checker, (isAwaited && checker.getAwaitedType(returned)) || returned);

  const conditions = contract.ensures.flatMap(({ conditions, resultParam: name }) =>
    conditions.flatMap(({ expression: written }) => {
      const expression = readable(program, written, parameters, { name, kind: result });
      return expression ? [{ expression, written }] : [];
    })
  );
  return conditions.length === 0
    ? undefined
    : { name: nameOf(fn), declaration: fn, parameters, result, isAwaited, conditions };
}

/** The texts of the tags called `name` that `@contract` left on a published function. */
function tagTexts(fn: SummarisedFunction, name: string): string[] {
  return ts
    .getJSDocTags(fn)
    .filter((tag) => tag.tagName.text === name && isJSDocTagAtLineStart(tag))
    .map((tag) => (ts.getTextOfJSDocComment(tag.comment) ?? "").trim());
}

/** A condition from a tag. `nameOf` says what a name in it is, but for the globals. */
function readTag(
  text: string,
  nameOf: (name: string) => string | undefined
): ts.Expression | undefined {
  const parsed = parseExpressionText(text, "contract-tag.ts");
  return (
    parsed &&
    portable(parsed.expression, {
      nameOf: ({ text: name }) => nameOf(name) ?? (STANDARD_GLOBALS.has(name) ? name : undefined),
      isOld: () => false,
    })
  );
}

/** From the tags `@contract` left on a published function. */
function readTags(program: ts.Program, fn: SummarisedFunction): CalleeSummary | undefined {
  const checker = program.getTypeChecker();
  const statuses = tagTexts(fn, STATUS_TAG);
  if (statuses.length !== 1) return undefined;
  const [status, ...assumes] = statuses[0].split(/\s+/);
  if (status !== "proven" && status !== "checked") return undefined;
  if (!assumes.every((word) => ASSUMPTION.test(word))) return undefined;

  const signature = checker.getSignatureFromDeclaration(fn);
  if (!signature) return undefined;
  const parameters = parametersOf(checker, fn);
  if (parameters.some((p) => p?.name === RESULT)) return undefined;
  const returned = checker.getReturnTypeOfSignature(signature);
  const awaited = checker.getAwaitedType(returned) ?? returned;
  const result = kindOf(checker, awaited);

  const isKnown = (name: string): boolean =>
    name === RESULT ? COMPARED.has(result) : parameters.some((p) => p?.name === name);
  const conditions = tagTexts(fn, ENSURES_TAG).flatMap((text) => {
    const expression = readTag(text, (name) => (isKnown(name) ? name : undefined));
    return expression ? [{ expression }] : [];
  });
  return conditions.length === 0
    ? undefined
    : {
        name: nameOf(fn),
        declaration: fn,
        parameters,
        result,
        isAwaited: awaited !== returned,
        conditions,
        published: { package: packageNameOfFile(fn.getSourceFile().fileName), status, assumes },
      };
}

/**
 * What `declaration` requires of a call, or undefined when that is nothing or
 * can't be read. A condition no caller can check is listed too, so that its
 * calls can be counted.
 */
export function requiresOf(
  program: ts.Program,
  declaration: SummarisedFunction
): CalleeRequires | undefined {
  const { requires } = cacheFor(program);
  let found = requires.get(declaration);
  if (found === undefined) {
    const read = declaration.getSourceFile().isDeclarationFile ? taggedRequires : writtenRequires;
    requires.set(declaration, (found = read(program, declaration) ?? null));
  }
  return found ?? undefined;
}

function writtenRequires(program: ts.Program, fn: SummarisedFunction): CalleeRequires | undefined {
  const contract = contractOf(program, fn);
  if (!contract?.requires.length) return undefined;
  const parameters = contract.parameters ?? [];
  return {
    name: nameOf(fn),
    parameters,
    conditions: contract.requires.map(({ expression: written, message }) => ({
      expression: readable(program, written, parameters),
      written,
      text: written.getText().replace(/\s+/g, " "),
      ...(message !== undefined && { message }),
    })),
  };
}

function taggedRequires(program: ts.Program, fn: SummarisedFunction): CalleeRequires | undefined {
  const texts = tagTexts(fn, REQUIRES_TAG);
  if (texts.length === 0) return undefined;
  const parameters = parametersOf(program.getTypeChecker(), fn);
  const nameOfParameter = (name: string): string | undefined =>
    parameters.some((p) => p?.name === name) ? name : undefined;
  return {
    name: nameOf(fn),
    parameters,
    conditions: texts.map((text) => ({ expression: readTag(text, nameOfParameter), text })),
    published: { package: packageNameOfFile(fn.getSourceFile().fileName) },
  };
}

/** What may follow the status: a fact source's name (`plugin:z3`). */
const ASSUMPTION = /^[\w:.-]+$/;

/** The parameters by position (`this` has none), leaving out those a condition can't be about. */
function parametersOf(
  checker: ts.TypeChecker,
  fn: SummarisedFunction
): ReadonlyArray<NamedParameter | undefined> {
  return fn.parameters
    .filter((p) => !(ts.isIdentifier(p.name) && p.name.text === "this"))
    .map((p) => {
      const symbol = ts.isIdentifier(p.name) ? checker.getSymbolAtLocation(p.name) : undefined;
      if (!symbol || p.dotDotDotToken || STANDARD_GLOBALS.has(symbol.name)) return undefined;
      // `hi?: number` and `hi = 10`: a call that passes a number gives it.
      const kind = kindOf(checker, checker.getNonNullableType(checker.getTypeOfSymbol(symbol)));
      return COMPARED.has(kind) ? { name: symbol.name, kind, symbol } : undefined;
    });
}

function nameOf(fn: SummarisedFunction): string {
  const own = fn.name && ts.isIdentifier(fn.name) ? fn.name.text : "(function)";
  return ts.isClassDeclaration(fn.parent) ? `${fn.parent.name?.text ?? "(class)"}.${own}` : own;
}

// ---------------------------------------------------------------------------
// Which functions `@contract` expands, and nothing else changes
// ---------------------------------------------------------------------------

const CONTRACT = { module: "@typesugar/contracts", name: "contract" };
const OLD = { module: "@typesugar/contracts", name: "old" };
const PURE = { module: "@typesugar/type-system", name: "pure" };

/**
 * A function of a module, or a static method of a class of one. One declared
 * inside another function, or written in JavaScript, is left out.
 */
function isPlainPlace(fn: SummarisedFunction): boolean {
  const file = fn.getSourceFile();
  if (!ts.isExternalModule(file) || !/\.[cm]?tsx?$/.test(file.fileName)) return false;
  const of = fn.parent;
  if (of === file) return ts.isFunctionDeclaration(fn);
  if (!ts.isClassDeclaration(of) || of.parent !== file || !ts.isIdentifier(fn.name!)) return false;
  if (!hasModifier(fn, ts.SyntaxKind.StaticKeyword)) return false;
  // `static [key]() {}` may have the method's name.
  const mayRedefine = (m: ts.ClassElement): boolean =>
    m.name !== undefined &&
    ts.isComputedPropertyName(m.name) &&
    ts.canHaveModifiers(m) &&
    hasModifier(m, ts.SyntaxKind.StaticKeyword);
  return !of.members.some(mayRedefine);
}

/** Does no decorator or macro but contracts' own, and `@pure`, get to replace the function? */
function isOnlyOurs(program: ts.Program, fn: SummarisedFunction): boolean {
  const checker = program.getTypeChecker();
  const holders: readonly ts.HasJSDoc[] = ts.isClassDeclaration(fn.parent) ? [fn, fn.parent] : [fn];
  return holders.every(
    (node) =>
      decoratorsOf(node).every(
        (d) => node === fn && (isExport(checker, d, CONTRACT) || isExport(checker, d, PURE))
      ) && !hasOtherMacroTag(node)
  );
}

/** Does a JSDoc tag on `node` run a macro that is not contracts' own or `@pure`? */
function hasOtherMacroTag(node: ts.Node): boolean {
  // By name, as the transformer finds the macro a tag runs (CLAUDE.md's list).
  return ts
    .getJSDocTags(node)
    .some((tag) =>
      globalRegistry
        .getCandidates(tag.tagName.text, "attribute")
        .some(
          (m) =>
            ![CONTRACT, PURE].some((ours) => m.name === ours.name) ||
            (m.module !== undefined && !m.module.startsWith("@typesugar/"))
        )
    );
}

/**
 * May a macro on `node`, by decorator or JSDoc tag, put other code in its place?
 * An ordinary decorator runs beside the code as written.
 */
export function mayBeRewritten(checker: ts.TypeChecker, node: ts.Node): boolean {
  return (
    hasOtherMacroTag(node) ||
    decoratorsOf(node).some((d) => {
      if ([CONTRACT, PURE].some((ours) => isExport(checker, d, ours))) return false;
      const callee = ts.isCallExpression(d.expression) ? d.expression.expression : d.expression;
      const name =
        declaredExportOf(checker, callee)?.name ??
        (ts.isIdentifier(callee) ? callee.text : undefined);
      return name !== undefined && globalRegistry.getCandidates(name, "attribute").length > 0;
    })
  );
}

function decoratorsOf(node: ts.Node): readonly ts.Decorator[] {
  // TypeScript itself has no decorators on a function.
  const { modifiers } = node as { modifiers?: ts.NodeArray<ts.ModifierLike> };
  return modifiers?.filter(ts.isDecorator) ?? [];
}

function isExport(
  checker: ts.TypeChecker,
  node: ts.Decorator | ts.Expression,
  { module, name }: { module: string; name: string }
): boolean {
  let expression = ts.isDecorator(node) ? node.expression : node;
  if (ts.isDecorator(node) && ts.isCallExpression(expression)) expression = expression.expression;
  const target = declaredExportOf(checker, expression);
  return target?.module === module && target.name === name;
}

// ---------------------------------------------------------------------------
// Conditions a caller can read
// ---------------------------------------------------------------------------

interface Names {
  /** What a caller knows the name as; undefined when it is not one of those it may see. */
  nameOf(node: ts.Identifier): string | undefined;
  isOld(callee: ts.Expression): boolean;
}

/**
 * `condition` as a caller can read it, or undefined if any part of it can't be.
 * Nothing in the result binds a name, so replacing the names captures none.
 * `old(p)` is `p`, which nothing assigns.
 */
function portable(condition: ts.Expression, names: Names): ts.Expression | undefined {
  const f = ts.factory;
  const read = (e: ts.Expression): ts.Expression | undefined => portable(e, names);
  const node = unwrap(condition);
  if (ts.isIdentifier(node)) {
    const name = names.nameOf(node);
    return name === undefined ? undefined : f.createIdentifier(name);
  }
  if (ts.isNumericLiteral(node)) {
    return Number.isFinite(Number(node.text)) ? f.createNumericLiteral(node.text) : undefined;
  }
  if (ts.isStringLiteralLike(node)) return f.createStringLiteral(node.text);
  switch (node.kind) {
    case ts.SyntaxKind.TrueKeyword:
      return f.createTrue();
    case ts.SyntaxKind.FalseKeyword:
      return f.createFalse();
    case ts.SyntaxKind.NullKeyword:
      return f.createNull();
  }
  if (ts.isPrefixUnaryExpression(node)) {
    const operand = UNARY.has(node.operator) ? read(node.operand) : undefined;
    return operand && f.createPrefixUnaryExpression(node.operator, operand);
  }
  if (ts.isTypeOfExpression(node)) {
    const operand = read(node.expression);
    return operand && f.createTypeOfExpression(operand);
  }
  if (ts.isBinaryExpression(node)) {
    const { kind } = node.operatorToken;
    const left = isReadOperator(kind) ? read(node.left) : undefined;
    const right = left && read(node.right);
    return right && f.createBinaryExpression(left, kind as ts.BinaryOperator, right);
  }
  if (ts.isOptionalChain(node)) return undefined;
  if (ts.isPropertyAccessExpression(node)) {
    const object = node.name.text === "length" ? read(node.expression) : undefined;
    return object && f.createPropertyAccessExpression(object, "length");
  }
  if (ts.isCallExpression(node)) {
    const callee = unwrap(node.expression);
    const args = node.arguments.map((a) => (ts.isSpreadElement(a) ? undefined : read(a)));
    if (names.isOld(callee)) return args.length === 1 ? args[0] : undefined;
    let called: ts.Expression | undefined;
    if (ts.isIdentifier(callee)) called = read(callee);
    else if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.name)) {
      const object = read(callee.expression);
      called = object && f.createPropertyAccessExpression(object, callee.name.text);
    }
    return called && args.every((a) => a !== undefined)
      ? f.createCallExpression(called, undefined, args)
      : undefined;
  }
  return undefined;
}

const UNARY: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.ExclamationToken,
  ts.SyntaxKind.MinusToken,
  ts.SyntaxKind.PlusToken,
]);

const printer = ts.createPrinter({ removeComments: true });
const NO_FILE = ts.createSourceFile("contract-ensures.ts", "", ts.ScriptTarget.Latest);

/** A condition's text for a JSDoc tag; undefined when a comment can't carry it unchanged. */
export function tagTextOf(expression: ts.Expression): string | undefined {
  const text = printer.printNode(ts.EmitHint.Expression, expression, NO_FILE);
  return /[@`{}\r\n]|\*\//.test(text) ? undefined : text;
}

// ---------------------------------------------------------------------------
// Recursion
// ---------------------------------------------------------------------------

/**
 * May a call of `callee` run `caller` again, through functions with summaries?
 * Then its promise may have been proven from `caller`'s own, and a proof in
 * `caller` that used it would go round in a circle.
 */
export function callsBack(
  program: ts.Program,
  callee: SummarisedFunction,
  caller: SummarisedFunction
): boolean {
  const seen = new Set<SummarisedFunction>();
  const waiting = [callee];
  for (let fn = waiting.pop(); fn; fn = waiting.pop()) {
    if (fn === caller) return true;
    if (seen.has(fn)) continue;
    seen.add(fn);
    waiting.push(...summarisedCallsOf(program, fn));
  }
  return false;
}

function summarisedCallsOf(
  program: ts.Program,
  fn: SummarisedFunction
): ReadonlySet<SummarisedFunction> {
  const { calls } = cacheFor(program);
  let found = calls.get(fn);
  if (!found) {
    const called = new Set<SummarisedFunction>();
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node)) {
        const callee = resolveCallee(program, unwrap(node.expression));
        if (callee && summaryOf(program, callee)) called.add(callee);
      }
      ts.forEachChild(node, visit);
    };
    if (fn.body) visit(fn.body);
    calls.set(fn, (found = called));
  }
  return found;
}
