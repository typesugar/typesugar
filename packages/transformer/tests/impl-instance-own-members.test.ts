/**
 * An `@impl` HKT instance keeps its own members in the expansion (turf case
 * study, round 2, item 2).
 *
 * `@impl FlatMap<OptionF>` on an unannotated const used to annotate it with
 * the typeclass's expanded type (`const flatMapOption: { readonly flatMap:
 * ...; readonly ap: ...; readonly map: ... } = { _tag: "Option", ..., orElse
 * }`), so `typesugar check --strict` reported TS2353 for every member the
 * typeclass doesn't declare (`_tag`, `orElse` in @typesugar/fp's
 * instances.ts), and the declaration emitted from the expansion dropped them:
 * a consumer couldn't call `inst.orElse`. The instance now keeps the type of
 * its own initializer, which `satisfies` the expanded type. An annotated one
 * keeps its annotation, and is checked in the same way.
 *
 * Spawns the BUILT CLI (`pnpm --filter @typesugar/transformer build`).
 */

import { describe, it, expect, afterAll } from "vitest";
import { spawnSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { fileURLToPath } from "url";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = path.resolve(pkgRoot, "..", "..");
const cliPath = path.join(pkgRoot, "dist", "cli.js");

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

function project(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "typesugar-impl-members-"));
  dirs.push(dir);
  fs.symlinkSync(path.join(repoRoot, "node_modules"), path.join(dir, "node_modules"), "dir");
  fs.writeFileSync(
    path.join(dir, "package.json"),
    `{"type":"module","typesugar":{"requiredGuard":"off"}}`
  );
  fs.writeFileSync(
    path.join(dir, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        target: "ES2022",
        module: "ESNext",
        moduleResolution: "Bundler",
        strict: true,
        skipLibCheck: true,
        types: [],
        outDir: "out",
        rootDir: "src",
        declaration: true,
      },
      include: ["src"],
    })
  );
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), content);
  }
  return dir;
}

function cli(dir: string, ...args: string[]): { out: string; status: number | null } {
  const r = spawnSync(process.execPath, [cliPath, ...args], {
    cwd: dir,
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 120_000,
  });
  return { out: (r.stdout ?? "") + (r.stderr ?? ""), status: r.status };
}

const TYPECLASSES = `
export type Kind<F, A> = F extends { readonly _: unknown } ? (F & { readonly __kind__: A })["_"] : never;

export type Option<A> = A | null;
export interface OptionF { readonly __kind__: unknown; readonly _: Option<this["__kind__"]> }

export type Either<E, A> = { readonly left: E } | { readonly right: A };
/** A type-level function with its own parameter: E is fixed, A varies. */
export interface EitherF<E> { readonly __kind__: unknown; readonly _: Either<E, this["__kind__"]> }

/** @typeclass */
export interface Functor<F> {
  readonly map: <A, B>(fa: Kind<F, A>, f: (a: A) => B) => Kind<F, B>;
}

/** @typeclass */
export interface FlatMap<F> extends Functor<F> {
  readonly flatMap: <A, B>(fa: Kind<F, A>, f: (a: A) => Kind<F, B>) => Kind<F, B>;
}
`;

const RAISE = `
/** @typeclass */
export interface Raise<F, E> {
  raise<A>(error: E): Kind<F, A>;
}
`;

