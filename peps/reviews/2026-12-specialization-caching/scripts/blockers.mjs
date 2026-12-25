// Everything that stands between a skipped call and a copy, not only the first reason that TS9602 gives:
// node blockers.mjs <built checkout> <skipped.json>
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
const repo = path.resolve(process.argv[2]),
  ts = createRequire(`${repo}/package.json`)("typescript"),
  { skipped } = JSON.parse(fs.readFileSync(process.argv[3], "utf8")),
  progs = new Map(),
  rows = [];
const pkgOf = (f) => {
  for (let d = path.dirname(f); d !== path.dirname(d); d = path.dirname(d)) {
    const p = `${d}/package.json`;
    if (fs.existsSync(p)) {
      const { name } = JSON.parse(fs.readFileSync(p, "utf8"));
      if (name) return name;
    }
  }
};
for (const s of skipped) {
  const [f, line] = s.at.split(":"),
    file = `${repo}/${f}`;
  const prog =
    progs.get(file) ??
    progs
      .set(
        file,
        ts.createProgram([file], {
          target: ts.ScriptTarget.ES2022,
          module: ts.ModuleKind.NodeNext,
          moduleResolution: ts.ModuleResolutionKind.NodeNext,
          strict: true,
          skipLibCheck: true,
          noEmit: true,
        })
      )
      .get(file);
  const sf = prog.getSourceFile(file),
    c = prog.getTypeChecker();
  let call;
  const visit = (n) => {
    if (
      ts.isCallExpression(n) &&
      n.expression.getText().split(".").pop().split("<")[0] === s.fn &&
      sf.getLineAndCharacterOfPosition(n.expression.getEnd()).line + 1 >= +line &&
      !call
    )
      call = n;
    ts.forEachChild(n, visit);
  };
  visit(sf);
  if (!call) {
    rows.push([s.at, s.fn, "?", "", s.reason.slice(0, 30)]);
    continue;
  }
  let sym = c.getSymbolAtLocation(
    ts.isPropertyAccessExpression(call.expression) ? call.expression.name : call.expression
  );
  if (sym && sym.flags & ts.SymbolFlags.Alias) sym = c.getAliasedSymbol(sym);
  let d = sym?.declarations?.find((x) => x.body || x.initializer) ?? sym?.declarations?.[0],
    df = d?.getSourceFile();
  let where = !d
    ? "?"
    : df === sf
      ? "same file"
      : pkgOf(df.fileName) === pkgOf(file)
        ? "same package"
        : `package ${pkgOf(df.fileName)}`;
  // A package's body is only in its source, not in the .d.ts: look it up by name for the repository's own packages.
  if (d && df.isDeclarationFile) {
    const dir = path
      .dirname(ts.sys.resolvePath(fs.realpathSync(df.fileName)))
      .replace(/\/dist.*/, "/src");
    for (const g of ts.sys.readDirectory(dir, [".ts"])) {
      const x = ts.createSourceFile(g, fs.readFileSync(g, "utf8"), 99, true);
      const hit = x.statements.find(
        (q) => ts.isFunctionDeclaration(q) && q.body && q.name?.text === d.name?.getText()
      );
      if (hit) {
        d = hit;
        break;
      }
    }
  }
  const has = new Set(),
    walk = (n) => {
      if (ts.isIterationStatement(n, false)) has.add("loop");
      if (ts.isTryStatement(n)) has.add("try");
      if (ts.isThrowStatement(n)) has.add("throw");
      if (ts.isVariableDeclarationList(n) && n.flags & ts.NodeFlags.Let) has.add("let");
      ts.forEachChild(n, walk);
    };
  const fn = d?.initializer ?? d;
  if (fn?.body) walk(fn.body);
  else if (fn) has.add("no body");
  rows.push([
    s.at,
    s.fn,
    where,
    [...has].join(" "),
    /only visible/.test(s.reason)
      ? "package's instance"
      : /calls/.test(s.reason)
        ? "implicit argument"
        : /not resolvable/.test(s.reason)
          ? "body not found"
          : "",
  ]);
}
console.log(
  "| call | function | declared in | statements | also |\n|---|---|---|---|---|\n" +
    rows.map((r) => `| ${r.join(" | ")} |`).join("\n")
);
