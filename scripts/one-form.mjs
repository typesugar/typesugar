// The retired forms of PEP-070 in code that people copy from: docs, READMEs, examples, samples and agent files.
//
// `node scripts/one-form.mjs [file…]` lists them. tests/one-form.test.ts runs it on the repository.
//
// A page that documents a retired form marks each of its blocks with a comment on a line above the fence:
//   <!-- retired-form: match(x, { … }) is removed in 1.0 -->
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

/** Macros whose JSDoc tag is the kept form everywhere. */
const TAGS = new Set(
  (
    "adt opaque extension tailrec service hkt reflect Generic typeclass schema existential phantom pure compiled fused derive impl " +
    "cfgAttr effect decidable codec since removed renamed"
  ).split(" ")
);
/** Macros that take an expression: a call where the declaration isn't a class or its member. */
const CALLS = new Map([
  ["layer", "layer<Service, [Requires]>(impl)"],
  ["laws", "laws(instance, myLaws, { arbitrary })"],
  ["verifyLaws", "laws(instance, myLaws, { arbitrary })"],
  ["testCases", "testCases(test, [[…]])"],
  ["defaultValue", '/** @defaultValue("…") */ or codecSchema<T>(version, defaults)'],
]);
/** Attribute macros that go, as a decorator or a tag. */
const RETIRED = new Map([
  ["deriving", "/** @derive(…) */"],
  ["instance", "/** @impl … */"],
  ["contract", "requires: / ensures: blocks alone"],
  ["mock", "mock<T>()"],
]);
const LABELS = new Map([
  ["let", "seq:"],
  ["all", "par:"],
]);
const FUNCTIONS = new Map([
  ["includeText", "includeStr"],
  ["registerExtension", "/** @extension */"],
  ["registerExtensions", "/** @extension */"],
]);

/** A fence, which can be in a quote or start a list item. One that ends a block can't start an item. */
const FENCE = /^((?:\s|>|(?:[-*+]|\d+[.)])\s)*)(```+|~~~+)\s*([\w-]*)/;
const FENCE_END = /^[\s>]*(```+|~~~+)\s*$/;
const TYPESCRIPT = /^(ts|typescript|tsx|mts|cts|js|javascript|jsx|mjs|cjs|diff)$/i;

/** The TypeScript in a file: all of it, or its fenced blocks. `allowed` is set by a `retired-form` comment. */
export function* codeIn(file, text) {
  if (!/\.mdx?$|\.mdc$/.test(file)) {
    yield { line: 0, code: text, tsx: file.endsWith("x") };
    return;
  }
  let open;
  let marked = false;
  const lines = text.split("\n");
  for (const [i, line] of lines.entries()) {
    const fence = FENCE.exec(line);
    if (open) {
      const isEnd = FENCE_END.exec(line)?.[1].startsWith(open.mark);
      if (!isEnd) open.lines.push(line);
      if (isEnd || i === lines.length - 1) {
        if (!open.allowed) yield* codeOf(open);
        open = undefined;
      }
    } else if (fence) {
      open = { mark: fence[2], language: fence[3], line: i + 1, lines: [], allowed: marked };
      open.isQuoted = fence[1].includes(">");
      // Of what is below it, also when the fence starts a list item.
      open.indent = open.isQuoted ? /^ */.exec(line)[0].length : fence[1].length;
      marked = false;
    } else if (/<!--\s*retired-form:/.test(line)) marked = true;
    else if (line.trim()) marked = false;
  }
}

function* codeOf({ language, line, lines, isQuoted, indent }) {
  lines = lines.map((l) => (l.slice(0, indent).trim() ? l : l.slice(indent)));
  if (isQuoted) lines = lines.map((l) => l.replace(/^[\s>]*?>\s?/, ""));
  if (language === "md" || language === "markdown") {
    for (const nested of codeIn("nested.md", lines.join("\n"))) {
      yield { ...nested, line: line + nested.line };
    }
  }
  if (!TYPESCRIPT.test(language)) return;
  // What a diff takes away may be a retired form, and its headers aren't code.
  if (language === "diff") {
    lines = lines.map((l) => (/^(-|@@|\+\+\+ |diff )/.test(l) ? "" : l.replace(/^[ +]/, "")));
  }
  yield { line, code: lines.join("\n"), tsx: /x$/i.test(language) };
}

