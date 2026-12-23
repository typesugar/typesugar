# Object Mapping

`transformInto<From, To>()` builds one object type from another. The compiler writes the field-by-field copy, and the build fails when a target field has no source or the wrong type.

## The Problem

A database row and an API response rarely have the same shape. Written by hand, each conversion lists every field:

```typescript
function toUserDTO(user: User): UserDTO {
  return {
    firstName: user.first_name,
    lastName: user.last_name,
    age: user.age,
    role: "user",
  };
}
```

With `transformInto` you write only the differences:

```typescript
const dto = transformInto<User, UserDTO>(user, {
  rename: { firstName: "first_name", lastName: "last_name" },
  const: { role: "user" },
});
```

## Installation

```bash
npm install @typesugar/mapper
# or
pnpm add @typesugar/mapper
```

Requires the typesugar transformer to be configured in your build tool.

## Quick Start

A database row to an API response. The password hash can't reach the response, because `OrderResponse` doesn't list it.

```typescript
import { transformInto } from "@typesugar/mapper";

interface OrderRow {
  order_id: number;
  customer_email: string;
  total_cents: number;
  password_hash: string;
  lines: { sku_code: string; qty: number; cost_cents: number }[];
}

interface OrderResponse {
  id: number;
  email: string;
  total: string;
  lines: { sku: string; qty: number }[];
}

const row: OrderRow = {
  order_id: 7,
  customer_email: "ada@example.com",
  total_cents: 4998,
  password_hash: "never send this",
  lines: [{ sku_code: "W-1", qty: 2, cost_cents: 900 }],
};

const response = transformInto<OrderRow, OrderResponse>(row, {
  rename: { id: "order_id", email: "customer_email" },
  compute: { total: (o) => `$${(o.total_cents / 100).toFixed(2)}` },
  collections: { lines: { rename: { sku: "sku_code" } } },
});
// { id: 7, email: "ada@example.com", total: "$49.98", lines: [{ sku: "W-1", qty: 2 }] }
```

Remove the `email` rename and the build fails:

```
Cannot map field 'email': No matching field 'email' in source type and no constant/compute rule provided.
```

## Rules

Every rule is keyed by the **target** field. A field with no rule is copied from the source field of the same name; source fields the target doesn't have are dropped.

### Rename a field: `rename`

```typescript
interface DbRecord {
  user_name: string;
  user_email: string;
}

interface ApiResponse {
  name: string;
  email: string;
}

const dbRow: DbRecord = { user_name: "Bob", user_email: "bob@x.co" };

const response = transformInto<DbRecord, ApiResponse>(dbRow, {
  rename: { name: "user_name", email: "user_email" },
});
// { name: "Bob", email: "bob@x.co" }
```

### Compute a field: `compute`

Each function receives the whole source object:

```typescript
interface FullName {
  firstName: string;
  lastName: string;
}

interface DisplayInfo {
  fullName: string;
  initials: string;
}

const name: FullName = { firstName: "Jane", lastName: "Doe" };

const display = transformInto<FullName, DisplayInfo>(name, {
  compute: {
    fullName: (src) => `${src.firstName} ${src.lastName}`,
    initials: (src) => `${src.firstName[0]}${src.lastName[0]}`,
  },
});
// { fullName: "Jane Doe", initials: "JD" }
```

### Set a fixed value: `const`

```typescript
interface Input {
  value: number;
}

interface Output {
  value: number;
  source: string;
}

const input: Input = { value: 42 };

const output = transformInto<Input, Output>(input, { const: { source: "manual" } });
// { value: 42, source: "manual" }
```

For an array, an expression such as `const: { batch: randomUUID() }` runs once, so every element gets the same value. The same goes for an expression that creates a `compute` function, such as `compute: { id: makeCounter() }`.

### Leave a field out: `ignore.target`

Only an optional field can be left out:

```typescript
interface Account {
  id: number;
  note?: string;
}

const account: Account = { id: 1, note: "internal" };

const publicAccount = transformInto<Account, Account>(account, { ignore: { target: ["note"] } });
// { id: 1 }
```

### Map a nested object: `nested`

```typescript
interface Customer {
  address: { city: string; zip: string };
}

interface CustomerDTO {
  address: { location: string; zip: string };
}

const customer: Customer = { address: { city: "Oslo", zip: "0150" } };

const customerDTO = transformInto<Customer, CustomerDTO>(customer, {
  nested: { address: { rename: { location: "city" } } },
});
// { address: { location: "Oslo", zip: "0150" } }
```

