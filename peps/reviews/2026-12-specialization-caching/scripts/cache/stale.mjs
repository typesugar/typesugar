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
  "a setting in the config file, read by config.when()": [
    (d) => {
      project(
        d,
        `import "typesugar/required";\nimport { config } from "typesugar";\nconsole.log(config.when("features.x", "on", "off"));\n`
      );
      write(`${d}/.typesugarrc.json`, { features: { x: false } });
    },
    (d) => write(`${d}/.typesugarrc.json`, { features: { x: true } }),
  ],
  "a TYPESUGAR_* variable, read by config.when()": [
    (d) =>
      project(
        d,
        `import "typesugar/required";\nimport { config } from "typesugar";\nconsole.log(config.when("features.x", "on", "off"));\n`
      ),
    () => ({ TYPESUGAR_FEATURES__X: "1" }),
  ],
  "an installed package's types, patched at the same version": [
    (d) => {
      project(d, eq(`import type { Base } from "dep";\n`));
      pkg(`${d}/node_modules/dep`, "dep", "export interface Base { a: number }");
    },
    (d) => write(`${d}/node_modules/dep/index.d.ts`, `export ${deep}`),
  ],
  "a dependency of a macro package, with a new version": [
    (d) => {
      project(
        d,
        `import "typesugar/required";\nimport { answer } from "sib-macros";\nconsole.log(answer());\n`
      );
      const m = `${d}/node_modules/sib-macros`;
      pkg(
        m,
        "sib-macros",
        "export declare function answer(): number;",
        "export const answer = () => 0;",
        { typesugar: { macros: "./macros" } }
      );
      write(`${m}/macros.cjs`, macro("require('answer-dep')"));
      write(`${m}/node_modules/answer-dep/package.json`, {
        name: "answer-dep",
        version: "1.0.0",
        main: "./index.js",
      });
      write(`${m}/node_modules/answer-dep/index.js`, "module.exports = 1;");
      fs.symlinkSync(
        fs.realpathSync(`${repo}/node_modules/typescript`),
        `${m}/node_modules/typescript`
      );
      write(`${d}/.typesugarrc.json`, { security: { allowedMacroPackages: ["sib-macros"] } });
    },
    (d) => {
      const m = `${d}/node_modules/sib-macros/node_modules/answer-dep`;
      write(`${m}/package.json`, { name: "answer-dep", version: "1.0.1", main: "./index.js" });
      write(`${m}/index.js`, "module.exports = 2;");
    },
  ],
  "a new file in the project that adds to a global type": [
    (d) => {
      project(
        d,
        `import "typesugar/required";\nimport { derived, type Eq } from "typesugar";\nconst e = derived<Eq<Glob>>();\nconst p = (b: number) => ({ a: 1, b } as unknown as Glob);\nconsole.log(e.equals(p(1), p(2)));\n`
      );
      write(`${d}/src/glob.d.ts`, "interface Glob { a: number }");
    },
    (d) => write(`${d}/src/more.d.ts`, "interface Glob { b: number }"),
  ],
  "a file of the project that starts to add to a global type": [
    (d) => {
      project(
        d,
        `import "typesugar/required";\nimport { derived, type Eq } from "typesugar";\nconst e = derived<Eq<Glob>>();\nconst p = (b: number) => ({ a: 1, b } as unknown as Glob);\nconsole.log(e.equals(p(1), p(2)));\n`
      );
      write(`${d}/src/glob.d.ts`, "interface Glob { a: number }");
      write(`${d}/src/other.ts`, "export const z = 1;\n");
    },
    (d) =>
      write(
        `${d}/src/other.ts`,
        "export const z = 1;\ndeclare global { interface Glob { b: number } }\n"
      ),
  ],
  "a file of the project that starts to import a package that adds to a global type": [
    (d) => {
      project(
        d,
        `import "typesugar/required";\nimport { derived, type Eq } from "typesugar";\nconst e = derived<Eq<Glob>>();\nconst p = (b: number) => ({ a: 1, b } as unknown as Glob);\nconsole.log(e.equals(p(1), p(2)));\n`
      );
      write(`${d}/src/glob.d.ts`, "interface Glob { a: number }");
      write(`${d}/src/other.ts`, "export const z = 1;\n");
      pkg(
        `${d}/node_modules/gdep`,
        "gdep",
        "export {};\ndeclare global { interface Glob { b: number } }"
      );
    },
    (d) => write(`${d}/src/other.ts`, `import "gdep";\nexport const z = 1;\n`),
  ],
  "a file that comptime looked for, now there": [
    (d) =>
      project(
        d,
        `import "typesugar/required";\nimport { comptime } from "typesugar";\ndeclare const fs: any;\nconst v = comptime({ fs: "read" }, () => fs.existsSync("./late.txt"));\nconsole.log(v);\n`
      ),
    (d) => write(`${d}/src/late.txt`, "x"),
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