describe("@impl on an unannotated HKT instance", () => {
  it.skipIf(!fs.existsSync(cliPath))(
    "keeps members the typeclass doesn't declare: check --strict is clean, the .d.ts has them",
    () => {
      const dir = project({
        "src/tc.ts": TYPECLASSES,
        "src/instances.ts": `import type { FlatMap, Option, OptionF } from "./tc.js";
/** @impl FlatMap<OptionF> */
export const flatMapOption = {
  _tag: "Option" as const,
  map: <A, B>(fa: Option<A>, f: (a: A) => B): Option<B> => (fa !== null ? f(fa) : null),
  flatMap: <A, B>(fa: Option<A>, f: (a: A) => Option<B>): Option<B> =>
    fa !== null ? f(fa) : null,
  orElse: <A>(fa: Option<A>, f: () => Option<A>): Option<A> => (fa !== null ? fa : f()),
};
`,
        "src/main.ts": `import { flatMapOption } from "./instances.js";
const tag: "Option" = flatMapOption._tag;
console.log(tag, flatMapOption.orElse(null, () => 3), flatMapOption.flatMap(2, (n) => n + 1));
`,
      });
      const check = cli(dir, "check", "--strict");
      expect(check.out).toBe("");
      expect(check.status).toBe(0);
      const build = cli(dir, "build");
      expect(build.out).toBe("");
      expect(build.status).toBe(0);
      const dts = fs.readFileSync(path.join(dir, "out", "instances.d.ts"), "utf-8");
      expect(dts).toMatch(/_tag: "Option"/);
      expect(dts).toMatch(/orElse:/);
      const run = spawnSync(process.execPath, [path.join(dir, "out", "main.js")], {
        encoding: "utf-8",
      });
      expect(run.stdout.trim()).toBe("Option 3 3");
    }
  );

  it.skipIf(!fs.existsSync(cliPath))(
    "takes a type-level function that isn't named after its data type",
    () => {
      const dir = project({
        "src/tc.ts": TYPECLASSES,
        "src/instances.ts": `import type { FlatMap, Option } from "./tc.js";
export interface LookupF { readonly __kind__: unknown; readonly _: Option<this["__kind__"]> }
/** @impl FlatMap<LookupF> */
export const flatMapLookup = {
  map: <A, B>(fa: Option<A>, f: (a: A) => B): Option<B> => (fa !== null ? f(fa) : null),
  flatMap: <A, B>(fa: Option<A>, f: (a: A) => Option<B>): Option<B> =>
    fa !== null ? f(fa) : null,
};
`,
      });
      const check = cli(dir, "check", "--strict");
      expect(check.out).toBe("");
      expect(check.status).toBe(0);
    }
  );

  it.skipIf(!fs.existsSync(cliPath))(
    "expands to the type that the name means in the file, not to another file's",
    () => {
      const dir = project({
        "src/tc.ts": TYPECLASSES,
        // With two parameters: an instance for it alone would have no expanded type.
        "src/another.d.ts": `export type Option<L, R> = { l: L } | { r: R };\n`,
        "src/instances.ts": `import type { Functor, Option, OptionF } from "./tc.js";
/** @impl Functor<OptionF> */
export const functorOption = {
  // The parameters have their types from the expanded one.
  map: (fa, f) => (fa !== null ? f(fa) : null),
};
export const some: Option<number> = null;
`,
      });
      const check = cli(dir, "check", "--strict");
      expect(check.out).toBe("");
      expect(check.status).toBe(0);
    }
  );

  it.skipIf(!fs.existsSync(cliPath))(
    "refuses a type that takes no parameter and is no type-level function",
    () => {
      const dir = project({
        "src/tc.ts": TYPECLASSES + RAISE,
        "src/instances.ts": `import type { Functor, Raise } from "./tc.js";
export interface Plain { readonly value: number }
/** @impl Functor<Plain> */
export const functorPlain = { map: (fa: any, f: any): any => f(fa) };
// \`result\` where a type-level function has \`_\`
export interface HalfF { readonly __kind__: unknown; readonly result: number }
/** @impl Functor<HalfF> */
export const functorHalf = { map: (fa: any, f: any): any => f(fa) };
export interface Fixed { readonly value: string }
/** @impl Raise<Fixed, string> */
export const raiseFixed = { raise: (value: string): any => ({ value }) };
`,
      });
      const check = cli(dir, "check");
      expect(check.out).toContain("Cannot resolve type constructor `Plain`");
      expect(check.out).toContain("Cannot resolve type constructor `HalfF`");
      expect(check.out).toContain("Cannot resolve type constructor `Fixed`");
      expect(check.status).not.toBe(0);
    }
  );

  it.skipIf(!fs.existsSync(cliPath))(
    "takes only the first type of a typeclass of two for a type constructor",
    () => {
      const dir = project({
        "src/tc.ts": TYPECLASSES + RAISE,
        "src/instances.ts": `import type { Option, OptionF, Raise } from "./tc.js";
/** @impl Raise<OptionF, undefined> */
export const raiseOption = { raise: <A>(_e: undefined): Option<A> => null };
/** @impl */
export const raiseString: Raise<OptionF, string> = { raise: () => null };
`,
      });
      const check = cli(dir, "check", "--strict");
      expect(check.out).toBe("");
      expect(check.status).toBe(0);
    }
  );

  it.skipIf(!fs.existsSync(cliPath))(
    "types `this` in an object-literal method with the typeclass's required members",
    () => {
      // review 8: the satisfies target made every member optional, so
      // `this.map(...)` in `as` was TS2722 (possibly undefined) under strict.
      const dir = project({
        "src/tc.ts": `${TYPECLASSES}
/** @typeclass */
export interface FunctorAs<F> {
  map<A, B>(fa: Kind<F, A>, f: (a: A) => B): Kind<F, B>;
  as<A, B>(fa: Kind<F, A>, b: B): Kind<F, B>;
}
`,
        "src/inst.ts": `import type { FunctorAs, Option, OptionF } from "./tc.js";
/** @impl FunctorAs<OptionF> */
export const optFunctor = {
  map<A, B>(fa: Option<A>, f: (a: A) => B): Option<B> {
    return fa === null ? null : f(fa);
  },
  as<A, B>(fa: Option<A>, b: B): Option<B> {
    return this.map(fa, () => b);
  },
  extra: 1,
};
export const r = optFunctor.as(1, "x");
`,
      });
      const check = cli(dir, "check", "--strict");
      expect(check.out).not.toMatch(/TS2722|error/);
      expect(check.status).toBe(0);
      const build = cli(dir, "build");
      expect(build.status).toBe(0);
      const dts = fs.readFileSync(path.join(dir, "out", "inst.d.ts"), "utf-8");
      expect(dts).toMatch(/extra: number/);
      expect(dts).toMatch(/r: string \| null/);
    }
  );

  it.skipIf(!fs.existsSync(cliPath))(
    "reports a missing or misspelled member at the instance",
    () => {
      // review 8: with every member optional and an index signature, `mapp`
      // for `map` was reported nowhere (the editor used to show it), and
      // `summon<Functor<OptionF>>().map(...)` threw at run time.
      const dir = project({
        "src/tc.ts": TYPECLASSES,
        "src/inst.ts": `import type { Functor, Option, OptionF } from "./tc.js";
/** @impl Functor<OptionF> */
export const typoFunctor = {
  mapp: <A, B>(fa: Option<A>, f: (a: A) => B): Option<B> => (fa === null ? null : f(fa)),
};
`,
      });
      // Every mode reports it, at the instance as written (its initializer,
      // line 3), not in the expanded text: the TS1360 is at the generated
      // `satisfies`, which has no source position of its own. Plain `check`
      // and `build` used to drop it (the instance built, and threw at run
      // time); `--strict` reported it at the expansion's line 5.
      for (const args of [["check", "--strict"], ["check"], ["build"]]) {
        const r = cli(dir, ...args);
        expect(r.out, args.join(" ")).toMatch(/src[\\/]inst\.ts\(3,28\): error TS1360/);
        expect(r.out, args.join(" ")).toMatch(/Property 'map' is missing/);
        expect(r.out.match(/error TS1360/g), args.join(" ")).toHaveLength(1);
        expect(r.status, args.join(" ")).not.toBe(0);
      }
    }
  );

  it.skipIf(!fs.existsSync(cliPath))(
    "an instance for a type-level function with its own parameter (EitherF<E>) gets no wrong expansion",
    () => {
      // `Kind<F, A>` used to expand to `EitherF<A>` (EitherF's own parameter
      // is the FIXED E, not the hole), which check --strict reported as soon
      // as the instance's members were checked against it.
      const dir = project({
        "src/tc.ts": TYPECLASSES,
        "src/instances.ts": `import type { FlatMap, Either, EitherF } from "./tc.js";
const isRight = <E, A>(e: Either<E, A>): e is { readonly right: A } => "right" in e;
/** @impl FlatMap<EitherF> */
export const flatMapEither = {
  map: <A, B>(fa: Either<unknown, A>, f: (a: A) => B): Either<unknown, B> =>
    isRight(fa) ? { right: f(fa.right) } : fa,
  flatMap: <A, B>(fa: Either<unknown, A>, f: (a: A) => Either<unknown, B>): Either<unknown, B> =>
    isRight(fa) ? f(fa.right) : fa,
  orElse: <A>(fa: Either<unknown, A>, f: () => Either<unknown, A>): Either<unknown, A> =>
    isRight(fa) ? fa : f(),
};
`,
        "src/main.ts": `import { flatMapEither } from "./instances.js";
console.log(JSON.stringify(flatMapEither.orElse({ left: "e" }, () => ({ right: 1 }))));
`,
      });
      const check = cli(dir, "check", "--strict");
      // (`orElse` uses the module-private `isRight`: the call isn't inlined,
      // and says so with TS9602.)
      expect(check.out).not.toMatch(/error/);
      expect(check.status).toBe(0);
    }
  );
});

