/**
 * Generic instances where only `typesugar` is installed (PEP-073, "When the typeclass's package
 * can't be imported"). With pnpm such a project can't import `@typesugar/std`: std's instances are
 * found, and imported by the output, through `typesugar/instances`. The same for a library that is
 * built there, and for its user.
 *
 * Runs the BUILT CLI (`pnpm build`), in projects outside this repo's `node_modules`.
 */
import { afterAll, describe, expect, it } from "vitest";
import { execFile, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { CLI_TIMEOUT, hasBuild } from "./cli-project.js";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const packages = path.resolve(pkgRoot, "..");
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "typesugar-only-")));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

interface Project {
  dir: string;
  read: (file: string) => string;
  /** The lines that `typesugar build` prints about the source, and its exit status. */
  build: () => Promise<{ status: number; said: string }>;
}

/** A project with `typesugar` and `installed` in its `node_modules`, and nothing else. */
function project(name: string, files: Record<string, string>, installed: Project[] = []): Project {
  const dir = path.join(root, name);
  const modules = path.join(dir, "node_modules");
  fs.mkdirSync(modules, { recursive: true });
  fs.symlinkSync(path.join(packages, "typesugar"), path.join(modules, "typesugar"));
  for (const { dir: from } of installed) {
    fs.symlinkSync(from, path.join(modules, path.basename(from)));
  }
  const compilerOptions = {
    target: "ES2022",
    module: "ESNext",
    moduleResolution: "Bundler",
    strict: true,
    types: [],
    declaration: true,
    rootDir: "src",
    outDir: "dist",
  };
  const all: Record<string, string> = {
    "package.json": JSON.stringify({
      name,
      type: "module",
      exports: { types: "./dist/index.d.ts", default: "./dist/index.js" },
    }),
    "tsconfig.json": JSON.stringify({ compilerOptions, include: ["src"] }),
    ...files,
  };
  for (const [file, text] of Object.entries(all)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  }
  const cli = path.join(pkgRoot, "dist", "cli.js");
  return {
    dir,
    read: (file) => fs.readFileSync(path.join(dir, file), "utf8"),
    build: () =>
      new Promise((resolve) => {
        const child = execFile(process.execPath, [cli, "build"], { cwd: dir }, (_, out, err) =>
          resolve({ status: child.exitCode ?? 1, said: out + err })
        );
      }),
  };
}

/** A package with typeclasses of std's and an `/instances` entry, as `typesugar` has. */
function kit(): Project {
  const all = project("kit", {
    "package.json": JSON.stringify({
      name: "kit",
      type: "module",
      exports: {
        ".": { types: "./index.d.ts", default: "./index.js" },
        "./instances": { types: "./instances.d.ts", default: "./instances.js" },
      },
    }),
    "index.d.ts": `export type {} from "./instances.js";
export type { Eq } from "@typesugar/std";
import type { Eq } from "@typesugar/std";
export interface Item { name: string }
export declare const eqItem: Eq<Item>;
export interface Label { text: string }
`,
    "index.js": "export const eqItem = { equals: () => true, notEquals: () => false };\n",
    "instances.d.ts": `export { eqDate, eqSet, eqString } from "@typesugar/std";
import type { Eq } from "@typesugar/std";
import type { Label } from "./index.js";
/** @impl */ export declare const eqLabel: Eq<Label>;
`,
    "instances.js": `export { eqDate, eqSet, eqString } from "@typesugar/std";
export const eqLabel = { equals: () => true, notEquals: () => false };
`,
  });
  fs.symlinkSync(packages, path.join(all.dir, "node_modules/@typesugar"));
  return all;
}

/** What the project's `dist/index.js` prints. */
function printed({ dir }: Project): string {
  const { stdout, stderr } = spawnSync(process.execPath, ["dist/index.js"], {
    cwd: dir,
    encoding: "utf8",
  });
  return stdout.trim() || stderr;
}

const PRODUCT = `import "typesugar/required";
import type { Eq } from "typesugar";

/** @derive(Eq) */
export interface Product {
  name: string;
  tags: Set<string>;
  stock: Map<string, number>;
}
`;

const LIBRARY = `import "typesugar/required";
import type { Eq } from "typesugar";

export interface Box<T> { value: T }
/** @impl */
export function eqBox<T>(E: Eq<T>): Eq<Box<T>> {
  return {
    equals: (a, b) => E.equals(a.value, b.value),
    notEquals: (a, b) => !E.equals(a.value, b.value),
  };
}

/** @derive(Eq) */
export interface Shelf { labels: Set<string>; boxes: Box<number | null>[] }
`;

