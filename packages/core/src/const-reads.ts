/**
 * Whether the initializer of a `const` still tells what an object or array holds.
 *
 * `const` fixes the binding, not the value: after `limits.max = 9` or
 * `names.push("x")` the initializer is out of date. The rule:
 *
 * An object constant is known when every use of its name in the file reads a
 * primitive member directly, asks an array a question, prints it with `console`,
 * or is a type, an export or an argument of a macro that evaluates it. An array
 * or object that holds only primitives may also be looped over, copied and used
 * with array methods, because nothing they hand out can change it. `as const`
 * allows any other use. A write through the name always counts, `as const` or not.
 *
 * `this` inside the initializer counts as the constant's name. Nothing else
 * that may hold the object is followed: without `as const`, giving it a second
 * name is itself a use that isn't allowed. What a member holds comes from the
 * evaluated value, because a type can be wrong; the type decides only for a
 * member that evaluation doesn't know. References are compared by symbol, and
 * other files aren't searched.
 */

import * as ts from "typescript";
import type { ComptimeValue } from "./types.js";
import {
  assignmentTargets,
  isPrimitive,
  outermost,
  skipWrappers,
  takesFewer,
} from "./assignment-targets.js";
import { forEachDescendant } from "./ast-utils.js";
import { declaringFiles } from "./checker-internals.js";
import { packageNameOfFile } from "./package-identity.js";
import { sourceTextOf } from "./source-text.js";

const words = (text: string): ReadonlySet<string> => new Set(text.split(" "));

/** Array methods that change the array. */
const MUTATORS = words("copyWithin fill pop push reverse shift sort splice unshift");

/** Array methods whose result holds no element. */
const QUESTIONS = words("includes indexOf lastIndexOf");

/** Array methods that hand out only elements, and copies of an array of primitives. */
const COPIES = words("concat entries join keys slice toReversed toSorted toSpliced values with");

/** Array methods that call a function, with the array as its last argument. */
const CALLBACKS = words(
  "every filter find findIndex findLast findLastIndex flatMap forEach map reduce reduceRight some"
);

/** Global functions that change their first argument. */
const GLOBAL_WRITES = words(
  "Object.assign Object.defineProperties Object.defineProperty Object.setPrototypeOf " +
    "Reflect.defineProperty Reflect.deleteProperty Reflect.set Reflect.setPrototypeOf"
);

/** Global functions that copy an object or array of primitives. */
const GLOBAL_COPIES = words("Object.entries Object.keys Object.values Set");

/** The macros that evaluate their arguments and leave no reference to them in the output. */
const EVALUATING_MACROS = words(
  "comptime staticAssert compileError compileWarning includeStr includeBytes includeJson"
);

export const COMPTIME = words("comptime");

/** What the file does with the constant in one place. */
type Use = "reads" | "writes" | "other";

const PRIMITIVE_KINDS = words("number string boolean bigint null undefined");
const UNDEFINED: ComptimeValue = { kind: "undefined" };
/** A value the evaluator doesn't know. */
const UNKNOWN: ComptimeValue = { kind: "error", message: "" };

/** The uses of `this` and `super` in a constant's initializer. */
function thisIn(initializer: ts.Expression): ts.Expression[] {
  const found: ts.Expression[] = [];
  forEachDescendant(initializer, (node) => {
    if (node.kind === ts.SyntaxKind.ThisKeyword || node.kind === ts.SyntaxKind.SuperKeyword) {
      found.push(node as ts.Expression);
    }
    return !ts.isClassLike(node);
  });
  return found;
}

/** What `value[key]` may be. Without a key, any member. An array's methods aren't looked at here. */
function membersOf(value: ComptimeValue, key: string | undefined): ComptimeValue[] {
  if (value.kind === "array") {
    if (key === undefined) return [...value.elements, UNDEFINED];
    if (key === "length") return [{ kind: "number", value: value.elements.length }];
    return [value.elements[Number(key)] ?? UNDEFINED];
  }
  if (value.kind === "object") {
    if (key === undefined) return [...value.properties.values(), UNDEFINED];
    return [value.properties.get(key) ?? (key in Object.prototype ? UNKNOWN : UNDEFINED)];
  }
  return [PRIMITIVE_KINDS.has(value.kind) ? UNDEFINED : UNKNOWN];
}

