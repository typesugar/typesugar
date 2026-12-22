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

// Escapes the value for text and quoted attributes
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
pattern that needs a flag is either refused or, like `` regex`^\p{L}+$` ``, accepted and never matches a letter.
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

The result is a plain string, so `html` can't tell markup from text. A nested `html` or an array of them is escaped again.
Join the parts outside the template, as `orderEmail` does. `null`, `undefined` and `false` print as those words.

#### What it protects

`html` escapes `&`, `<`, `>`, `"` and `'` in every value, wherever the value lands. That is enough in two places:

- in text: `<p>${value}</p>`
- in a quoted attribute that holds plain text: `<p title="${value}">`

It does **not** protect these positions, and reports nothing when you use them:

| Position                                        | Example                           | A value that gets through              |
| ----------------------------------------------- | --------------------------------- | -------------------------------------- |
| Unquoted attribute                              | `<a title=${v}>`                  | `x onmouseover=alert(1)`               |
| Tag name                                        | `<${v}>`                          | `img src=x onerror=alert(1)`           |
| Attribute name                                  | `<img ${v}>`                      | `src=x onerror=alert(1)`               |
| URL (`href`, `src`, `action`, `<meta>` refresh) | `<a href="${v}">`                 | `javascript:alert(1)`                  |
| Event handler                                   | `<a onclick="go('${v}')">`        | `');alert(1)//`                        |
| `srcdoc`                                        | `<iframe srcdoc="${v}">`          | `<script>alert(1)</script>`            |
| Script                                          | `<script>const a = ${v}</script>` | `alert(1)`                             |
| Style element, attribute                        | `<style>a{color:${v}}</style>`    | `red}*{background:url(//evil.example)` |

Don't put a value you don't control in any of them. For a URL, check the scheme and the host yourself: an ordinary `https:`
address in the `src` of a script or iframe is enough to run someone else's code.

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
- `html` — HTML with values escaped for text and quoted attributes ([limits](#what-it-protects))
- `fmt` — String formatting with printf-style specifiers
- `raw` — Raw strings without escape processing

### Runtime Helper

```typescript
// Used internally by html macro
function __typesugar_escapeHtml(str: unknown): string;
```

## Compile-Time Benefits

| Macro   | Compile-Time Feature                        |
| ------- | ------------------------------------------- |
| `regex` | Syntax validation, catches invalid patterns |
| `html`  | An escape call around every value           |
| `fmt`   | Specifiers become conversion calls          |
| `raw`   | Escape sequence preservation                |

## Learn More

- [API Reference](/reference/packages#strings)
- [Package README](https://github.com/typesugar/typesugar/tree/main/packages/strings)
