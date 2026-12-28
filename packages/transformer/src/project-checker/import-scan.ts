/**
 * What a declaration file imports and declares for others, from its tokens alone: what
 * TypeScript 6 collects from the syntax tree to make a program (`collectExternalModuleReferences`).
 */

import * as ts from "typescript";

const { SyntaxKind } = ts;

export interface ModuleFacts {
  /** Has it a top-level `import` or `export`? */
  readonly isModule: boolean;
  /** Specifiers of imports and re-exports, then those of `import("…")` types. */
  readonly imports: readonly ts.StringLiteral[];
  /** The names in `declare module "…"` and `declare global` that add to another module. */
  readonly augmentations: readonly (ts.StringLiteral | ts.Identifier)[];
  /** The names of the modules that a script declares. */
  readonly ambientModules: readonly string[];
  /** Has it an `export as namespace X`, a global name for the module? */
  readonly isAlsoGlobal: boolean;
}

/** Undefined for a file with something rare, such as import attributes: that has to be parsed. */
export function scanModule(text: string): ModuleFacts | undefined {
  try {
    return new ModuleScan(text).facts();
  } catch (error) {
    if (error === UNSURE) return undefined;
    throw error;
  }
}

const UNSURE = new Error("a file that has to be parsed");

/** What comes before `global {` at the start of a statement, as a rule. */
const BEFORE_STATEMENT = new Set([
  SyntaxKind.Unknown, // the start of the file
  SyntaxKind.SemicolonToken,
  SyntaxKind.CloseBraceToken,
  SyntaxKind.OpenBraceToken,
  SyntaxKind.DeclareKeyword,
]);

/** The names of declarations that `global` can be too. */
const BEFORE_NAME = new Set([
  SyntaxKind.InterfaceKeyword,
  SyntaxKind.ClassKeyword,
  SyntaxKind.EnumKeyword,
  SyntaxKind.NamespaceKeyword,
  SyntaxKind.ModuleKeyword,
  SyntaxKind.TypeKeyword,
]);

class ModuleScan {
  private readonly scanner: ts.Scanner;
  private token: ts.SyntaxKind = SyntaxKind.Unknown;
  private before: ts.SyntaxKind = SyntaxKind.Unknown;
  /** The braces that are open: those of a template literal type, and others. */
  private readonly open: ("template" | "block")[] = [];

  private isModule = false;
  private isAlsoGlobal = false;
  private readonly imports: ts.StringLiteral[] = [];
  private readonly importTypes: ts.StringLiteral[] = [];
  /** The modules declared at the top, with what their bodies have, which only counts in a script. */
  private readonly declared: {
    readonly name: ts.StringLiteral | ts.Identifier;
    readonly imports: ts.StringLiteral[];
    readonly augmentations: (ts.StringLiteral | ts.Identifier)[];
  }[] = [];
  /** Is it in the last of them? */
  private isInDeclared = false;

  constructor(text: string) {
    this.scanner = ts.createScanner(
      ts.ScriptTarget.Latest,
      /* skipTrivia */ true,
      ts.LanguageVariant.Standard,
      text,
      unsure
    );
  }

  facts(): ModuleFacts {
    for (this.next(); this.token !== SyntaxKind.EndOfFileToken; ) this.scan();
    if (this.open.length > 0) unsure();
    const { isModule, isAlsoGlobal, declared, importTypes } = this;
    return isModule
      ? {
          isModule,
          isAlsoGlobal,
          imports: [...this.imports, ...importTypes],
          augmentations: declared.map(({ name }) => name),
          ambientModules: [],
        }
      : {
          isModule,
          isAlsoGlobal,
          imports: [...declared.flatMap(({ imports }) => imports), ...importTypes],
          augmentations: declared.flatMap(({ augmentations }) => augmentations),
          ambientModules: declared.map(({ name }) => name.text),
        };
  }

  /** At the top of the file, or of a module that it declares? */
  private get isStatementLevel(): boolean {
    return this.open.length === (this.isInDeclared ? 1 : 0);
  }

  /** Is it at a token of that kind? */
  private is(kind: ts.SyntaxKind): boolean {
    return this.token === kind;
  }

  private next(): ts.SyntaxKind {
    this.before = this.token;
    this.token = this.scanner.scan();
    return this.token;
  }

