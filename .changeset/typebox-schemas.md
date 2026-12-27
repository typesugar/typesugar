---
"@typesugar/validate": minor
---

`parse`, `safeParse` and their asynchronous forms take a TypeBox type. Import the instance for your package: `@typesugar/validate/typebox` for `typebox`, or `@typesugar/validate/sinclair-typebox` for `@sinclair/typebox`.

```typescript
import "@typesugar/validate/typebox";
import { parse } from "@typesugar/validate";
import Type from "typebox";

const point = parse(Type.Object({ x: Type.Number() }), data); // { x: number }
```