/** The retired forms in a piece of TypeScript, each `{ line, form, use }`. */
export function retiredForms(code, tsx = false) {
  const file = ts.createSourceFile(
    "x.ts",
    code,
    ts.ScriptTarget.Latest,
    true,
    tsx ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  );
  const found = [];
  const add = (node, form, use) => {
    const { line } = file.getLineAndCharacterOfPosition(node.getStart(file));
    found.push({ line: line + 1, form, use });
  };
  const nameOf = (e) => {
    const callee = ts.isCallExpression(e) ? e.expression : e;
    return callee.getText(file);
  };
  const visitDecorator = (d) => {
    const name = nameOf(d.expression);
    const target = d.parent;
    const onClass = ts.isClassLike(target) || ts.isClassElement(target);
    if (RETIRED.has(name)) add(d, `@${name}`, RETIRED.get(name));
    // `cfg` doesn't read the typesugar config, so nothing replaces it yet.
    else if (name === "config.when") return;
    else if (TAGS.has(name)) add(d, `@${name} as a decorator`, `/** @${name} */`);
    else if (!onClass)
      add(d, `@${name} on ${kindOf(target)}`, CALLS.get(name) ?? "a JSDoc tag or a call");
    else if (name === "defaultValue" && isLiteral(d.expression.arguments?.[0])) {
      add(d, "@defaultValue with a literal as a decorator", "/** @defaultValue(…) */");
    }
  };
  /** `match` of another package, such as a router's. */
  const isOtherMatch = file.statements.some((s) => {
    if (!ts.isImportDeclaration(s) || /^\.|typesugar/.test(s.moduleSpecifier.text)) return false;
    const { name, namedBindings } = s.importClause ?? {};
    return [name, ...(namedBindings?.elements ?? []).map((e) => e.name)].some(
      (n) => n?.text === "match"
    );
  });
  const labels = new Set();
  const addLabel = (at, text) => {
    if (labels.has(at)) return;
    labels.add(at);
    const { line } = file.getLineAndCharacterOfPosition(at);
    found.push({ line: line + 1, form: `${text}:`, use: LABELS.get(text) });
  };
  const visit = (node) => {
    if (ts.isDecorator(node)) visitDecorator(node);
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const name = node.expression.text;
      let handlers = node.arguments[1];
      while (handlers && isWrapper(handlers)) handlers = handlers.expression;
      const isHandlers = !!handlers && ts.isObjectLiteralExpression(handlers);
      if (name === "match" && isHandlers && !isOtherMatch) {
        add(node, "match(x, { … })", "match(x).case(…).then(…)");
      }
    }
    if (ts.isLabeledStatement(node) && ts.isBlock(node.statement) && LABELS.has(node.label.text)) {
      addLabel(node.label.getStart(file), node.label.text);
    }
    if (ts.isIdentifier(node) && FUNCTIONS.has(node.text))
      add(node, node.text, FUNCTIONS.get(node.text));
    if (
      ts.isExpressionStatement(node) &&
      ts.isStringLiteral(node.expression) &&
      node.expression.text === "use extension"
    ) {
      add(node, '"use extension"', "/** @extension */ on the import");
    }
    for (const doc of node.jsDoc ?? []) {
      for (const tag of doc.tags ?? []) {
        const name = tag.tagName.text;
        const use = RETIRED.get(name) ?? (name === "defaultValue" ? undefined : CALLS.get(name));
        if (use) add(tag, `/** @${name} */`, use);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  // From the tokens: where a value goes (`const n = let: { … }`), TypeScript's parser sees no label.
  const scanner = ts.createScanner(
    ts.ScriptTarget.Latest,
    true,
    tsx ? ts.LanguageVariant.JSX : undefined,
    code
  );
  let before = ts.SyntaxKind.Unknown;
  // The scanner needs telling where a `}` goes on with a template, and where a `/` starts a regex.
  const braces = [];
  const next = () => {
    let token = scanner.scan();
    const inTemplate = braces.at(-1) === ts.SyntaxKind.TemplateHead;
    if (token === ts.SyntaxKind.CloseBraceToken && inTemplate)
      token = scanner.reScanTemplateToken();
    if (isSlash(token) && !ENDS_A_VALUE.has(before)) token = scanner.reScanSlashToken();
    if (token === ts.SyntaxKind.TemplateHead || token === ts.SyntaxKind.OpenBraceToken) {
      braces.push(token);
    }
    if (token === ts.SyntaxKind.TemplateTail || token === ts.SyntaxKind.CloseBraceToken) {
      braces.pop();
    }
    return token;
  };
  const tokens = [];
  for (let token = next(); token !== ts.SyntaxKind.EndOfFileToken; token = next()) {
    tokens.push({ kind: token, text: scanner.getTokenText(), at: scanner.getTokenStart() });
    before = token;
  }
  for (const [i, { text, at }] of tokens.entries()) {
    if (LABELS.has(text) && isComprehension(tokens, i + 1)) addLabel(at, text);
  }
  return found.sort((a, b) => a.line - b.line);
}

/**
 * Are the tokens from `i` a `:` and a block that binds something (`x << e`) or
 * stands for one (`{ ... }`), unlike a property's or a parameter's?
 */
function isComprehension(tokens, i) {
  const { ColonToken, OpenBraceToken, CloseBraceToken, LessThanLessThanToken, SemicolonToken } =
    ts.SyntaxKind;
  if (tokens[i]?.kind !== ColonToken || tokens[i + 1]?.kind !== OpenBraceToken) return false;
  const [first, second] = tokens.slice(i + 2);
  if (first?.kind === ts.SyntaxKind.DotDotDotToken && second?.kind === CloseBraceToken) return true;
  let depth = 0;
  let isValue = false; // in `name: value`
  for (const { kind } of tokens.slice(i + 1)) {
    if (kind === OpenBraceToken) depth++;
    else if (kind === CloseBraceToken && --depth === 0) return false;
    if (depth !== 1) continue;
    if (kind === LessThanLessThanToken && !isValue) return true;
    if (kind === ColonToken) isValue = true;
    if (kind === SemicolonToken) isValue = false;
  }
  return false;
}

const isSlash = (token) =>
  token === ts.SyntaxKind.SlashToken || token === ts.SyntaxKind.SlashEqualsToken;
/** After one of these a `/` divides. */
const ENDS_A_VALUE = new Set([
  ts.SyntaxKind.Identifier,
  ts.SyntaxKind.ThisKeyword,
  ts.SyntaxKind.NumericLiteral,
  ts.SyntaxKind.StringLiteral,
  ts.SyntaxKind.NoSubstitutionTemplateLiteral,
  ts.SyntaxKind.TemplateTail,
  ts.SyntaxKind.CloseParenToken,
  ts.SyntaxKind.CloseBracketToken,
  ts.SyntaxKind.CloseBraceToken,
]);

/** `ts.SyntaxKind[kind]` can be the name of a range: `FirstStatement`. */
const kindOf = (node) =>
  ts.isVariableStatement(node) ? "VariableStatement" : ts.SyntaxKind[node.kind];

const isWrapper = (e) =>
  ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isSatisfiesExpression(e);

const isLiteral = (e) =>
  !!e &&
  (ts.isStringLiteralLike(e) ||
    ts.isNumericLiteral(e) ||
    (ts.isPrefixUnaryExpression(e) && isLiteral(e.operand)) ||
    (ts.isArrayLiteralExpression(e) && e.elements.every(isLiteral)) ||
    (ts.isObjectLiteralExpression(e) && e.properties.every((p) => isLiteral(p.initializer))) ||
    [ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword, ts.SyntaxKind.NullKeyword].includes(
      e.kind
    ));

/** Files whose code is history, a plan, or a test's input. */
const SKIPPED =
  /^(\.cursor\/plans\/|docs\/(plans|vision|design|rfcs)\/|docs\/(PLAN|ANALYSIS|VISION|SECURITY|PERFORMANCE)[^/]*\.md$|peps\/|audit\/|\.changeset\/|sandbox\/|benchmarks?\/|(TODO|ROADMAP)\.md$|.*CHANGELOG\.md$|.*\/node_modules\/)/;
const READ =
  /\.(md|mdx|mdc)$|^examples\/.*\.tsx?$|^docs\/(examples|showcase)\/.*\.tsx?$|^packages\/[^/]+\/examples\/.*\.tsx?$|^packages\/transformer\/templates\/.*\.tsx?$/;

export const filesToCheck = (root) =>
  execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8", maxBuffer: 1 << 28 })
    .split("\0")
    .filter((f) => READ.test(f) && !SKIPPED.test(f));

export function check(root, files = filesToCheck(root)) {
  const found = [];
  for (const file of files) {
    const text = readFileSync(path.join(root, file), "utf8");
    for (const { line, code, tsx } of codeIn(file, text)) {
      for (const f of retiredForms(code, tsx)) found.push({ file, ...f, line: line + f.line });
    }
  }
  return found;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const found = check(root, process.argv.length > 2 ? process.argv.slice(2) : undefined);
  for (const { file, line, form, use } of found)
    console.log(`${file}:${line}: ${form}: write ${use}`);
  console.log(`${found.length} retired forms`);
  process.exitCode = found.length ? 1 : 0;
}
