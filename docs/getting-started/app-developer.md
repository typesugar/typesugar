# App Developer Guide

You want to use typesugar features directly in your application or library. This guide walks you through installation, configuration, and your first macros.

## Quick Setup

You need Node.js 22.12 or later, and TypeScript 6 or 7. If you have neither, take 6:
[most editors need it](./troubleshooting.md#typescript-7) to run typesugar.

```bash
npm install --save-dev typescript@6
```

Run the setup wizard:

```bash
npx typesugar init
```

Select "I want to use typesugar in my app/library" when prompted. This installs everything you need and creates an example file.

## Manual Setup

### Step 1: Install Packages

Install the core transformer and the macro packages you want to use:

```bash
# Core (required)
npm install --save-dev @typesugar/transformer
npm install @typesugar/std           # standard typeclasses + the syntax-activation imports

# Popular macro packages (install what you need)
npm install @typesugar/derive        # Auto-derive implementations
npm install @typesugar/reflect       # Type reflection
npm install @typesugar/sql           # Type-safe SQL
```

Or install the umbrella package, plus the standard library. You import `comptime`, `derive`
and its markers (`Eq`, `Clone`, `Debug`), `summon`, `typeInfo` and `pipe` from `typesugar`:

```bash
npm install typesugar @typesugar/std
```

### Step 2: Configure tsconfig.json

The project needs a `tsconfig.json`; without one, the bundler plugin stops with "Could not
find tsconfig.json". Add the transformer plugin to it:

```json
{
  "compilerOptions": {
    "plugins": [
      { "name": "@typesugar/transformer/language-service" },
      { "transform": "@typesugar/transformer", "type": "program" }
    ]
  }
}
```

The `language-service` plugin provides IDE support (optional but recommended).
On TypeScript 7, leave `plugins` out: [it can't run them](./troubleshooting.md#typescript-7).

### Step 3: Expand macros in your build

A plain `tsc` doesn't expand macros. Pick the build path that fits your project:

**A bundler (Vite, Webpack, esbuild, Rollup):**

```bash
npm install --save-dev unplugin-typesugar
```

```typescript
// vite.config.ts
import { defineConfig } from "vite";
import typesugar from "unplugin-typesugar/vite";

export default defineConfig({
  plugins: [typesugar()],
});
```

**tsup:** wrap the config in `withTypesugar()` from `typesugar/tsup` (see
[With tsup](./environments/esbuild.md#with-tsup)).

**tsc-style builds** (the compiler writes `dist/`): use `typesugar build` in place of
`tsc`, and `typesugar check` in place of `tsc --noEmit`:

```json
{
  "scripts": {
    "build": "typesugar build",
    "check": "typesugar check"
  }
}
```

**Running files directly** (scripts, tsx, `node --test`):
`node --import typesugar/register src/main.ts` (see [Node.js and tsx](./environments/node.md)).

See the [environment-specific guides](./index.md#environment-specific-guides) for the
details of each. If you need a plain `tsc` to expand macros,
[ts-patch](./environments/tsc.md#alternative-a-ts-patched-tsc) is an alternative to
`typesugar build`.

### Step 4: Guard your files

A file that uses macros is still valid TypeScript, so a build or script that skips the
transformer compiles it and it goes wrong at run time. Make that fail instead:

```typescript
import "typesugar/required"; // first import of the file
import { comptime } from "typesugar";
```

The transformer removes the import. If a file is ever built without the transformer, the
import stays, and since `typesugar/required` has types but no JavaScript, the bundler or
Node stops there and names the file. A plain `tsc` still passes. A bundler that leaves `typesugar` external (tsup does, for
a package in `dependencies`) doesn't resolve the import, so there the failure comes when the
output is loaded.

You only need it at the leaves of your import graph: a file that loads another guarded file
of your project already fails with it. The build warns, and so does the editor for the macros
it expands (not `comptime`, which it leaves alone by default),
([TS9705](../errors/TS9705.md)) about a file that uses typesugar and isn't covered. Without
the umbrella package, import `@typesugar/core/required` (with `@typesugar/core` installed).

## Your First Macros

### Compile-Time Evaluation

`comptime()` runs code at build time and inlines the result:

```typescript
import { comptime } from "typesugar";

// This runs at compile time, not runtime
const BUILD_TIME = comptime(new Date().toISOString());
const COMPUTED = comptime(() => {
  let sum = 0;
  for (let i = 1; i <= 100; i++) sum += i;
  return sum;
});

console.log(`Built at: ${BUILD_TIME}`); // "Built at: 2024-01-15T10:30:00.000Z"
console.log(`Sum: ${COMPUTED}`); // "Sum: 5050"
```

After compilation:

```javascript
const BUILD_TIME = "2024-01-15T10:30:00.000Z";
const COMPUTED = 5050;
```

### Derive Macros

`@derive()` auto-generates common implementations:

```typescript
import { Eq, Clone, Debug, Json } from "typesugar";
// Method syntax is opt-in per file (PEP-052) — without these imports the
// calls below are left alone and fail at runtime ("user.clone is not a function")
import "@typesugar/std/syntax/eq"; // .equals()
import "@typesugar/std/syntax/clone"; // .clone()
import "@typesugar/std/syntax/debug"; // .debug()
import "@typesugar/std/syntax/json"; // .toJson() / User.fromJson()

/** @derive(Eq, Clone, Debug, Json) */
class User {
  constructor(
    public id: number,
    public name: string,
    public email: string
  ) {}
}

const user = new User(1, "Alice", "alice@example.com");

// @derive generated companion instances (User.Eq, User.Clone, ...) at compile
// time; each method call compiles to a direct call on one of them:
user.equals(user.clone()); // true  → User.Eq.equals(user, User.Clone.clone(user))
user.debug(); // 'User { id: 1, name: "Alice", email: "alice@example.com" }'
user.toJson(); // { id: 1, name: "Alice", email: "alice@example.com" } — a plain object
JSON.stringify(user.toJson()); // '{"id":1,"name":"Alice","email":"alice@example.com"}'
User.fromJson(JSON.parse(text)); // validates the fields; returns a plain object
```

Each derive adds methods: `Eq`→`.equals()`, `Clone`→`.clone()`, `Debug`→`.debug()`,
`Json`→`.toJson()`/`fromJson()`. `toJson` returns a JSON-ready object (not a string)
and `fromJson` takes an already-parsed value, checks required fields and their types,
and returns a plain object (not a class instance). Run `typesugar expand <file> --diff`
to see exactly what each one generates. Available derives: `Eq`, `Ord`, `Clone`,
`Debug`, `Hash`, `Default`, `Json`, `TypeGuard`.

### Type-Safe SQL

The `sql` tagged template creates parameterized queries:

```typescript
import { sql } from "@typesugar/sql";

const userId = 42;
const status = "active";

const query = sql`
  SELECT * FROM users 
  WHERE id = ${userId} AND status = ${status}
`;

console.log(query.text); // "SELECT * FROM users WHERE id = $1 AND status = $2"
console.log(query.params); // [42, "active"]
```

### Type Reflection

Get type information at compile time:

```typescript
import { typeInfo, fieldNames, validator } from "typesugar";

interface User {
  id: number;
  name: string;
  email: string;
}

const fields = fieldNames<User>(); // ["id", "name", "email"]
const validate = validator<User>(); // Runtime validator generated from the type

const r = validate(unknownData);
if (r.success) {
  r.value; // typed as User
} else {
  r.errors; // e.g. ["Expected object, got number"]
}
```

## See Macro Expansion

To see what your macros expand to:

```bash
npx typesugar expand src/main.ts
```

That prints the statements the macros changed (`--full` for the whole file). Or as a diff
against the source:

```bash
npx typesugar expand src/main.ts --diff
```

## Verify Setup

Run diagnostics:

```bash
npx typesugar doctor
```

## Package Reference

| Package                | Features                                                                                                   |
| ---------------------- | ---------------------------------------------------------------------------------------------------------- |
| `typesugar`            | `comptime()`, `derive`, derive markers, `summon`, `derived` (umbrella; authoring APIs at `typesugar/core`) |
| `@typesugar/derive`    | `@derive()`, `Eq`, `Ord`, `Clone`, `Debug`, `Hash`, `Default`, `Json`, `TypeGuard`                         |
| `@typesugar/reflect`   | `typeInfo<T>()`, `fieldNames<T>()`, `validator<T>()`, `@reflect`                                           |
| `@typesugar/sql`       | `sql` tagged template                                                                                      |
| `@typesugar/typeclass` | `@typeclass`, `@impl`, `@derive`, `summon<T>()`, `derived<T>()`                                            |
| `@typesugar/contracts` | `requires:`, `ensures:`, `assert:`, `@invariant`                                                           |
| `@typesugar/std`       | `match()` (fluent pattern matching, `match: switch`), extension methods                                    |
| `@typesugar/fp`        | `Option`, `Either`, `IO`, `List`                                                                           |

## What's Next?

- [Compile-Time Evaluation Guide](../guides/comptime.md)
- [Derive Macros Guide](../guides/derive.md)
- [Typeclasses Guide](../guides/typeclasses.md)
- [Editor Setup](./editor-setup.md)
- [Troubleshooting](./troubleshooting.md)
