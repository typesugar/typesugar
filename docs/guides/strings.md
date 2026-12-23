# String Macros

Tagged templates for regular expressions, HTML with escaped values, string formatting and raw strings.

> 🧊 **Frozen ([PEP-048](https://github.com/typesugar/typesugar/blob/main/peps/PEP-048-package-triage.md)).** Not under active development. It is still published to npm and builds, but is not part of typesugar's actively-maintained surface.

## Quick Start

```bash
npm install @typesugar/strings
# or
pnpm add @typesugar/strings
```

```typescript
import { regex, html, raw } from "@typesugar/strings";

// Validated at compile time
const email = regex`^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$`;

// Escapes the value, or refuses to compile if it can't be made safe there
const markup = html`<div>${userInput}</div>`;
```

## Available Macros

### regex — Compile-Time Validated Regular Expressions

```typescript
import { regex } from "@typesugar/strings";

const pattern = regex`^[a-z]+$`;
// Compiles to: new RegExp("^[a-z]+$")

// Validated at compile time
const email = regex`^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$`;
// Compiles to: new RegExp("^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\\.[a-zA-Z]{2,}$")

// Invalid regex causes compile-time error
const bad = regex`[invalid`;
// Error: Invalid regular expression: Invalid regular expression: /[invalid/: Unterminated character class
```

`regex` takes no flags and no interpolations. The pattern is checked without flags, by the Node version that runs the build. A
pattern that needs a flag is refused, or accepted with the wrong meaning: `` regex`^\p{L}+$` `` never matches a letter.
For those, use a regex literal such as `/^\p{L}+$/u`, which TypeScript checks itself.

### html — Escaped Values

```typescript
import { html } from "@typesugar/strings";

interface Order {
  id: string;
  customer: string;
  items: { name: string; qty: number }[];
}

function orderEmail(order: Order): string {
  const rows = order.items.map((i) => html`<li>${i.qty} x ${i.name}</li>`);
  const greeting = html`<p title="Order ${order.id}">Thanks, ${order.customer}!</p>`;
  return greeting + "<ul>" + rows.join("") + "</ul>";
}

orderEmail({
  id: "A-1",
  customer: "Tom & <b>Jerry</b>",
  items: [{ name: '12" pan', qty: 2 }],
});
// <p title="Order A-1">Thanks, Tom &amp; &lt;b&gt;Jerry&lt;/b&gt;!</p>
// <ul><li>2 x 12&quot; pan</li></ul>   (one string, split here to fit)
```

The result is a plain string, so `html` can't tell markup from text, and escapes a nested `html` again. Join the parts
outside the template, as `orderEmail` does.

#### What it protects

`html` reads the literal markup when the file compiles, and works out where each value lands:

| Position                                                                        | What happens                                                                                                               |
| ------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Text, including `<title>` and `<textarea>`                                      | `&`, `<`, `>`, `"` and `'` are escaped                                                                                     |
| A quoted attribute known to hold plain text, such as `title`, `class`, `data-*` | the same                                                                                                                   |
| `href` on a link, `src` on an image, audio or video, `poster`, `cite`           | escaped, and replaced by `about:invalid#blocked` unless the scheme is `http`, `https`, `mailto` or `tel`, or there is none |
| Anywhere else                                                                   | a compile error at the value                                                                                               |

```typescript
html`<a title=${name}></a>`;
// Error: html can't make a value safe in the unquoted attribute 'title': add quotes
html`<a onclick="go('${name}')"></a>`;
// Error: html can't make a value safe in the event handler 'onclick', which runs as script
```

"Anywhere else" includes scripts, styles, comments, tag and attribute names, every attribute of elements that load something
(`<script>`, `<iframe>`, `<link>` and others), and attributes `html` doesn't know. It also includes positions that browsers
don't always read the same way, such as after a `<noscript>` or `<style>` that contains markup, and tags the template doesn't
close.

For a harmless value in a refused position, such as `rel`, a form's `action`, a `nonce` or an optional `selected`, build that tag
outside the template and check the value yourself.

A URL is one value, or literal text followed by values: `href="${url}"`, `href="${base}/orders/${id}"` and
`href="/orders/${id}"` work, and `href="${scheme}:${rest}"` is an error.

**The guarantee:** when the browser parses the result as HTML, a value in an accepted position stays text, an attribute's
value or a URL. It can't add an element, an attribute, a script or a style. These are outside it:

- **The literal markup.** It isn't validated, and its own scripts run.
- **What surrounds the template.** `html` assumes the result is inserted as element content. Inside an attribute, a script or a
  comment, the result isn't safe.
- **Where a URL leads.** The scheme is checked, not the host, and values aren't URL-encoded: use `encodeURIComponent` for a
  part of a path or query.
- **Names.** An `id` or `name` can hide a global variable of the same name from the page's own scripts.
- **Scripts that treat text as code**, such as a client-side template library that reads `{{ }}` or a `data-` attribute.

#### Values it accepts

A value must be a string, a number or a bigint. Any other type is a compile error, because it would print as `undefined`,
`[object Object]` or a comma-separated list: use `name ?? ""`, `String(date)` or `rows.join("")`. A value of type `any` isn't
checked. `null` and `undefined` are found only with TypeScript's `strictNullChecks` (part of `strict`).

### fmt — String Formatting

A `%` specifier directly before a value formats it. A value without one is converted with `String()`.

```typescript
import { fmt } from "@typesugar/strings";

const name = "Widget";
const price = 9.5;
const count = 3;

const line = fmt`%s${name}: $%.2f${price} (${count} left, 100%% new)`;
// Result: "Widget: $9.50 (3 left, 100% new)"
```

| Specifier        | Result                                       |
| ---------------- | -------------------------------------------- |
| `%s`             | `String(value)`                              |
| `%d`, `%i`       | `Math.floor`, so `-1.5` gives `-2`           |
| `%f`             | the number as JavaScript prints it           |
| `%.2f`           | `toFixed(2)`; any number of digits up to 100 |
| `%x`, `%o`, `%b` | hexadecimal, octal, binary                   |
| `%%`             | a percent sign                               |

Values are converted, not type-checked: `%d` with `"abc"` gives `NaN`. Widths and flags (`%5d`, `%-5s`) aren't supported and
print as text, as does a specifier with no value directly after it. In a template with no values at all, a specifier is
dropped: write `100%%`, not `100%`, before a letter.

### raw — Raw Strings (No Escape Processing)

```typescript
import { raw } from "@typesugar/strings";

// Escape sequences preserved
const path = raw`C:\Users\name\Documents`;
// Result: "C:\\Users\\name\\Documents"

const pattern = raw`\d+\.\d+`;
// Result: "\\d+\\.\\d+"
```

## API Reference

### Tagged Template Macros

- `regex` — Compile-time validated regular expressions
- `html` — HTML with each value escaped for its position, or refused ([what it protects](#what-it-protects))
- `fmt` — String formatting with printf-style specifiers
- `raw` — Raw strings without escape processing

### Runtime Helpers

```typescript
// Used internally by the html macro
function __typesugar_escapeHtml(str: unknown): string;
function __typesugar_escapeUrl(value: unknown): string;
```

## Compile-Time Benefits

| Macro   | Compile-Time Feature                        |
| ------- | ------------------------------------------- |
| `regex` | Syntax validation, catches invalid patterns |
| `html`  | Position and type of each value checked     |
| `fmt`   | Specifiers become conversion calls          |
| `raw`   | Escape sequence preservation                |

## Learn More

- [API Reference](/reference/packages#strings)
- [Package README](https://github.com/typesugar/typesugar/tree/main/packages/strings)
