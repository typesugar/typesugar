/**
 * What `typesugar check`, `check --strict` and `build` say about do-notation
 * whose binds each hold another type. All three check the expanded code, so it
 * has to be code that TypeScript can type:
 *
 * - `a => b => expr` for a type with `.map` and `.ap` gave `b` no type (TS7006
 *   on a program without a fault), or `any` without `strict`.
 * - `seq:` over iterables calls an instance whose methods took and gave `unknown`.
 * - `[b, c]`, which a group hands on, was an array of one item type, and so
 *   was the list of arrays that a `par:` over arrays combines.
 *
 * And a type without what the expansion calls is an error, at the bind.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { spawn } from "child_process";
import { fileURLToPath } from "url";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cliPath = path.join(packageRoot, "dist", "cli.js");

const DO = `import "@typesugar/std/syntax/do";\n`;
const WITH_BOX = `${DO}import { Box } from "./box.js";\n`;

const BOX = `export class Box<A> {
  constructor(readonly value: A) {}
  static of<A>(value: A): Box<A> { return new Box(value); }
  map<B>(f: (a: A) => B): Box<B> { return new Box(f(this.value)); }
  flatMap<B>(f: (a: A) => Box<B>): Box<B> { return f(this.value); }
  ap<X, B>(this: Box<(x: X) => B>, x: Box<X>): Box<B> { return new Box(this.value(x.value)); }
}
/** @impl import("@typesugar/std").FlatMap<Box> */
export const boxFlatMap: any = {};
`;
const USER = `export interface User { name: string }
export const user = (): User => ({ name: "Ann" });
`;

/** Programs without a fault, and what each prints. */
const valid: Record<string, [source: string, prints: string]> = {
  chain: [
    `${WITH_BOX}const r = par: { a << Box.of(1); b << Box.of("xy"); k = 10; _ << Box.of(true); c << Box.of([1, 2]); }
yield: { a + b.length + k + c.length };
console.log(r.value.toFixed(1));`,
    "15.0",
  ],
  "type-parameters": [
    `${WITH_BOX}function both<S, T>(s: Box<S>, t: Box<T>): Box<{ s: S; t: T }> {
  const r = par: { a << s; b << t; } yield: ({ s: a, t: b });
  return r;
}
console.log(both(Box.of(1), Box.of("q")).value.t.length);`,
    "1",
  ],
  // Neither type can be named in this file as it stands.
  "types-of-elsewhere": [
    `${WITH_BOX}import { user } from "./user.js";
function f() {
  interface Local { n: number }
  const local = (): Box<Local> => Box.of({ n: 4 });
  const r = par: { a << Box.of(1); u << Box.of(user()); l << local(); } yield: { u.name.length + l.n + a };
  return r;
}
console.log(f().value);`,
    "8",
  ],
  "box-of-any": [
    `${WITH_BOX}const json: Box<any> = Box.of(JSON.parse("3"));
const r = par: { a << Box.of(1); b << json; } yield: { a + b };
console.log(r.value);`,
    "4",
  ],
  "stored-comprehension": [
    `${WITH_BOX}const sum = par: { a << Box.of(1); b << Box.of(2); } yield: { a + b };
const r = par: { a << sum; b << (<Box<number>>sum); } yield: { a + b };
console.log(r.value);`,
    "6",
  ],
  "group-in-seq": [
    `${WITH_BOX}const r = seq: {
  x << Box.of({ inner: Box.of("s"), n: 1 });
  par: { b << Box.of(2); k = 5; c << x.inner; d << (Box.of(x.n) as Box<number>); }
}
yield: { x.n + b + k + c.length + d };
console.log(r.value);`,
    "10",
  ],
  arrays: [
    `${DO}const r = par: { a << [1, 2]; b << ["x", "yy"]; k = 1; _ << [true, false]; } yield: { a * 10 + b.length + k };
const nested = seq: { values << [[7, 7, 7]]; par: { a << [1]; b << ["z"]; } } yield: { a + b + values.length };
const inside = seq: { values << [[7, 7]]; r << (par: { a << [1]; b << ["z"]; } yield: { a + b + values.length }); } yield: { r };
console.log(r.join(), nested.join(), inside.join());`,
    "12,12,13,13,22,22,23,23 1z3 1z2",
  ],
  iterables: [
    `${DO}const n: Iterable<number> = new Set([1, 2]);
const s: Iterable<string> = new Set(["yy"]);
const r = par: { a << n; b << s; } yield: { a + b.length };
const chained = seq: { a << n; b << s; } yield: { a + b.length };
const grouped = seq: { a << n; par: { b << n; c << s; } } yield: { a + b + c.length };
console.log([...r].join(), [...chained].join(), [...grouped].join());`,
    "3,4 3,4 4,5,5,6",
  ],
  "async-iterables": [
    `${DO}async function* n(): AsyncIterable<number> { yield 1; yield 2; }
