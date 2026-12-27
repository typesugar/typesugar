/**
 * SQLite has no booleans or dates, and its drivers refuse them; `Get` reads both back. They
 * take an array or an object for a list of all the parameters, so those are refused here.
 */
export function sqliteValue(value: unknown): unknown {
  if (value === undefined) return null;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (value instanceof Date) return value.toISOString();
  const isObject = typeof value === "object" && value !== null && !ArrayBuffer.isView(value);
  if (isObject || typeof value === "function") {
    throw new TypeError(
      "SQLite has no arrays or objects; send the value as JSON text, with Put.json.put(value)"
    );
  }
  return value;
}