interface FileIndex {
  readonly identifiers: Map<string, ts.Identifier[]>;
  /** What the file assigns, increments or deletes. */
  readonly written: Set<ts.Node>;
}
const indexes = new WeakMap<ts.SourceFile, FileIndex>();

/** Of the user's source, so nothing a macro adds is missed. */
function indexOf(file: ts.SourceFile): FileIndex {
  let index = indexes.get(file);
  if (index) return index;
  index = { identifiers: new Map(), written: new Set() };
  indexes.set(file, index);
  const { identifiers, written } = index;
  forEachDescendant(file, (node) => {
    if (ts.isIdentifier(node)) {
      const same = identifiers.get(node.text);
      if (same) same.push(node);
      else identifiers.set(node.text, [node]);
    }
    if (ts.isDeleteExpression(node)) written.add(skipWrappers(node.expression));
    for (const target of assignmentTargets(node)) written.add(target);
  });
  return index;
}

export class ConstReads {
  private readonly checker: ts.TypeChecker;
  private readonly referencesBySymbol = new Map<ts.Symbol, ts.Identifier[]>();

  constructor(private readonly program: ts.Program) {
    this.checker = program.getTypeChecker();
  }

  /**
   * Why the initializer doesn't tell what the constant holds, or undefined when
   * it does. `value` is what the initializer evaluates to. Uses inside
   * `evaluated`, the expression being worked out, don't count: evaluating a
   * write is an error by itself.
   */
  whyUnknown(
    declaration: ts.VariableDeclaration & { name: ts.Identifier; initializer: ts.Expression },
    value: ComptimeValue,
    evaluated: ts.Node | undefined
  ): string | undefined {
    const { name, initializer } = declaration;
    const file = name.getSourceFile();
    const lineOf = (node: ts.Node) =>
      `line ${file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1}`;

    let other: ts.Node | undefined;
    for (const node of thisIn(initializer)) {
      const use = this.useOf(node, UNKNOWN);
      if (use === "writes") {
        return `${lineOf(node)} changes it through '${sourceTextOf(node, file)}'; move the value into a constant of its own`;
      }
      if (use === "other") other ??= node;
    }
    for (const node of this.referencesTo(name)) {
      const isEvaluated =
        evaluated?.getSourceFile() === file &&
        evaluated.pos <= node.pos &&
        node.end <= evaluated.end;
      if (isEvaluated) continue;
      const use = this.useOf(node, value);
      if (use === "writes") return `${lineOf(node)} changes it`;
      if (use === "other") other ??= node;
    }
    if (!other || this.isAsConst(initializer)) return undefined;
    // TypeScript takes `as const` only after a literal.
    const literal = skipWrappers(initializer);
    const isLiteral = ts.isObjectLiteralExpression(literal) || ts.isArrayLiteralExpression(literal);
    const copy = value.kind === "array" ? "[...x]" : "{ ...x }";
    const wayOut = isLiteral
      ? "'as const' marks it as fixed"
      : `'${copy} as const' makes a copy that is fixed`;
    return `${lineOf(other)} may change it; ${wayOut}`;
  }

  /** `x as const`, also inside `comptime(...)`: TypeScript doesn't allow it around a call. */
  private isAsConst(node: ts.Expression): boolean {
    for (; skipWrappers(node) !== node; node = (node as ts.AsExpression).expression) {
      if (ts.isAssertionExpression(node) && ts.isConstTypeReference(node.type)) return true;
    }
    if (!ts.isCallExpression(node) || node.arguments.length !== 1) return false;
    if (!ts.isIdentifier(node.expression) || !this.isMacro(node.expression, COMPTIME)) return false;
    const [value] = node.arguments;
    if (!ts.isArrowFunction(value)) return this.isAsConst(value);
    return !ts.isBlock(value.body) && this.isAsConst(value.body);
  }

  /** The uses of `name`'s constant in its file, but for types, exports and macro arguments. */
  private referencesTo(name: ts.Identifier): ts.Identifier[] {
    const symbol = this.checker.getSymbolAtLocation(name);
    if (!symbol) return [name];
    let references = this.referencesBySymbol.get(symbol);
    if (!references) {
      references = (indexOf(name.getSourceFile()).identifiers.get(name.text) ?? []).filter(
        (id) => id !== name && this.referencedSymbol(id) === symbol && !this.leavesNoTrace(id)
      );
      this.referencesBySymbol.set(symbol, references);
    }
    return references;
  }

