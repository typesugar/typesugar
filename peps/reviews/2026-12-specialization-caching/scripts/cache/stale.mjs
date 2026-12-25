// Which changes does the disk cache notice? node stale.mjs <built checkout>
// A small project runs with `typesugar run --cache`; one thing changes; it runs again with the cache, and then without one.
// If the two last outputs differ, the cache served an old result.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
const repo = path.resolve(process.argv[2]),
  cli = `${repo}/packages/transformer/dist/cli.js`;
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tsgr-stale-")));
const write = (f, t) => {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, typeof t === "string" ? t : JSON.stringify(t));
};
const pkg = (dir, name, dts, js = "export {};", more = {}) => {
  write(`${dir}/package.json`, {
    name,
    version: "1.0.0",
    type: "module",
    types: "./index.d.ts",
    main: "./index.js",
    exports: { ".": { types: "./index.d.ts", default: "./index.js" }, "./macros": "./macros.cjs" },
    ...more,
  });
  write(`${dir}/index.d.ts`, dts);
  write(`${dir}/index.js`, js);
};
const macro = (n) =>
  `const ts = require("typescript");\nmodule.exports.__typesugar_macros__ = [{ kind: "expression", name: "answer", module: "sib-macros", description: "", expand: (ctx) => ctx.factory.createNumericLiteral(${n}) }];\n`;
const sum = (t, imp) =>
  `${imp}import { derived, type Eq } from "typesugar";\nconst e = derived<Eq<${t}>>();\n`;
const project = (d, main) => {
  const nm = `${d}/node_modules`;
  write(`${d}/package.json`, { name: "app", type: "module" });
  fs.mkdirSync(`${nm}/@typesugar`, { recursive: true });
  for (const p of fs.readdirSync(
    `${repo}/examples/dry-runs/effect-service/node_modules/@typesugar`
  ))
    fs.symlinkSync(fs.realpathSync(`${repo}/packages/${p}`), `${nm}/@typesugar/${p}`);
  fs.symlinkSync(`${repo}/packages/typesugar`, `${nm}/typesugar`);
  fs.symlinkSync(
    fs.realpathSync(`${repo}/examples/dry-runs/effect-service/node_modules/typescript`),
    `${nm}/typescript`
  );
  write(`${d}/tsconfig.json`, {
    compilerOptions: {
      target: "ES2022",
      module: "NodeNext",
      moduleResolution: "NodeNext",
      strict: true,
      skipLibCheck: true,
      types: [],
    },
    include: ["src"],
  });
  write(`${d}/src/main.ts`, main);
};
const deep = "interface Base { a: number; b: number }";
const eq = (imp, t = "Base") =>
  `import "typesugar/required";\n${sum(t, imp)}const p = (b: number) => ({ a: 1, b } as unknown as ${t});\nconsole.log(e.equals(p(1), p(2)));\n`;
const cases = {
  "a type in another file of the project": [
    (d) => {
      project(d, eq(`import type { Base } from "./types.js";\n`));
      write(`${d}/src/types.ts`, "export interface Base { a: number }");
    },
    (d) => write(`${d}/src/types.ts`, `export ${deep}`),
  ],
  "a package's types, with a new version": [
    (d) => {
      project(d, eq(`import type { Base } from "dep";\n`));
      pkg(`${d}/node_modules/dep`, "dep", "export interface Base { a: number }");
    },
    (d) => pkg(`${d}/node_modules/dep`, "dep", `export ${deep}`, undefined, { version: "1.0.1" }),
  ],
  "a package that only a package imports, with a new version": [
    (d) => {
      project(d, eq(`import type { Base } from "dep";\n`));
      pkg(`${d}/node_modules/dep`, "dep", `export * from "deep";`);
      pkg(`${d}/node_modules/deep`, "deep", "export interface Base { a: number }");
    },
    (d) => pkg(`${d}/node_modules/deep`, "deep", `export ${deep}`, undefined, { version: "1.0.1" }),
  ],
  "a linked sibling package rebuilt (its .d.ts), same version": [
    (d) => {
      project(d, eq(`import type { Base } from "sib";\n`));
      pkg(`${d}/../sib`, "sib", "export interface Base { a: number }");
      fs.symlinkSync(`${d}/../sib`, `${d}/node_modules/sib`);
    },
    (d) => write(`${d}/../sib/index.d.ts`, `export ${deep}`),
  ],
  "a linked sibling's macro, same version": [
    (d) => {
      project(
        d,
        `import "typesugar/required";\nimport { answer } from "sib-macros";\nconsole.log(answer());\n`
      );
      pkg(
        `${d}/../sib-macros`,
        "sib-macros",
        "export declare function answer(): number;",
        "export const answer = () => 0;",
        { typesugar: { macros: "./macros" } }
      );
      write(`${d}/../sib-macros/macros.cjs`, macro(1));
      fs.symlinkSync(
        `${repo}/packages/transformer/node_modules`,
        `${d}/../sib-macros/node_modules`
      );
      fs.symlinkSync(`${d}/../sib-macros`, `${d}/node_modules/sib-macros`);
      write(`${d}/.typesugarrc.json`, { security: { allowedMacroPackages: ["sib-macros"] } });
    },
    (d) => write(`${d}/../sib-macros/macros.cjs`, macro(2)),
  ],
  "a file read by comptime": [
    (d) => {
      project(
        d,
        `import "typesugar/required";\nimport { comptime } from "typesugar";\nconst v = comptime({ fs: "read" }, () => fs.readFileSync("./data.txt", "utf8"));\ndeclare const fs: any;\nconsole.log(v);\n`
      );
      write(`${d}/src/data.txt`, "one");
    },
    (d) => write(`${d}/src/data.txt`, "two"),
  ],
  "an environment variable read by comptime": [
    (d) =>
      project(
        d,
        `import "typesugar/required";\nimport { comptime } from "typesugar";\ndeclare const process: any;\nconst v = comptime({ env: "read" }, () => process.env.PROBE);\nconsole.log(v);\n`
      ),
    () => ({ PROBE: "two" }),
  ],
  "TYPESUGAR_CFG_PROBE, read by cfg()": [
    (d) =>
      project(
        d,
        `import "typesugar/required";\nimport { cfg } from "typesugar";\nconsole.log(cfg("probe", "on", "off"));\n`
      ),
    () => ({ TYPESUGAR_CFG_PROBE: "1" }),
  ],
};
const run = (d, cache, env) => {
  const r = spawnSync(
    process.execPath,
    [cli, "run", "src/main.ts", ...(cache ? ["--cache"] : [])],
    {
      cwd: d,
      encoding: "utf8",
      env: { ...process.env, PROBE: "one", TYPESUGAR_CFG_PROBE: "0", ...env },
    }
  );
  if (process.env.SHOW) console.error(r.stdout, r.stderr);
  return (r.status ? "error" : r.stdout.trim().split("\n").pop()).slice(0, 160);
};
console.log(
  "| what changed | before | after, cached | after, no cache | noticed |\n|---|---|---|---|---|"
);
let i = 0;
for (const [name, [setup, change]] of Object.entries(cases)) {
  if (process.argv[3] && !name.includes(process.argv[3])) continue;
  const d = `${root}/${i++}/app`;
  setup(d);
  const a = run(d, true),
    again = run(d, true),
    env = change(d),
    b = run(d, true, env),
    c = run(d, false, env);
  console.log(
    `| ${name} | ${a}${a === again ? "" : ` / ${again}`} | ${b} | ${c} | ${a === c ? "bad probe" : b === c ? "yes" : "**no**"} |`
  );
}
fs.rmSync(root, { recursive: true });