  /** Goes on from the token it is at, past what starts with that. */
  private scan(): void {
    switch (this.token) {
      case SyntaxKind.TemplateHead:
        this.open.push("template");
        break;
      case SyntaxKind.OpenBraceToken:
        this.open.push("block");
        break;
      case SyntaxKind.CloseBraceToken:
        this.close();
        break;
      case SyntaxKind.ImportKeyword:
        return this.import();
      case SyntaxKind.ExportKeyword:
        if (!this.isStatementLevel) break;
        return this.export();
      case SyntaxKind.ModuleKeyword:
        if (!this.isStatementLevel) break;
        if (this.next() !== SyntaxKind.StringLiteral) return;
        // On the next line, it is another statement: `let v: typeof module`, `"use strict"`.
        if (!this.scanner.hasPrecedingLineBreak()) this.declare(this.literal());
        return;
      case SyntaxKind.GlobalKeyword:
        if (!this.isStatementLevel || BEFORE_NAME.has(this.before)) break;
        return this.global();
    }
    this.next();
  }

  private close(): void {
    if (this.open.at(-1) === "template") {
      this.token = this.scanner.reScanTemplateToken(/* isTaggedTemplate */ false);
      if (this.token !== SyntaxKind.TemplateTail) return;
    }
    if (this.open.length === 0) unsure();
    this.open.pop();
    if (this.open.length === 0) this.isInDeclared = false;
  }

  /** `import "x"`, `import a, { b } from "x"`, `import a = b.c`, or the type `import("x")`. */
  private import(): void {
    const isStatement = this.isStatementLevel;
    const { before } = this;
    if (this.next() === SyntaxKind.OpenParenToken) {
      if (this.next() !== SyntaxKind.StringLiteral) return; // a method with that name
      const literal = this.literal();
      if (this.next() !== SyntaxKind.CloseParenToken) unsure();
      const { factory } = ts;
      setParents(factory.createImportTypeNode(factory.createLiteralTypeNode(literal)), literal);
      this.importTypes.push(literal);
      return;
    }
    if (!isStatement || before === SyntaxKind.DotToken) return; // a property with that name
    const names: string[] = [];
    if (!this.is(SyntaxKind.StringLiteral)) {
      while (!this.is(SyntaxKind.FromKeyword) || this.isName()) {
        if (this.is(SyntaxKind.EqualsToken)) return this.alias();
        if (this.is(SyntaxKind.EndOfFileToken)) unsure();
        names.push(this.word());
        this.next();
      }
      if (this.next() !== SyntaxKind.StringLiteral) unsure();
    }
    const literal = this.literal();
    const clause = names.length > 0 ? importClause(names) : undefined;
    setParents(ts.factory.createImportDeclaration(undefined, clause, literal), literal);
    this.imported(literal);
    this.isModule ||= !this.isInDeclared;
  }

  /** `import from from "x"`: is it the first one? */
  private isName(): boolean {
    return this.scanner.lookAhead(() => {
      const next = this.scanner.scan();
      return next !== SyntaxKind.StringLiteral;
    });
  }

  /** At the `=` of `import a = b.c`, which has nothing, or of `import a = require("x")`. */
  private alias(): void {
    if (this.next() !== SyntaxKind.RequireKeyword) return;
    if (this.next() !== SyntaxKind.OpenParenToken) return; // a namespace with that name
    if (this.next() !== SyntaxKind.StringLiteral) unsure();
    const { factory } = ts;
    const literal = this.literal();
    const reference = factory.createExternalModuleReference(literal);
    setParents(factory.createImportEqualsDeclaration(undefined, false, "", reference), literal);
    if (this.next() !== SyntaxKind.CloseParenToken) unsure();
    this.imported(literal);
    this.isModule ||= !this.isInDeclared;
  }

  /** `export … from "x"`, or anything else that is exported. */
  private export(): void {
    this.next();
    if (this.is(SyntaxKind.AsKeyword)) this.isAlsoGlobal ||= !this.isInDeclared;
    else this.isModule ||= !this.isInDeclared;
    if (this.is(SyntaxKind.TypeKeyword)) this.next();
    const { factory } = ts;
    let clause: ts.NamedExportBindings | undefined;
    if (this.is(SyntaxKind.OpenBraceToken)) {
      const names: string[] = [];
      while (this.next() !== SyntaxKind.CloseBraceToken) {
        if (this.is(SyntaxKind.EndOfFileToken)) unsure();
        names.push(this.word());
      }
      if (this.next() !== SyntaxKind.FromKeyword) return;
      const of = specifiers(names).map((n) => factory.createExportSpecifier(false, ...n));
      clause = factory.createNamedExports(of);
    } else if (this.is(SyntaxKind.AsteriskToken)) {
      if (this.next() === SyntaxKind.AsKeyword) {
        this.next();
        clause = factory.createNamespaceExport(factory.createIdentifier(this.word()));
        this.next();
      }
      if (!this.is(SyntaxKind.FromKeyword)) unsure();
    } else {
      return;
    }
    if (this.next() !== SyntaxKind.StringLiteral) unsure();
    const literal = this.literal();
    setParents(factory.createExportDeclaration(undefined, false, clause, literal), literal);
    this.imported(literal);
  }

