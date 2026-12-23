/**
 * @typesugar/strings — runtime entry (Case-2, PEP-050).
 *
 * Compile-time validated/transformed string literals, inspired by Scala's string
 * interpolators: `regex`, `html`, `fmt`, `raw`.
 *
 * This `.` entry is **runtime-only** and does NOT import `typescript`. It exposes:
 * - the tagged-template stubs (typed signatures; they throw if the transformer
 *   didn't run), and
 * - `__typesugar_escapeHtml`, the runtime helper the `html` macro emits calls to.
 *
 * The macro *definitions* (which import `typescript`) live in the `./macros` entry,
 * loaded by the transformer at build time. Note: For SQL queries, use
 * @typesugar/sql instead.
 */

// ============================================================================
// Runtime Stubs (throw if transformer not applied)
// ============================================================================

/**
 * Create a compile-time validated regular expression.
 * This is a runtime placeholder that throws if the transformer is not applied.
 *
 * @example
 * ```typescript
 * const email = regex`^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$`;
 * ```
 */
export function regex(_strings: TemplateStringsArray, ..._values: unknown[]): RegExp {
  throw new Error(
    "regex`...` was not transformed at compile time. " +
      "Make sure the typesugar transformer is configured."
  );
}

/**
 * Create HTML, escaping each value for where it lands: text, a plain-text quoted
 * attribute, or a URL whose scheme is checked. A value anywhere else, or one that
 * isn't a string, number or bigint, is a compile error.
 *
 * This is a runtime placeholder that throws if the transformer is not applied.
 *
 * @example
 * ```typescript
 * const markup = html`<div>${userInput}</div>`;
 * ```
 */
export function html(_strings: TemplateStringsArray, ..._values: unknown[]): string {
  throw new Error(
    "html`...` was not transformed at compile time. " +
      "Make sure the typesugar transformer is configured."
  );
}

/**
 * Printf-style string formatting. A specifier such as `%d` or `%.2f` directly
 * before a value converts it; the value's type is not checked.
 *
 * This is a runtime placeholder that throws if the transformer is not applied.
 *
 * @example
 * ```typescript
 * const message = fmt`Hello, ${name}! You owe $%.2f${amount}.`;
 * ```
 */
export function fmt(_strings: TemplateStringsArray, ..._values: unknown[]): string {
  throw new Error(
    "fmt`...` was not transformed at compile time. " +
      "Make sure the typesugar transformer is configured."
  );
}

/**
 * Raw string without escape processing.
 * This is a runtime placeholder that throws if the transformer is not applied.
 *
 * @example
 * ```typescript
 * const path = raw`C:\Users\name\Documents`;
 * ```
 */
export function raw(_strings: TemplateStringsArray, ..._values: unknown[]): string {
  throw new Error(
    "raw`...` was not transformed at compile time. " +
      "Make sure the typesugar transformer is configured."
  );
}

// ============================================================================
// Runtime Helper (the html macro emits calls to this)
// ============================================================================

/**
 * HTML escape function — referenced by code the `html` macro generates.
 */
export function __typesugar_escapeHtml(str: unknown): string {
  const s = String(str);
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

/**
 * Escapes a value that is a whole URL, or the start of one, and replaces it when
 * its scheme isn't http, https, mailto or tel. Referenced by code the `html`
 * macro generates.
 */
export function __typesugar_escapeUrl(value: unknown): string {
  const url = String(value);
  // Browsers drop these characters before they read the scheme.
  const read = url.replace(/^[\0-\x20]+|[\t\n\r]/g, "");
  const scheme = /^([^/?#:]*):/.exec(read);
  const allowed = !scheme || /^(?:https?|mailto|tel)$/i.test(scheme[1]);
  return allowed ? __typesugar_escapeHtml(url) : "about:invalid#blocked";
}
