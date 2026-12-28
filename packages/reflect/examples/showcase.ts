/**
 * @typesugar/reflect Showcase
 *
 * Self-documenting examples of compile-time reflection: @reflect,
 * typeInfo<T>(), fieldNames<T>(), and the
 * TypeInfo/FieldInfo/MethodInfo metadata structures.
 *
 * NOTE: This showcase requires the typesugar transformer to run.
 * The macros (typeInfo, fieldNames) are compile-time
 * constructs that get replaced with literal values by the transformer.
 * Running with plain tsx/ts-node will throw runtime errors.
 *
 * Type assertions used:
 *   typeAssert<Equal<A, B>>()        - A and B are the same type
 *   typeAssert<Extends<A, B>>()      - A is assignable to B
 *   typeAssert<Not<Equal<A, B>>>()   - A and B are DIFFERENT
 *   typeAssert<Not<Extends<A, B>>>() - A is NOT assignable to B
 *
 * Run:   typesugar run examples/showcase.ts
 * Build: npx tspc && node dist/examples/showcase.js
 */

import { assert, typeAssert, type Equal, type Extends, type Not } from "@typesugar/testing";

import {
  reflect,
  typeInfo,
  fieldNames,
  type TypeInfo,
  type FieldInfo,
  type MethodInfo,
  type ParameterInfo,
} from "@typesugar/reflect";

// ============================================================================
// 1. INTERFACES — typeInfo<T>() extracts metadata directly
// ============================================================================

// typeInfo<T>() extracts type metadata directly from TypeScript's type checker.
// No decorator needed - the macro introspects the type at compile time.

interface User {
  id: number;
  name: string;
  email: string;
  age?: number;
}

// ============================================================================
// 2. typeInfo<T>() — Get complete type structure
// ============================================================================

// typeInfo<T>() is a compile-time macro that extracts the full structure
// of a type from the TypeScript type checker and inlines it as a literal.

const userInfo = typeInfo<User>();

assert(userInfo.name === "User");
assert(userInfo.kind === "interface");
assert(userInfo.fields !== undefined);
assert(userInfo.fields!.length === 4);

// Field metadata includes name, type string, and modifiers
const idField = userInfo.fields!.find((f) => f.name === "id")!;
assert(idField.type === "number");
assert(idField.optional === false);

const ageField = userInfo.fields!.find((f) => f.name === "age")!;
assert(ageField.optional === true);
assert(ageField.type === "number");

// TypeInfo structure is fully typed (fields is optional: a primitive or a
// function type has none, hence the `!`s above)
typeAssert<Extends<typeof userInfo, { name: string; kind: string; fields?: FieldInfo[] }>>();

// ============================================================================
// 3. typeInfo<T>() ON DIFFERENT TYPE KINDS
// ============================================================================

// Works on interfaces, classes, and type aliases.

interface Config {
  host: string;
  port: number;
  readonly secure: boolean;
}

const configInfo = typeInfo<Config>();
assert(configInfo.name === "Config");
assert(configInfo.kind === "interface");

const secureField = configInfo.fields!.find((f) => f.name === "secure")!;
assert(secureField.readonly === true);
assert(secureField.type === "boolean");

// Classes include both fields and methods
/** @reflect */
class Calculator {
  result: number = 0;

  add(a: number, b: number): number {
    return a + b;
  }

  multiply(a: number, b: number): number {
    return a * b;
  }
}

const calcInfo = typeInfo<Calculator>();
assert(calcInfo.name === "Calculator");
assert(calcInfo.kind === "class");

// Methods have parameter info and return types, and are not fields
assert(calcInfo.fields!.map((f) => f.name).join() === "result");
const addMethod = calcInfo.methods!.find((m) => m.name === "add");
assert(addMethod !== undefined);
assert(addMethod!.parameters.length === 2);
assert(addMethod!.parameters[0].type === "number");
assert(addMethod!.returnType === "number");

typeAssert<Extends<typeof addMethod, MethodInfo | undefined>>();

// ============================================================================
// 4. fieldNames<T>() — Get field names as a tuple
// ============================================================================

// fieldNames<T>() returns an array of field name strings.
// At compile time, this is inlined as a string literal array.

const userFields = fieldNames<User>();
assert(userFields.length === 4);
assert(userFields.includes("id"));
assert(userFields.includes("name"));
assert(userFields.includes("email"));
assert(userFields.includes("age"));

const configFields = fieldNames<Config>();
assert(configFields.length === 3);
assert(configFields[0] === "host");

// Useful for iteration, form generation, serialization keys, etc.
interface ApiPayload {
  action: string;
  timestamp: number;
  payload: string;
}
const payloadFields = fieldNames<ApiPayload>();
assert(payloadFields.length === 3);

// ============================================================================
// 5. METADATA STRUCTURES — TypeInfo, FieldInfo, MethodInfo
// ============================================================================

// The reflection types form a complete metadata model.

// TypeInfo covers all type shapes
typeAssert<Extends<TypeInfo["kind"],
  "interface" | "class" | "type" | "enum" | "primitive" | "union" | "intersection" | "array" | "tuple" | "function"
>>();

// FieldInfo captures field metadata
typeAssert<Equal<FieldInfo, {
  name: string;
  type: string;
  optional: boolean;
  readonly: boolean;
  defaultValue?: string;
}>>();

// MethodInfo captures method metadata
typeAssert<Equal<MethodInfo, {
  name: string;
  parameters: ParameterInfo[];
  returnType: string;
  isAsync: boolean;
  isStatic: boolean;
}>>();

// ParameterInfo captures parameter metadata
typeAssert<Equal<ParameterInfo, {
  name: string;
  type: string;
  optional: boolean;
  defaultValue?: string;
}>>();

// ============================================================================
// 6. REAL-WORLD EXAMPLE — Generic form generator
// ============================================================================

// Reflection enables metaprogramming patterns like form generation,
// ORM mapping, API documentation generation, etc.

interface ContactForm {
  name: string;
  email: string;
  subject: string;
  message: string;
}

// Generate form field descriptors from type metadata
function generateFormFields(info: TypeInfo): Array<{ label: string; type: string; required: boolean }> {
  return (info.fields ?? []).map((field) => ({
    label: field.name.charAt(0).toUpperCase() + field.name.slice(1),
    type: field.type === "number" ? "number" : field.type === "boolean" ? "checkbox" : "text",
    required: !field.optional,
  }));
}

const formInfo = typeInfo<ContactForm>();
const fields = generateFormFields(formInfo);

assert(fields.length === 4);
assert(fields[0].label === "Name");
assert(fields[0].type === "text");
assert(fields[0].required === true);

// ============================================================================
// 7. REAL-WORLD EXAMPLE — diff two objects using reflection
// ============================================================================

function diff<T>(a: T, b: T, info: TypeInfo): Array<{ field: string; from: unknown; to: unknown }> {
  const changes: Array<{ field: string; from: unknown; to: unknown }> = [];
  for (const field of info.fields ?? []) {
    const aVal = (a as Record<string, unknown>)[field.name];
    const bVal = (b as Record<string, unknown>)[field.name];
    if (aVal !== bVal) {
      changes.push({ field: field.name, from: aVal, to: bVal });
    }
  }
  return changes;
}

const oldUser: User = { id: 1, name: "Alice", email: "old@example.com", age: 25 };
const newUser: User = { id: 1, name: "Alice", email: "new@example.com", age: 26 };

const changes = diff(oldUser, newUser, typeInfo<User>());
assert(changes.length === 2);
assert(changes.some((c) => c.field === "email"));
assert(changes.some((c) => c.field === "age"));