describe("@impl on an annotated HKT instance", () => {
  it.skipIf(!fs.existsSync(cliPath))(
    "keeps the annotation in the .d.ts, where a generic function and summon read it",
    () => {
      const typeclasses = `
import type { HigherKinded, Kind } from "@typesugar/type-system";
/** @typeclass */
export interface Functor<F> extends HigherKinded<F> {
  readonly map: <A, B>(fa: Kind<F, A>, f: (a: A) => B) => Kind<F, B>;
}
/** @typeclass */
export interface Pointed<F> extends Functor<F> {
  readonly point: <A>(a: A) => Kind<F, A>;
}
`;
      const lib = project({
        "src/tc.ts": typeclasses,
        "src/instances.ts": `import type { ArrayF } from "@typesugar/type-system";
import type { Pointed } from "./tc.js";
/** @impl */
export const pointedArray: Pointed<ArrayF> = { map: (xs, f) => xs.map(f), point: (a) => [a] };
`,
      });
      const build = cli(lib, "build");
      expect(build.out).toBe("");
      const published = (file: string) => fs.readFileSync(path.join(lib, "out", file), "utf-8");
      expect(published("instances.d.ts")).toContain("pointedArray: Pointed<ArrayF>");

      const app = project({
        "src/lib/tc.d.ts": published("tc.d.ts"),
        "src/lib/tc.js": published("tc.js"),
        "src/lib/instances.d.ts": published("instances.d.ts"),
        "src/lib/instances.js": published("instances.js"),
        "src/main.ts": `import { summon } from "typesugar";
import type { ArrayF, Kind } from "@typesugar/type-system";
import type { Functor, Pointed } from "./lib/tc.js";
import { pointedArray } from "./lib/instances.js";
function next<F>(F: Functor<F>, fa: Kind<F, number>): Kind<F, number> {
  return F.map(fa, (n) => n + 1);
}
const xs: number[] = next(pointedArray, [1]);
console.log(xs, summon<Pointed<ArrayF>>().point(3));
`,
      });
      const check = cli(app, "check", "--strict");
      expect(check.out).toBe("");
      expect(check.status).toBe(0);
    }
  );

  it.skipIf(!fs.existsSync(cliPath))("is checked against the tag, not only its annotation", () => {
    const dir = project({
      "src/tc.ts": TYPECLASSES,
      "src/right.ts": `import type { Functor, Option, OptionF } from "./tc.js";
/** @impl Functor<OptionF> */
export const more: Functor<OptionF> & { readonly tag: string } = {
  map: (fa, f) => (fa !== null ? f(fa) : null),
  tag: "Option",
};
export const none: Option<number> = null;
`,
      "src/wrong.ts": `import type { Functor, Option, OptionF } from "./tc.js";
/** @impl Functor<OptionF> */
export const typo: { mapp: number } = { mapp: 1 };
/** @impl Functor<OptionF> */
export const loose: any = { mapp: 1 };
export const none: Option<number> = null;
`,
    });
    const { out, status } = cli(dir, "check");
    expect(out).toMatch(/wrong\.ts\(3,\d+\): error/);
    expect(out).toMatch(/wrong\.ts\(5,\d+\): error/);
    expect(out.match(/error TS/g)).toHaveLength(2);
    expect(status).not.toBe(0);
  });
});
