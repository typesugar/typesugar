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
    "adt opaque extension tailrec service hkt reflect Generic typeclass schema existential phantom pure derive impl " +
    "cfgAttr effect decidable codec since removed renamed"
  ).split(" ")
);
/** Macros whose tag does nothing on a class member: a decorator there, a tag on anything else. */
const MEMBER_DECORATORS = new Set(["compiled", "fused"]);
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

const FENCE = /^(\s*)(```+|~~~+)\s*([\w-]*)/;
const LANGUAGES = {
  ts: "ts",
  typescript: "ts",
  tsx: "tsx",
  js: "ts",
  javascript: "ts",
  jsx: "tsx",
};

/** The TypeScript in a file: all of it, or its fenced blocks. `allowed` is set by a `retired-form` comment. */
export function* codeIn(file, text) {
  if (!/\.mdx?$|\.mdc$/.test(file)) {
    yield { line: 0, code: text, tsx: file.endsWith("x") };
    return;
  }
  let open;
  let marked = false;
  for (const [i, line] of text.split("\n").entries()) {
    const fence = FENCE.exec(line);
    if (open) {
      if (fence && fence[2].startsWith(open.mark) && !fence[3]) {
        if (open.language && !open.allowed) {
          yield { line: open.line, code: open.lines.join("\n"), tsx: open.language === "tsx" };
        }
        open = undefined;
      } else open.lines.push(line);
    } else if (fence) {
      open = {
        mark: fence[2],
        language: LANGUAGES[fence[3]],
        line: i + 1,
        lines: [],
        allowed: marked,
      };
      marked = false;
    } else if (/<!--\s*retired-form:/.test(line)) marked = true;
    else if (line.trim()) marked = false;
  }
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
    else if (name === "config.when") add(d, "@config.when", '/** @cfgAttr("…") */');
    else if (TAGS.has(name) || (MEMBER_DECORATORS.has(name) && !ts.isClassElement(target)))
      add(d, `@${name} as a decorator`, `/** @${name} */`);
    else if (!onClass)
      add(d, `@${name} on ${kindOf(target)}`, CALLS.get(name) ?? "a JSDoc tag or a call");
    else if (name === "defaultValue" && isLiteral(d.expression.arguments?.[0])) {
      add(d, "@defaultValue with a literal as a decorator", "/** @defaultValue(…) */");
    }
  };
  const visit = (node) => {
    if (ts.isDecorator(node)) visitDecorator(node);
    if (ts.isLabeledStatement(node) && LABELS.has(node.label.text) && ts.isBlock(node.statement)) {
      add(node, `${node.label.text}:`, LABELS.get(node.label.text));
    }
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const name = node.expression.text;
      const [, handlers] = node.arguments;
      if (name === "match" && handlers && ts.isObjectLiteralExpression(handlers)) {
        add(node, "match(x, { … })", "match(x).case(…).then(…)");
      }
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
        if (RETIRED.has(tag.tagName.text))
          add(tag, `/** @${tag.tagName.text} */`, RETIRED.get(tag.tagName.text));
        else if (MEMBER_DECORATORS.has(tag.tagName.text) && ts.isClassElement(node)) {
          add(tag, `/** @${tag.tagName.text} */ on a member`, `@${tag.tagName.text}`);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  // Where a value goes (`const n = let: { … }`), TypeScript's parser sees no label.
  const scanner = ts.createScanner(
    ts.ScriptTarget.Latest,
    true,
    tsx ? ts.LanguageVariant.JSX : undefined,
    code
  );
  let [before, label] = [ts.SyntaxKind.Unknown, undefined];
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
  for (let token = next(); token !== ts.SyntaxKind.EndOfFileToken; token = next()) {
    if (label && token === ts.SyntaxKind.ColonToken) {
      found.push({
        line: file.getLineAndCharacterOfPosition(label.pos).line + 1,
        form: `${label.name}:`,
        use: LABELS.get(label.name),
      });
    }
    label =
      STARTS_A_VALUE.has(before) && LABELS.has(scanner.getTokenText())
        ? { name: scanner.getTokenText(), pos: scanner.getTokenStart() }
        : undefined;
    before = token;
  }
  return found.sort((a, b) => a.line - b.line);
}

const STARTS_A_VALUE = new Set([
  ts.SyntaxKind.EqualsToken,
  ts.SyntaxKind.EqualsGreaterThanToken,
  ts.SyntaxKind.OpenParenToken,
  ts.SyntaxKind.ReturnKeyword,
]);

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

const isLiteral = (e) =>
  !!e &&
  (ts.isStringLiteralLike(e) ||
    ts.isNumericLiteral(e) ||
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