async function* s(): AsyncIterable<string> { yield "yy"; }
const r = seq: { a << n(); b << s(); } yield: { a + b.length };
for await (const x of r) console.log(x.toFixed(1));`,
    "3.0\n4.0",
  ],
};

/** Programs with a fault, and the error that each has at its first bind. */
const faulty: Record<string, [source: string, error: string]> = {
  "wrong-use": [
    `${WITH_BOX}const r = par: { a << Box.of(1); b << Box.of("x"); } yield: { b.nope + a };`,
    "error TS2339: Property 'nope' does not exist on type 'string'",
  ],
  "no-ap": [
    `${DO}class Bag<A> {
  constructor(readonly value: A) {}
  map<B>(f: (a: A) => B): Bag<B> { return new Bag(f(this.value)); }
}
const r = par: {
  a << new Bag(1);
  b << new Bag("x");
} yield: { a + b };`,
    "(7,12): error TS2339: Property 'ap' does not exist on type 'Bag<",
  ],
  "group-without-methods": [
    `${DO}class Bag<A> {
  constructor(readonly value: A) {}
  flatMap<B>(f: (a: A) => Bag<B>): Bag<B> { return f(this.value); }
}
/** @impl import("@typesugar/std").FlatMap<Bag> */
const bagFlatMap: any = {};
const r = seq: {
  x << new Bag(1);
  par: {
    b << new Bag(2);
    c << new Bag("x");
  }
} yield: { x + b + c };`,
    "(11,14): error TS2339: Property 'map' does not exist on type 'Bag<number>'",
  ],
  "combine-without-all": [
    `${DO}class Bag<A> {
  constructor(readonly value: A) {}
}
/** @impl import("@typesugar/std").ParCombine<Bag> */
const bagParCombine: any = {};
const r = par: {
  a << new Bag(1);
  b << new Bag("x");
} yield: { a + b };`,
    "(8,12): error TS2339: Property 'map' does not exist on type 'Bag<number>'",
  ],
};

interface Outcome {
  status: number | null;
  output: string;
}

function node(cwd: string, ...args: string[]): Promise<Outcome> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { cwd });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    child.on("close", (status) => resolve({ status, output }));
  });
}

const dirs: string[] = [];
function project(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "typesugar-par-"));
  dirs.push(dir);
  const nodeModules = path.resolve(packageRoot, "..", "..", "node_modules");
  fs.symlinkSync(nodeModules, path.join(dir, "node_modules"), "dir");
  const compilerOptions = {
    target: "ES2022",
    module: "NodeNext",
    moduleResolution: "NodeNext",
    strict: true,
    skipLibCheck: true,
    types: [],
    outDir: "out",
    rootDir: "src",
  };
  const all = {
    "tsconfig.json": JSON.stringify({ compilerOptions, include: ["src"] }),
    // No `import "typesugar/required"` in the programs: TS9705 is not under test.
    "package.json": JSON.stringify({ type: "module", typesugar: { requiredGuard: "off" } }),
    "src/box.ts": BOX,
    "src/user.ts": USER,
    ...files,
  };
  fs.mkdirSync(path.join(dir, "src"));
  for (const [name, text] of Object.entries(all)) fs.writeFileSync(path.join(dir, name), text);
  return dir;
}

const sources = (programs: Record<string, [string, string]>) =>
  Object.fromEntries(
    Object.entries(programs).map(([name, [text]]) => [`src/${name}.ts`, `${text}\nexport {};\n`])
  );

describe.skipIf(!fs.existsSync(cliPath))("do-notation in check and build", () => {
  const commands = ["check", "check --strict", "build"];
  const outcomes = new Map<string, Outcome>();
  let validDir: string;

  beforeAll(async () => {
    validDir = project(sources(valid));
    const faultyDir = project(sources(faulty));
    const runs = commands.flatMap((command) =>
      [validDir, faultyDir].map(async (dir) => {
        const kind = dir === validDir ? "valid" : "faulty";
        outcomes.set(`${kind} ${command}`, await node(dir, cliPath, ...command.split(" ")));
      })
    );
    await Promise.all(runs);
  }, 120_000);
  afterAll(() => dirs.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));

  it.each(commands)("%s: no error in a program without a fault", (command) => {
    const { status, output } = outcomes.get(`valid ${command}`)!;
    expect(output).not.toContain("error TS");
    expect(status).toBe(0);
  });

  it.each(Object.entries(valid))("%s runs", async (name, [, prints]) => {
    const { output } = await node(validDir, path.join(validDir, "out", `${name}.js`));
    expect(output.trim()).toBe(prints);
  });

  it.each(commands.flatMap((command) => Object.keys(faulty).map((name) => [command, name])))(
    "%s: %s is an error",
    (command, name) => {
      const { status, output } = outcomes.get(`faulty ${command}`)!;
      const own = output.split("\n").filter((line) => line.includes(`${name}.ts(`));
      expect(own.join("\n")).toContain(faulty[name][1]);
      expect(status).toBe(1);
    }
  );
});
