/**
 * The companions that `@typeclass` and `@impl` generate, built under
 * `isolatedDeclarations`: every exported declaration needs a type annotation.
 *
 * Spawns the BUILT CLI (`pnpm build`).
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { spawnSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { fileURLToPath, pathToFileURL } from "url";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = path.resolve(pkgRoot, "..", "..");
const cliPath = path.join(pkgRoot, "dist", "cli.js");

const SOURCE = `import "typesugar/required";

/** @typeclass */
export interface Area<A> {
  area(a: A): number;
}
/** @impl Area<number> */
export const areaNumber: Area<number> = { area: (a) => a };

export interface Square {
  side: number;
}
/** @impl Area<Square> */
export const areaSquare: Area<Square> = { area: (a) => a.side ** 2 };

export class Circle {
  constructor(public r: number) {}
}
/** @impl Area<Circle> */
export const areaCircle: Area<Circle> = { area: (a) => 3 * a.r ** 2 };

export interface Box<T> {
  value: T;
}
/** @typeclass */
export interface Mapper<F> {
  map<A, B>(fa: F<A>, f: (a: A) => B): F<B>;
}
/** @impl Mapper<Box> */
export const mapperBox: Mapper<any> = { map: (fa, f) => ({ value: f(fa.value) }) };
`;

describe.skipIf(!fs.existsSync(cliPath))("companions under isolatedDeclarations", () => {
  let dir: string;
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "typesugar-isolated-"));
    fs.symlinkSync(path.join(repoRoot, "node_modules"), path.join(dir, "node_modules"));
    fs.writeFileSync(path.join(dir, "package.json"), `{"type":"module","private":true}`);
    fs.mkdirSync(path.join(dir, "src"));
    fs.writeFileSync(path.join(dir, "src", "shapes.ts"), SOURCE);
  });
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  function build(isolatedDeclarations: boolean) {
    const outDir = isolatedDeclarations ? "isolated" : "inferred";
    const config = `tsconfig.${outDir}.json`;
    fs.writeFileSync(
      path.join(dir, config),
      JSON.stringify({
        compilerOptions: {
          target: "ES2022",
          module: "ESNext",
          moduleResolution: "Bundler",
          strict: true,
          skipLibCheck: true,
          declaration: true,
          isolatedDeclarations,
          types: [],
          rootDir: "src",
          outDir,
        },
        include: ["src"],
      })
    );
    const r = spawnSync(process.execPath, [cliPath, "build", "--project", config], {
      cwd: dir,
      encoding: "utf8",
    });
    return { status: r.status, output: r.stdout + r.stderr, outDir: path.join(dir, outDir) };
  }

  it("build, with the declarations they have without the option, and run", async () => {
    const isolated = build(true);
    expect(isolated.status, isolated.output).toBe(0);
    const inferred = build(false);
    expect(inferred.status, inferred.output).toBe(0);
    const dts = (d: string) => fs.readFileSync(path.join(d, "shapes.d.ts"), "utf8");
    expect(dts(isolated.outDir)).toBe(dts(inferred.outDir));
    expect(dts(isolated.outDir)).toContain("readonly number: Area<number>;");

    const m = await import(pathToFileURL(path.join(isolated.outDir, "shapes.js")).href);
    expect(m.Area.number.area(2)).toBe(2);
    expect(m.Square.Area.area({ side: 3 })).toBe(9);
    expect(m.Circle.Area.area(new m.Circle(2))).toBe(12);
    expect(m.Box.Mapper.map({ value: 1 }, (n: number) => n + 1)).toEqual({ value: 2 });
  });
});
