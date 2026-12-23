# @typesugar/mapper

> 📖 **Full documentation:** [Object Mapping guide](https://typesugar.org/guides/mapper). The microsite is the canonical reference; this README is a quickstart.

Compile-time object mapping between database rows, API types and domain models, inspired by Scala's Chimney. The build fails when a target field has no source or the wrong type.

## Installation

```bash
npm install @typesugar/mapper
```

Requires the typesugar transformer to be configured in your build tool.

## Quick Start

```typescript
import { transformInto } from "@typesugar/mapper";

interface User {
  first_name: string;
  last_name: string;
  age: number;
}

interface UserDTO {
  firstName: string;
  lastName: string;
  age: number;
  role: string;
}

const user: User = { first_name: "John", last_name: "Doe", age: 30 };

const dto = transformInto<User, UserDTO>(user, {
  rename: { firstName: "first_name", lastName: "last_name" },
  const: { role: "user" },
});
// { firstName: "John", lastName: "Doe", age: 30, role: "user" }
```

Write the config inline in the call: the macro reads it at compile time.

## Documentation

- [Object Mapping guide](https://typesugar.org/guides/mapper): computed fields, nested objects, arrays
