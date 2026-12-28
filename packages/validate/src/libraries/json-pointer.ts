import type { ValidationError } from "../types.js";

/** The path of a JSON pointer into `data`: `["tags", 1, "n"]` for `/tags/1/n`, where `tags` is an array. */
export function pathOfPointer(pointer: string, data: unknown): ValidationError["path"] {
  let at = data;
  return pointer
    .split("/")
    .slice(1)
    .map((step) => {
      const name = step.replaceAll("~1", "/").replaceAll("~0", "~");
      const key = Array.isArray(at) && /^\d+$/.test(name) ? Number(name) : name;
      at = (at as Partial<Record<PropertyKey, unknown>> | null | undefined)?.[key];
      return key;
    });
}
