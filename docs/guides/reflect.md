# Type Reflection

Compile-time type introspection with zero runtime overhead. Examine types and extract metadata — all at compile time.

Inspired by Rust's `proc_macro`, Zig's `@typeInfo`, and Java/C# reflection, but without the runtime cost.

## Quick Start

```bash
npm install @typesugar/reflect
```

```typescript
import { typeInfo, fieldNames } from "@typesugar/reflect";

interface User {
  id: number;
  name: string;
  email?: string;
}

const fields = fieldNames<User>();
// Compiles to: ["id", "name", "email"]
```

## Features

### typeInfo\<T\>() — Get Type Metadata

```typescript
const meta = typeInfo<User>();
// Compiles to:
// {
//   name: "User",
//   kind: "interface",
//   fields: [
//     { name: "id", type: "number", optional: false, readonly: false },
//     { name: "name", type: "string", optional: false, readonly: false },
//     { name: "email", type: "string", optional: true, readonly: false },
//   ],
//   methods: [],
// }
```

Methods (a class's methods, an interface's method signatures) are listed in
`methods`, with the signature the type checker gives them, not in `fields`:

```typescript
class Calculator {
  add(a: number, b: number): number {
    return a + b;
  }
}

const calc = typeInfo<Calculator>();
// calc.methods:
// [
//   {
//     name: "add",
//     parameters: [
//       { name: "a", type: "number", optional: false },
//       { name: "b", type: "number", optional: false },
//     ],
//     returnType: "number",
//     isAsync: false,
//     isStatic: false,
//   },
// ]
```

A function-valued property (`onDone: () => void`) is a field.

An optional field or parameter shows its declared type, without the
`undefined` its optionality adds (`optional: true` says that). For a generic
type it is the instantiated one: `typeInfo<Box<number>>()` reports
`set(v?: T)`'s `v` as `"number"`, like `get(): T`'s return type, and
`typeInfo<Box<boolean>>()` as `"boolean"`. An `undefined` written in the type
itself (`maybe?: T | undefined`) is kept.

### fieldNames\<T\>() — Get Field Names

```typescript
const fields = fieldNames<User>();
// Compiles to: ["id", "name", "email"]
```

The names of the fields `typeInfo<T>().fields` lists: a class's methods and
an interface's method signatures are not included (a function-valued
property is).

### @reflect — Enable Reflection Metadata

```typescript
import { reflect } from "@typesugar/reflect";

/** @reflect */
interface User {
  id: number;
  name: string;
}

// Generates alongside the interface:
export const __User_meta__ = {
  name: "User",
  kind: "interface",
  fields: [
    { name: "id", type: "number", optional: false, readonly: false },
    { name: "name", type: "string", optional: false, readonly: false },
  ],
  methods: [],
  typeParameters: [],
};
```

## Type Information Structure

### TypeInfo

```typescript
interface TypeInfo {
  name: string;
  kind:
    | "interface"
    | "class"
    | "type"
    | "enum"
    | "primitive"
    | "union"
    | "intersection"
    | "array"
    | "tuple"
    | "function";
  fields?: FieldInfo[];
  methods?: MethodInfo[];
  typeParameters?: string[];
  extends?: string[];
  modifiers?: string[];
}
```

### FieldInfo

```typescript
interface FieldInfo {
  name: string;
  type: string;
  optional: boolean;
  readonly: boolean;
  defaultValue?: string;
}
```

### MethodInfo

```typescript
interface MethodInfo {
  name: string;
  parameters: ParameterInfo[];
  returnType: string;
  isAsync: boolean;
  isStatic: boolean;
}
```

## API Reference

### Expression Macros

- `typeInfo<T>()` — Get compile-time type information
- `fieldNames<T>()` — Get field names as an array

### Attribute Macros

- `@reflect` — Enable compile-time reflection metadata generation

## Learn More

- [API Reference](/reference/packages#reflect)
- [Validation guide](/guides/validate) — run-time checks made from a type, and `parse` for the schemas of other libraries
- [Package README](https://github.com/typesugar/typesugar/tree/main/packages/reflect)
