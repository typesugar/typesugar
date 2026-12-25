// Counts the instances that have no `@impl` tag, by their declarations: a constant whose type annotation is a typeclass
// applied to one type (0.5.0 uses it as an instance), and a generic function that takes only instances and returns one for
// more than a bare `A`. `differs`: a long tag that doesn't agree with the value's type (agrees.mjs).
// With `--long`, every long tag on a constant is listed too, with the annotation and the answer.
//   node untagged.mjs <typesugar repo> [--list] <label>=<directory or file>...
// A typeclass is an interface with a `@typeclass` tag, or one in a package's `typeclasses` directory, resolved through the
// checker: never a name. In a .md file, each TypeScript code block is a file of its own.
// A name nothing imports there is taken from std or fp, as a reader would. The playground's examples are docs/examples.
import ts from "typescript";
import path from "node:path";
import fs from "node:fs";
import { agreement } from "./agrees.mjs";
const [repo, ...rest] = process.argv.slice(2);
const list = rest.includes("--list"), long = rest.includes("--long"), root = path.resolve(repo);
const groups = rest.filter((a) => !a.startsWith("--")).map((a) => [a.slice(0, a.indexOf("=")), path.resolve(root, a.slice(a.indexOf("=") + 1))]);
const SKIP = /\/(node_modules|dist|\.git|\.vitepress\/(cache|dist)|sandbox)\//;
const walk = (p) => (SKIP.test(p + "/") ? [] : fs.statSync(p).isDirectory() ? fs.readdirSync(p).flatMap((e) => walk(path.join(p, e))) : /\.(tsx?|mts|cts|md)$/.test(p) ? [p] : []);
const virtual = new Map(), groupOf = new Map(), lineOf = new Map();
for (const [label, at] of groups) for (const file of walk(at)) {
  if (!file.endsWith(".md")) { if (!groupOf.has(file)) groupOf.set(file, label); continue; }
  let n = 0;
  const text = fs.readFileSync(file, "utf8");
  for (const m of text.matchAll(/^([ \t]*)```(?:ts|typescript|tsx)\b[^\n]*\n([\s\S]*?)^\1```/gm)) {
    const name = `${file}.${++n}.ts`;
    virtual.set(name, `${m[2]}\nexport {};\n`); groupOf.set(name, label);
    lineOf.set(name, [file, text.slice(0, m.index).split("\n").length]);
  }
}
const paths = { typesugar: [`${root}/packages/typesugar/src/index.ts`], "@typesugar/*": [`${root}/packages/*/src/index.ts`] };
for (const p of fs.readdirSync(`${root}/packages`)) {
  const json = `${root}/packages/${p}/package.json`;
  if (!fs.existsSync(json)) continue;
  const { name, exports = {} } = JSON.parse(fs.readFileSync(json, "utf8"));
  for (const key of Object.keys(exports)) if (key !== ".") for (const end of [".ts", "/index.ts"]) {
    const src = `${root}/packages/${p}/src/${key.slice(2)}${end}`;
    if (fs.existsSync(src)) paths[`${name}/${key.slice(2)}`] ??= [src];
  }
}
const options = { target: 9, module: 99, moduleResolution: 100, strict: true, noEmit: true, skipLibCheck: true, types: [], paths, allowImportingTsExtensions: true };
const host = ts.createCompilerHost(options), { fileExists, readFile, getSourceFile } = host;
host.fileExists = (f) => virtual.has(f) || fileExists(f);
host.readFile = (f) => virtual.get(f) ?? readFile(f);
host.getSourceFile = (f, t, ...a) => (virtual.has(f) ? ts.createSourceFile(f, virtual.get(f), t, true) : getSourceFile(f, t, ...a));
const program = ts.createProgram([...groupOf.keys()], options, host), checker = program.getTypeChecker();
const tags = (d, name) => ts.getJSDocTags(d).filter((t) => t.tagName.text === name);
const unalias = (s) => (s && s.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(s) : s);
const isTypeclass = (s) => !!s?.declarations?.some((d) => ts.isInterfaceDeclaration(d) && (tags(d, "typeclass").length || (d.typeParameters?.length && /\/packages\/\w+\/src\/typeclasses\//.test(d.getSourceFile().fileName))));
const agrees = agreement(program, checker, isTypeclass);
// For a code block that names a typeclass without importing it.
const shipped = new Map();
for (const p of ["std", "fp"]) {
  const sf = program.getSourceFile(`${root}/packages/${p}/src/index.ts`), m = sf && checker.getSymbolAtLocation(sf);
  if (m) for (const e of checker.getExportsOfModule(m)) if (isTypeclass(unalias(e)) && !shipped.has(e.name)) shipped.set(e.name, unalias(e));
}
/** The typeclass a type node applies to one type, or undefined. */
function applied(node) {
  if (!node || !ts.isTypeReferenceNode(node) || node.typeArguments?.length !== 1) return;
  const t = checker.getTypeFromTypeNode(node);
  if (isTypeclass(t.symbol)) return t.symbol;
  const s = unalias(checker.getSymbolAtLocation(node.typeName));
  if (isTypeclass(s)) return s;
  if ((!s || s.escapedName === "unknown") && ts.isIdentifier(node.typeName) && virtual.has(node.getSourceFile().fileName)) return shipped.get(node.typeName.text);
}
const isDerived = (d) => d.initializer && ts.isCallExpression(d.initializer) && ts.isIdentifier(d.initializer.expression) && d.initializer.expression.text === "derived";
const KINDS = ["constants", "in a block", "functions", "tagged", "derived", "differs"];
const counts = new Map([...new Set(groupOf.values())].map((l) => [l, Object.fromEntries(KINDS.map((k) => [k, 0]))]));
for (const [file, label] of groupOf) {
  const sf = program.getSourceFile(file), n = counts.get(label);
  if (!sf) continue;
  const say = (kind, node, name) => {
    n[kind]++;
    if (!list || kind === "tagged" || kind === "derived") return;
    const line = sf.getLineAndCharacterOfPosition(node.getStart()).line + 1, [f, at] = lineOf.get(file) ?? [file, 0];
    console.log(`${label.padEnd(14)} ${kind.padEnd(11)} ${path.relative(root, f)}:${at + line}  ${name}`);
  };
  const visit = (node, depth) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && ts.isVariableStatement(node.parent.parent)) {
      const statement = node.parent.parent, tag = tags(statement, "impl")[0], tc = applied(node.type);
      if (tag) n.tagged++;
      else if (isDerived(node)) n.derived++;
      else if (tc) say(depth ? "in a block" : "constants", node, `${node.name.text}: ${node.type.getText().replace(/\s+/g, " ")}`);
      const said = tag && ts.getTextOfJSDocComment(tag.comment)?.trim(), written = node.type?.getText().replace(/\s+/g, " ");
      if (said && long && !/["'(]/.test(said.replace(/import\([^)]*\)/g, ""))) console.log(`long  ${path.relative(root, file)}  ${node.name.text}  ${said}  : ${written ?? "no annotation"}  ${agrees(said, checker.getTypeAtLocation(node.name), statement)}`);
      if (said && agrees(said, checker.getTypeAtLocation(node.name), statement) === "differs") say("differs", node, `${node.name.text}: ${written} is tagged ${said}`);
    } else if (ts.isFunctionDeclaration(node) && node.name && node.body && applied(node.type) && node.typeParameters?.length && !node.typeParameters.some((p) => p.name.text === node.type.typeArguments[0].getText()) && node.parameters.every((p) => applied(p.type))) {
      if (tags(node, "impl").length) n.tagged++; else say("functions", node, `${node.name.text}: ${node.type.getText().replace(/\s+/g, " ")}`);
    }
    ts.forEachChild(node, (c) => visit(c, depth + (ts.isBlock(node) || ts.isFunctionLike(node) ? 1 : 0)));
  };
  visit(sf, 0);
}
console.log(["", ...KINDS].map((k) => k.padEnd(12)).join(""));
for (const [label, n] of counts) console.log([label, ...KINDS.map((k) => n[k])].map((k) => String(k).padEnd(12)).join(""));
