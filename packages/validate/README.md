# @typesugar/validate

> 📖 **Full documentation:** [Validation guide](https://typesugar.org/guides/validate). The microsite is the canonical reference; this README is a quickstart.

Checks made from your types when the code is compiled: type guards, assertions, and validators that report every problem.

## Installation

```bash
npm install @typesugar/validate
```

## Quick Start

```typescript
import { is } from "@typesugar/validate";

interface User {
  name: string;
  age: number;
  email?: string;
}

const isUser = is<User>();

if (isUser(data)) {
  console.log(data.name); // data is typed as User
}
```

`validate<User>()` reports every problem with its path. It is also a [Standard Schema](https://standardschema.dev), so routers and form libraries take it as they take a Zod schema:

```typescript
app.post("/users", sValidator("json", validate<User>()), handler); // Hono
```

`parse` checks a value with a schema of Zod, Valibot or any other library that implements Standard Schema, or with a type guard:

```typescript
import { parse } from "@typesugar/validate";

const point = parse(z.object({ x: z.number() }), data); // { x: number }
const user = parse(isUser, data); // User
```

For TypeBox, import `@typesugar/validate/typebox`, or `@typesugar/validate/sinclair-typebox` for `@sinclair/typebox`.

## Documentation

- [Validation guide](https://typesugar.org/guides/validate) — full reference
