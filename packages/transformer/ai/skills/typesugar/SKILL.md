---
name: typesugar
description: >-
  Use when writing, debugging, or building code in a project that uses typesugar
  compile-time macros — comptime, @derive, match(), typeclasses, @impl/summon,
  operator overloading, Option/Either dot-syntax — or when a macro "didn't
  expand", a TS9xxx diagnostic appears, the editor and the build disagree about
  macro code, or a build/bundler config touching typesugar needs changing.
  Adds to the project's AGENTS.md: a symptom table, set-up detail, custom
  instances and patterns, and how to add typesugar to a project.
---

# typesugar

The typesugar section of the project's `AGENTS.md` has the commands, the rules and the
macro forms. Read it first (`npx typesugar init --yes --ai` writes it if it is missing).
This skill covers what goes wrong and what comes up less often.

Docs for detail beyond both: <https://typesugar.org/llms.txt> lists every page,
<https://typesugar.org/llms-full.txt> is all of it, and `npx typesugar explain TS9001`
explains any code offline. Don't guess at API shapes.

## When something is wrong

Look at the expansion before you read runtime code or theorise:

```bash
npx typesugar expand src/file.ts         # the statements the macros changed or added
npx typesugar expand src/file.ts --diff  # the same, against the source
npx typesugar expand src/file.ts --full  # the whole file, expanded
```

For type errors, run `npx typesugar fix` first (`--dry-run` shows a diff). It applies the
fixes that `check --json` marks `preferred` and `safe`, checks again, takes back any that
add an error, and reports what remains. Run the tests afterwards, and review any other fix
in `fixes` before you apply it.

| Symptom                                          | Cause                                                                                          | Check                                      |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------- | ------------------------------------------ |
| Macro call survives into the output; stub throws | The plugin is not in the bundler config, or the build is a plain `tsc` (not `typesugar build`) | `typesugar doctor`                         |
| `typesugar/required` can't be resolved           | The same: the transformer didn't run on that file                                              | `typesugar doctor`                         |
| Editor errors on valid macro code                | tsconfig `plugins` entry missing, or not the workspace's TypeScript                            | `typesugar doctor`, then reload the editor |
| `tsc --noEmit` errors but the build is fine      | Raw `tsc` sees the code before expansion (e.g. `TS1206`)                                       | Use `typesugar check` instead              |
| `@derive(Eq)` does nothing                       | `Eq` isn't imported in that file                                                               | The build's warning                        |
| Instance "not found" for a type in another file  | Instances are found by scope: the one you mean must be **imported**                            | The error's trace                          |
| "has no @impl tag, so nothing uses it by itself" | A constant's type alone doesn't make it an instance                                            | `typesugar fix` adds the tag               |
| TS9054                                           | The code uses another instance than with typesugar 0.5                                         | The warning's help: change it, or keep it  |
| TS9009                                           | `summon` or `implicit()` derived an instance in place, which is deprecated                     | Declare it with `derived<…>()`             |

<!-- remove-in 0.7.0: the row of TS9054 -->

## Set-up

One of these runs the transformer, and has to stay:

- `unplugin-typesugar` in the bundler config (`plugins: [typesugar(), …]`);
- `withTypesugar(…)` from `typesugar/tsup` around a tsup config;
- `typesugar build` in place of `tsc` (or ts-patch, if the project patches `tsc`);
- `--import typesugar/register` on Node or tsx commands that run TypeScript directly.

A library's `.d.ts` must come from the expanded program (`withTypesugar` with
`dts: true`, or `typesugar build`), not from plain `tsc`.

To add typesugar to a project, use the CLI rather than editing configs by hand. It finds
the stack and patches `tsconfig.json`, the bundler config and the `prepare` script:

```bash
# Pass --yes, or init asks questions you can't answer. --persona picks the packages:
# app-developer is the safe default, end-user is for a project that only uses a library
# made with typesugar.
npx typesugar init --yes --persona app-developer

# A new project from a template. Pass both arguments, or it asks for them.
npx typesugar create app my-app
```

Then run `npx typesugar doctor`, and don't call it done until it is green.

## Instances

- A type you don't own (a library's): declare its instance once, in a module of your own,
  and import that module where it's used:
  `export const cloneFeature = derived<Clone<Feature>>();`.
- An instance of a generic type is a function with the tag, whose parameters are the instances
  it needs: `/** @impl */ export function eqBox<A>(E: Eq<A>): Eq<Box<A>> { … }`.
- To choose between two for one type, tag one. The others can be passed by hand.
- `/** @typeclass */` on an interface declares a new typeclass.
- A tag passes only literals, directly after its name: `/** @cfgAttr("debug") */`. For any
  other argument, use a decorator on a class or class member, or a function call.

## Patterns

- `.case(Some(v))` works through a `Destructure` instance, found by the constructor's
  symbol. `@typesugar/fp` has them for its constructors; `@derive(Destructure)` makes them
  for your types.
- To compare with a value, write it when the type lists it (`"admin" | "user"`); a
  constant's name binds instead (TS9231), so use `.case(v).if(v === MAX)`.