  /** Adds what a statement imports, and goes past it. */
  private imported(literal: ts.StringLiteral): void {
    this.next();
    const isWith = this.is(SyntaxKind.WithKeyword) || this.is(SyntaxKind.AssertKeyword);
    if (isWith) unsure(); // attributes can change where it leads
    if (literal.text === "") return;
    const declared = this.isInDeclared ? this.declared.at(-1) : undefined;
    if (!declared) this.imports.push(literal);
    else if (!ts.isExternalModuleNameRelative(literal.text)) declared.imports.push(literal);
  }

  /** `declare global {`, unless it is something else's name. */
  private global(): void {
    const { before } = this;
    const name = ts.factory.createIdentifier("global");
    this.place(name);
    if (this.next() !== SyntaxKind.OpenBraceToken) return;
    if (!BEFORE_STATEMENT.has(before)) unsure();
    this.declare(name);
  }

  /** `declare module "x"`, at its name. */
  private declare(name: ts.StringLiteral | ts.Identifier): void {
    if (ts.isStringLiteral(name)) this.next();
    const { factory } = ts;
    const flags = ts.isIdentifier(name) ? ts.NodeFlags.GlobalAugmentation : ts.NodeFlags.None;
    setParents(factory.createModuleDeclaration(undefined, name, undefined, flags), name);
    const declared = this.isInDeclared ? this.declared.at(-1) : undefined;
    if (declared) {
      if (!ts.isExternalModuleNameRelative(name.text)) declared.augmentations.push(name);
    } else {
      this.declared.push({ name, imports: [], augmentations: [] });
      this.isInDeclared = this.is(SyntaxKind.OpenBraceToken);
    }
  }

  /** A name, or a sign between names. */
  private word(): string {
    const { scanner } = this;
    const isText = this.is(SyntaxKind.StringLiteral);
    if (isText && scanner.getTokenValue() === ",") unsure(); // as the sign is
    const isName = isText || scanner.isIdentifier() || scanner.isReservedWord();
    return isName ? scanner.getTokenValue() : (ts.tokenToString(this.token) ?? unsure());
  }

  private literal(): ts.StringLiteral {
    const literal = ts.factory.createStringLiteral(this.scanner.getTokenValue());
    this.place(literal);
    return literal;
  }

  private place(node: ts.Node): void {
    ts.setTextRange(node, {
      pos: this.scanner.getTokenFullStart(),
      end: this.scanner.getTokenEnd(),
    });
  }
}

/** Of `type a, { b, type c as d }`, `* as a` or `defer * as a`. A string that is a name has no quotes here. */
function importClause(words: readonly string[]): ts.ImportClause {
  const { factory } = ts;
  const isForTypes = words[0] === "type" && words.length > 1 && words[1] !== ",";
  const isDeferred = words[0] === "defer" && words[1] === "*";
  const [first, ...others] = isForTypes || isDeferred ? words.slice(1) : words;
  const isName = first !== "{" && first !== "*";
  const bindings = isName ? others.slice(1) : [first, ...others];
  const named =
    bindings[0] === "*"
      ? factory.createNamespaceImport(factory.createIdentifier(bindings[2]))
      : bindings[0] === "{"
        ? factory.createNamedImports(
            specifiers(bindings.slice(1, -1)).map((n) => factory.createImportSpecifier(false, ...n))
          )
        : undefined;
  return factory.createImportClause(
    undefined,
    isName ? factory.createIdentifier(first) : undefined,
    named
  );
}

/** Of `a, type b, c as d, type e as f`: the name it had, if it gets another, and the one it has. */
function specifiers(
  words: readonly string[]
): (readonly [ts.Identifier | undefined, ts.Identifier])[] {
  const { factory } = ts;
  const found: (readonly [ts.Identifier | undefined, ts.Identifier])[] = [];
  let from = 0;
  for (let i = 0; i <= words.length; i += 1) {
    if (i < words.length && words[i] !== ",") continue;
    // `type` can be a name too: only its place tells.
    const names = words.slice(from, i);
    const [name, , as] = names.length % 2 === 0 ? names.slice(1) : names;
    from = i + 1;
    if (name === undefined) continue; // after the last comma
    found.push([
      as === undefined ? undefined : factory.createIdentifier(name),
      factory.createIdentifier(as ?? name),
    ]);
  }
  return found;
}

function unsure(): never {
  throw UNSURE;
}

/** As in a syntax tree, up from `name`. */
function setParents(top: ts.Node, name: ts.Node): void {
  const visit = (node: ts.Node): void =>
    ts.forEachChild(node, (child) => {
      (child as { parent: ts.Node }).parent = node;
      visit(child);
    });
  visit(top);
  if (!name.parent) throw new Error("a name outside its statement");
}