`nested` takes the same rules, to any depth. Without it, a nested object is copied by reference when its type fits the target.

### Map the elements of an array field: `collections`

`collections` takes the same rules for each element, as the Quick Start shows. To map an array itself, use `transformArrayInto`:

```typescript
import { transformArrayInto } from "@typesugar/mapper";

const responses = transformArrayInto<DbRecord, ApiResponse>([dbRow], {
  rename: { name: "user_name", email: "user_email" },
});
// [{ name: "Bob", email: "bob@x.co" }]
```

### Rename across levels: `renamePaths`

Dotted paths read from any depth of the source, and write to any depth of the target:

```typescript
interface CityOnly {
  city: string;
}

const flat = transformInto<Customer, CityOnly>(customer, {
  renamePaths: { city: "address.city" },
});
// { city: "Oslo" }
```

TypeScript doesn't check the paths, but the macro does: a path that doesn't exist fails the build. If a parent on the source path is optional, the target field must be optional or accept `undefined`.

`nested`, `collections` and `renamePaths` are experimental: their options may change.

## What It Compiles To

The Quick Start's call becomes:

```javascript
const response = {
  id: row.order_id,
  email: row.customer_email,
  total: ((o) => `$${(o.total_cents / 100).toFixed(2)}`)(row),
  lines: row.lines.map((item) => ({
    sku: item.sku_code,
    qty: item.qty,
  })),
};
```

Copied fields are plain property reads, and nothing from `@typesugar/mapper` runs. Each `compute` field is a function call.

A source that isn't a plain variable is evaluated once and passed to an arrow function:

```typescript
const dto = transformInto<From, To>(getUser());
// const dto = ((src) => ({ name: src.name, email: src.email }))(getUser());
```

## What the Build Checks

- **TypeScript** checks the rules: field names, the argument and result of `compute`, and the type of each `const`. It can't see that `rename` gives a `nested` or `collections` field another source. In those rules, `compute` receives `any`, unless the source also has a field with the target's name: then TypeScript checks the rules against that field. Write `(v: any) => ...` and `"x" as never` there.
- **The macro** checks each copied field. It reports a target field with no source, a source type that doesn't fit, a private field, and a value that may be `null` or `undefined` when the target doesn't accept it.

The target must be an object type with known fields. A union, an index signature, a type parameter or a field keyed by a symbol is an error. For a union, narrow the source first and map each case to its own type.

Write the config inline in the call. The macro reads it at compile time, so a config in a variable, a spread or a computed key is an error. To reuse a mapping, wrap the call in a function:

```typescript
const toResponse = (row: DbRecord) =>
  transformInto<DbRecord, ApiResponse>(row, {
    rename: { name: "user_name", email: "user_email" },
  });
```

An optional source field that is absent still creates the key, with the value `undefined`. Spreading the result over defaults (`{ ...defaults, ...dto }`) therefore overwrites them.

## API Reference

| Export                                         | Description                          |
| ---------------------------------------------- | ------------------------------------ |
| `transformInto<From, To>(source, config?)`     | Map one object                       |
| `transformArrayInto<From, To>(items, config?)` | Map each element of an array         |
| `TransformConfig<From, To>`                    | The type of the config               |
| `NestedTransformConfig<From, To>`              | The type of the `nested` option      |
| `CollectionConfig<From, To>`                   | The type of the `collections` option |

| Option          | Value for each target field                               |
| --------------- | --------------------------------------------------------- |
| `rename`        | The source field to read                                  |
| `compute`       | A function from the source object to the value            |
| `const`         | The value                                                 |
| `nested`        | Rules for an object field                                 |
| `collections`   | Rules for the elements of an array field                  |
| `renamePaths`   | A dotted source path; the key may be a dotted target path |
| `ignore.target` | An array of optional target fields to leave out           |
| `ignore.source` | An array of source fields. It has no effect               |

When a field has more than one rule, `ignore.target` wins, then `const`, then `compute`. `rename` combines with `nested`, `collections` and paths below the field. A `renamePaths` rule on a field that also has a `nested` or `collections` rule, or a `renamePaths` rule for a whole field that also has `rename` or paths below it, is an error.

## Alternatives

Scala's [Chimney](https://chimney.readthedocs.io/) is the inspiration: it also derives the mapping at compile time. Unlike Chimney, `transformInto` maps nested objects and arrays only where you give a rule. .NET's [AutoMapper](https://automapper.io/) sets its mappings up when the program runs.

## Learn More

- [API Reference](/reference/packages#mapper)
- [Validation guide](/guides/validate): check untrusted input before mapping it
