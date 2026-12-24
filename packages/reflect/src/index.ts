/**
 * @typesugar/reflect - Compile-time Reflection Macros
 *
 * The reflection functions you import, from @typesugar/macros. The macro
 * definitions are in @typesugar/macros itself.
 * It provides:
 * - @reflect decorator for enabling reflection on types
 * - typeInfo<T>() for getting type metadata
 * - fieldNames<T>() for getting field names
 * - validator<T>() for generating runtime validators (returning ValidationResult<T>)
 *
 * @example
 * ```typescript
 * import { reflect, typeInfo, fieldNames, validator } from "@typesugar/reflect";
 *
 * /** @reflect *\/
 * interface User {
 *   name: string;
 *   age: number;
 * }
 *
 * const info = typeInfo<User>();
 * // { name: "User", fields: [{ name: "name", type: "string" }, ...] }
 *
 * const names = fieldNames<User>();
 * // ["name", "age"]
 *
 * const validateUser = validator<User>();
 * const result = validateUser(data);
 * if (result.success) { result.value.name; } else { result.errors; }
 * ```
 *
 * @module
 */

// The TypeScript-free entry, so an application that imports a function from here
// doesn't bundle the compiler.
export { reflect, typeInfo, fieldNames, validator } from "@typesugar/macros/runtime";

export type {
  TypeInfo,
  FieldInfo,
  MethodInfo,
  ParameterInfo,
  ValidationResult,
} from "@typesugar/macros";