describe.skipIf(!hasBuild)("with only typesugar installed", () => {
  it("a derive compares what a Set and a Map hold", { timeout: CLI_TIMEOUT }, async () => {
    const app = project("shop", {
      "src/index.ts": `${PRODUCT}
const product = (tags: string[], syd: number): Product => ({
  name: "tea",
  tags: new Set(tags),
  stock: new Map([["syd", syd]]),
});
const tea = product(["hot", "leaf"], 2);
console.log(
  Product.Eq.equals(tea, product(["leaf", "hot"], 2)),
  Product.Eq.equals(tea, product(["leaf", "cold"], 2)),
  Product.Eq.equals(tea, product(["hot", "leaf"], 3))
);
`,
    });
    const { status, said } = await app.build();
    expect([status, said]).toEqual([0, expect.not.stringMatching(/error|warning/i)]);
    expect(app.read("dist/index.js")).toContain('from "typesugar/instances"');
    expect(app.read("dist/index.js")).not.toContain("@typesugar/std");
    expect(printed(app)).toBe("true false false");
  });

  it("a library built there gives its instances", { timeout: CLI_TIMEOUT }, async () => {
    const library = project("shelves", { "src/index.ts": LIBRARY });
    const built = await library.build();
    expect([built.status, built.said]).toEqual([0, expect.not.stringMatching(/error|warning/i)]);
    const types = library.read("dist/index.d.ts");
    expect(types).toMatch(/\/\*\* @impl \*\/\s*export declare function eqBox/);

    const app = project(
      "store",
      {
        "src/index.ts": `import "typesugar/required";
import { summon, type Eq } from "typesugar";
import type { Box, Shelf } from "shelves";

/** @derive(Eq) */
export interface Room { shelves: Set<Shelf>; sizes: Box<string>[] }

const room = (label: string, size: string): Room => ({
  shelves: new Set([{ labels: new Set([label]), boxes: [{ value: null }, { value: 1 }] }]),
  sizes: [{ value: size }],
});
const asked = summon<Eq<Map<string, Shelf>>>();
console.log(
  Room.Eq.equals(room("a", "s"), room("a", "s")),
  Room.Eq.equals(room("a", "s"), room("b", "s")),
  Room.Eq.equals(room("a", "s"), room("a", "m")),
  asked.equals(new Map(), new Map())
);
`,
      },
      [library]
    );
    const { status, said } = await app.build();
    expect([status, said]).toEqual([0, expect.not.stringMatching(/error|warning/i)]);
    const output = app.read("dist/index.js");
    expect(output).toMatch(/eqSet\(\w*Shelf\w*\.Eq\)/);
    expect(output).toContain("eqBox(eqString)");
    expect(printed(app)).toBe("true false false true");
  });

  it("another package can have such an entry", { timeout: CLI_TIMEOUT }, async () => {
    const source = (type: string) => `import type { Eq, Item, Label } from "kit";
/** @derive(Eq) */
export interface Day { name: string; notes: Set<Date>; ${type} }
const day = (at: number): Day => ({ name: "a", notes: new Set([new Date(at)]) });
console.log(Day.Eq.equals(day(1), day(1)), Day.Eq.equals(day(1), day(2)));
export type { Item, Label };
`;
    const settings = {
      "package.json": `{ "type": "module", "typesugar": { "requiredGuard": "off" } }`,
    };
    const installed = [kit()];
    const app = project("days", { ...settings, "src/index.ts": source("") }, installed);
    const { status, said } = await app.build();
    expect([status, said]).toEqual([0, expect.not.stringMatching(/error|warning/i)]);
    expect(app.read("dist/index.js")).toMatch(
      /import \{ (eqSet, eqDate|eqDate, eqSet) \} from "kit\/instances"/
    );
    expect(printed(app)).toBe("true false");

    // Only what the typeclass's own package declares counts, and only with a tag.
    for (const type of ["Label", "Item"]) {
      const other = project(
        `days-${type}`,
        { ...settings, "src/index.ts": source(`one?: ${type}`) },
        installed
      );
      const refused = await other.build();
      expect(refused.status, type).not.toBe(0);
      expect(refused.said, type).toContain(`Eq<${type}> — no instance in scope`);
    }
  });
});

describe.skipIf(!hasBuild)("an error, with only typesugar installed", () => {
  it(
    "names std's instance for a type that differs in an optional field",
    { timeout: CLI_TIMEOUT },
    async () => {
      const app = project("stamps", {
        "src/index.ts": `import "typesugar/required";
import { summon, type Eq } from "typesugar";
export interface Stamp extends Date { label?: string }
export const eqStamp = summon<Eq<Stamp>>();
`,
      });
      const { status, said } = await app.build();
      expect(status).not.toBe(0);
      expect(said).toContain("`eqDate` is for Date, which has no `label`");
    }
  );
});
