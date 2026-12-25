// Does a call copy an instance from another package? node linked.mjs <built checkout>
// A package `sib` is reached by its name as source (.ts linked into node_modules), as source installed in node_modules, as a .d.ts, and as source by `paths`. Also says what TypeScript answers to isSourceFileFromExternalLibrary.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
const repo = path.resolve(process.argv[2]),
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tsgr-linked-")));
const write = (f, t) => {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, typeof t === "string" ? t : JSON.stringify(t));
};
const src = `/** @typeclass */\nexport interface Eq2<A> { equals(a: A, b: A): boolean }\n/** @impl Eq2<number> */\nexport const eqN: Eq2<number> = { equals: (a, b) => a === b };\n`;
const dts = `/** @typeclass */\nexport interface Eq2<A> { equals(a: A, b: A): boolean }\n/** @impl Eq2<number> */\nexport declare const eqN: Eq2<number>;\n`;
const ts = createRequire(`${repo}/package.json`)("typescript");
for (const kind of ["linked source", "installed source", "linked .d.ts", "source by paths"]) {
  const d = `${root}/${kind.replaceAll(" ", "-")}`,
    byPaths = kind.endsWith("paths"),
    sib = kind.startsWith("linked") || byPaths ? `${d}/sib` : `${d}/app/node_modules/sib`,
    file = !kind.endsWith(".d.ts") ? "index.ts" : "index.d.ts";
  write(`${sib}/package.json`, {
    name: "sib",
    version: "1.0.0",
    type: "module",
    types: `./${file}`,
    exports: {
      ".": { types: `./${file}`, default: file === "index.ts" ? "./index.ts" : "./index.js" },
    },
  });
  write(`${sib}/${file}`, file === "index.ts" ? src : dts);
  fs.mkdirSync(`${d}/app/node_modules/@typesugar`, { recursive: true });
  fs.symlinkSync(`${repo}/packages/typesugar`, `${d}/app/node_modules/typesugar`);
  for (const p of ["core", "std", "macros"])
    fs.symlinkSync(`${repo}/packages/${p}`, `${d}/app/node_modules/@typesugar/${p}`);
  if (kind.startsWith("linked")) fs.symlinkSync(sib, `${d}/app/node_modules/sib`);
  write(`${d}/app/package.json`, { name: "app", type: "module" });
  write(`${d}/app/tsconfig.json`, {
    compilerOptions: {
      target: "ES2022",
      module: "NodeNext",
      moduleResolution: "NodeNext",
      strict: true,
      skipLibCheck: true,
      types: [],
      ...(byPaths ? { paths: { sib: ["../sib/index.ts"] } } : {}),
    },
    include: ["src"],
  });
  write(
    `${d}/app/src/main.ts`,
    `import "typesugar/required";\nimport { eqN, type Eq2 } from "sib";\nfunction same<A>(xs: A[], b: A, E: Eq2<A>): boolean { return xs.some((x) => E.equals(x, b)); }\nexport const r = same([1], 1, eqN);\n`
  );
  const c = ts.parseJsonConfigFileContent(
      ts.readConfigFile(`${d}/app/tsconfig.json`, ts.sys.readFile).config,
      ts.sys,
      `${d}/app`
    ),
    prog = ts.createProgram(c.fileNames, c.options),
    sf = prog.getSourceFiles().find((f) => f.fileName.endsWith(`sib/${file}`));
  const r = spawnSync(
    process.execPath,
    [`${repo}/packages/transformer/dist/cli.js`, "expand", "src/main.ts"],
    { cwd: `${d}/app`, encoding: "utf8" }
  );
  console.log(
    `== ${kind} (TypeScript: ${prog.isSourceFileFromExternalLibrary(sf) ? "external" : "not external"})\n${(r.stdout + r.stderr).replaceAll(root, "")}`
  );
}
fs.rmSync(root, { recursive: true });