  private referencedSymbol(id: ts.Identifier): ts.Symbol | undefined {
    if (ts.isShorthandPropertyAssignment(id.parent) && id.parent.name === id) {
      return this.checker.getShorthandAssignmentValueSymbol(id.parent);
    }
    if (ts.isExportSpecifier(id.parent)) {
      return this.checker.getExportSpecifierLocalTargetSymbol(id.parent);
    }
    return this.checker.getSymbolAtLocation(id);
  }

  /** Whether the reference is an export, a type, or inside a macro call that is evaluated away. */
  private leavesNoTrace(id: ts.Identifier): boolean {
    if (ts.isExportSpecifier(id.parent) || ts.isExportAssignment(outermost(id).parent)) {
      return true;
    }
    if (ts.isTypeAliasDeclaration(id.parent) || ts.isInterfaceDeclaration(id.parent)) return true;
    let node: ts.Node = id;
    while (ts.isQualifiedName(node.parent)) node = node.parent;
    if (ts.isTypeQueryNode(node.parent) || ts.isPartOfTypeNode(node)) return true;
    for (; node.parent; node = node.parent) {
      if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression !== id &&
        this.isMacro(node.expression, EVALUATING_MACROS)
      ) {
        return true;
      }
    }
    return false;
  }

  /**
   * What the file does with `reference`, whose value is `value`. Follows the
   * members read from it, up to a primitive or the place where one is used.
   */
  private useOf(reference: ts.Expression, value: ComptimeValue): Use {
    const { written } = indexOf(reference.getSourceFile());
    let node = reference;
    // A namespace's constant: `Limits.max`.
    if (ts.isPropertyAccessExpression(node.parent) && node.parent.name === node) node = node.parent;
    /** What `node` may be: several values after a key that isn't known. */
    let values = [value];
    for (;;) {
      if (written.has(node)) return "writes";
      node = outermost(node);
      const holder = node;
      if (values.every((v) => PRIMITIVE_KINDS.has(v.kind) || this.isPrimitiveMember(v, holder))) {
        return "reads";
      }
      const access = node.parent;
      if (!ts.isPropertyAccessExpression(access) && !ts.isElementAccessExpression(access)) break;
      if (access.expression !== node) break;

      const key = this.keyOf(access);
      const callee = outermost(access);
      const call = callee.parent;
      const isCall = ts.isCallExpression(call) && call.expression === callee;
      if (key !== undefined && MUTATORS.has(key) && values.some((v) => v.kind !== "object")) {
        return "writes";
      }
      const holders = values.filter((v) => !PRIMITIVE_KINDS.has(v.kind));
      if (isCall && holders.some((v) => v.kind === "array")) {
        if (key === undefined || holders.some((v) => v.kind !== "array")) return "other";
        if (key === "at") {
          values = holders.flatMap((v) => membersOf(v, undefined));
          node = call;
          continue;
        }
        return this.isHarmlessCall(key, call, holders) ? "reads" : "other";
      }
      values = values.flatMap((v) => membersOf(v, key));
      // A method the value doesn't have is an extension's, which is given the object.
      if (isCall && values.some((v) => v.kind === "undefined")) return "other";
      node = access;
    }

    const parent = node.parent;
    if (ts.isBinaryExpression(parent)) {
      const isQuestion = parent.operatorToken.kind === ts.SyntaxKind.InKeyword;
      return isQuestion && parent.right === node ? "reads" : "other";
    }
    const call = ts.isCallExpression(parent) || ts.isNewExpression(parent) ? parent : undefined;
    const args: readonly ts.Expression[] = call?.arguments ?? [];
    const callee = call && args.includes(node) ? this.globalName(call.expression) : "";
    if (GLOBAL_WRITES.has(callee) && args[0] === node) return "writes";
    if (callee.startsWith("console.")) return "reads";
    if (!values.every(holdsOnlyPrimitives)) return "other";
    const isCopied =
      ts.isSpreadElement(parent) ||
      ts.isSpreadAssignment(parent) ||
      ((ts.isForOfStatement(parent) || ts.isForInStatement(parent)) &&
        parent.expression === node) ||
      (ts.isVariableDeclaration(parent) && !ts.isIdentifier(parent.name)) ||
      GLOBAL_COPIES.has(callee);
    return isCopied ? "reads" : "other";
  }

  /** The property an access reads, or undefined when it isn't written as a literal. */
  private keyOf(
    access: ts.PropertyAccessExpression | ts.ElementAccessExpression
  ): string | undefined {
    if (ts.isPropertyAccessExpression(access)) return access.name.text;
    const key = access.argumentExpression;
    return ts.isStringLiteralLike(key) || ts.isNumericLiteral(key) ? key.text : undefined;
  }

  /** Whether the array method `name` only reads arrays that hold `values`. */
  private isHarmlessCall(
    name: string,
    call: ts.CallExpression,
    values: readonly ComptimeValue[]
  ): boolean {
    if (QUESTIONS.has(name)) return true;
    if (!values.every(holdsOnlyPrimitives)) return false;
    if (COPIES.has(name)) return true;
    if (!CALLBACKS.has(name) || !call.arguments.length) return false;
    // The array itself is the last argument: the third, or the fourth of `reduce`.
    return takesFewer(this.program, call.arguments[0], name.startsWith("reduce") ? 3 : 2);
  }

  /** `Set` or `Object.keys` for the JavaScript global of that name, else "". */
  private globalName(callee: ts.Expression): string {
    const isMember = ts.isPropertyAccessExpression(callee);
    const owner = isMember ? callee.expression : callee;
    if (!ts.isIdentifier(owner) || !this.isGlobal(owner, owner.text)) return "";
    return isMember ? `${owner.text}.${callee.name.text}` : owner.text;
  }

  /** Whether `id` is one of typesugar's macros, by the package it is declared in or imported from. */
  isMacro(id: ts.Identifier, names: ReadonlySet<string>): boolean {
    const symbol = this.checker.getSymbolAtLocation(id);
    if (!symbol) return false;
    let name = symbol.name;
    let owner: string | undefined;
    const target =
      symbol.flags & ts.SymbolFlags.Alias ? this.checker.getAliasedSymbol(symbol) : symbol;
    const file = declaringFiles(target)[0];
    if (file) {
      name = target.name;
      owner = packageNameOfFile(file.fileName);
    } else {
      // An import the program can't resolve.
      const specifier = symbol.declarations?.[0];
      if (!specifier || !ts.isImportSpecifier(specifier)) return false;
      const from = specifier.parent.parent.parent.moduleSpecifier;
      name = (specifier.propertyName ?? specifier.name).text;
      owner = ts.isStringLiteral(from) ? from.text : undefined;
    }
    return names.has(name) && (owner === "typesugar" || owner?.startsWith("@typesugar/") === true);
  }

  /** Whether `id` is the JavaScript global called `name`, not something declared over it. */
  isGlobal(id: ts.Identifier, name: string): boolean {
    if (id.text !== name) return false;
    // Generated code: the checker can't say what the name means there.
    const node = ts.getParseTreeNode(id);
    if (!node) return false;
    const symbol = this.checker.getSymbolAtLocation(node);
    // Without a declaration (`noLib`), nothing in the program shadows it.
    const files = symbol ? declaringFiles(symbol) : [];
    if (files.length === 0) return true;
    return !(symbol!.flags & ts.SymbolFlags.Alias) && files.some((f) => f.isDeclarationFile);
  }

  /** Whether evaluation doesn't know `value`, the value of `node`, and its type is a primitive. */
  private isPrimitiveMember(value: ComptimeValue, node: ts.Node): boolean {
    return value.kind === "error" && isPrimitive(this.checker.getTypeAtLocation(node));
  }
}

function holdsOnlyPrimitives(value: ComptimeValue): boolean {
  if (value.kind !== "array" && value.kind !== "object") return PRIMITIVE_KINDS.has(value.kind);
  const members = value.kind === "array" ? value.elements : [...value.properties.values()];
  return members.every((m) => PRIMITIVE_KINDS.has(m.kind));
}
