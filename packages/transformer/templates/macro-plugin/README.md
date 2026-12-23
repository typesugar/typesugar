# My typesugar Macros

Custom macros for typesugar.

- `logged(fn)` logs each call's arguments and result
- `memo(fn)` remembers a pure function's results
- `@derive(Validation)` on `User` generates `validateUser(value)`

## Installation

```bash
npm install my-typesugar-macros
npx typesugar approve-macros   # once: allow this package's macros to run at build time
```

Your project needs the typesugar transformer, for example `unplugin-typesugar`.

## Usage

```typescript
import { logged, memo, Validation } from "my-typesugar-macros";
import { derive } from "@typesugar/derive";

const add = logged((a: number, b: number) => a + b);
add(1, 2); // logs "Call: 1 2", then "Result: 3"

const fib = memo((n: number): number => (n <= 1 ? n : fib(n - 1) + fib(n - 2)));
fib(50); // each value is computed once

@derive(Validation)
interface User {
  name: string;
  age: number;
}

validateUser({ name: "Alice", age: 30 }); // []
```

## Development

```bash
npm install
npm test              # expands the macros and runs the result
npm run build
npm run example       # examples/usage.ts, with the built macros
```

After you rename the package, change `packageName` in `src/macros/index.ts` to match.

## Project Structure

```
src/
  index.ts         # Runtime entry: the placeholders users import
  macros/
    index.ts       # Macro entry: loaded by the transformer at build time
examples/
  usage.ts
tests/
```

The transformer finds the macro entry through `"typesugar": { "macros": "./macros" }` in
package.json.

## See Also

- [Writing Macros](https://typesugar.org/writing-macros/)
- [Testing Macros](https://typesugar.org/writing-macros/testing-macros)
- [Publishing Macros](https://typesugar.org/writing-macros/publishing-macros)
