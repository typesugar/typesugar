# typesugar Templates

Starter project templates for different use cases.

## Available Templates

| Template       | Description          | Use Case                               |
| -------------- | -------------------- | -------------------------------------- |
| `app`          | Application starter  | Building apps with typesugar features  |
| `library`      | Library starter      | Publishing a library using typeclasses |
| `macro-plugin` | Macro plugin starter | Creating custom macros for typesugar   |

## Quick Start

```bash
# Create from template
npx typesugar create app my-app
npx typesugar create library my-lib
npx typesugar create macro-plugin my-macros
```

## Template Details

### App Template

A minimal Vite application demonstrating:

- `comptime()` for build info
- `@derive()` for generated methods
- `sql` tagged template for type-safe queries

**Stack:** Vite, TypeScript, typesugar

### Library Template

A publishable library with:

- Custom `Printable` typeclass
- Domain types with derives
- Generic functions using typeclasses
- Test setup with Vitest (tests run the expanded code)
- `withTypesugar()` in `tsup.config.ts`, so the published JavaScript and `.d.ts` files
  are expanded

**Stack:** tsup, TypeScript, Vitest, typesugar

### Macro Plugin Template

A custom macro package with:

- `logged()` and `memo()` expression macros, and a `@derive(Validation)` derive macro
- Tests that run the expanded code
- `examples/usage.ts`, expanded with the built macros

**Stack:** tsup, TypeScript, Vitest

## Customizing Templates

1. Run `npx typesugar create`, which copies the template and sets the package name and versions
2. Modify source code as needed
3. Run `npm install && npm run build` to verify setup

## Adding to Your Project

If you're contributing a new template:

1. Create a new directory under `templates/`
2. Include: `package.json`, `tsconfig.json`, `README.md`
3. Ask for typesugar packages as `workspace:^` (`create` writes the released version), and
   name the ignore file `gitignore` (npm doesn't publish a `.gitignore`)
4. Include a working example in `src/`
5. Include tests if applicable
6. Build it in `scripts/build-standalone-examples.mjs`
7. Document in this README
