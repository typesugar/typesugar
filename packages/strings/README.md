# @typesugar/strings

> 📖 **Full documentation:** [String Macros guide](https://typesugar.org/guides/strings). The microsite is the canonical reference; this README is a quickstart.

> Status: experimental — API may change before 1.0.

Tagged templates for regular expressions, HTML with escaped values, string formatting and raw strings.

## Installation

```bash
npm install @typesugar/strings
```

## Quick Start

```typescript
import { regex, html } from "@typesugar/strings";

// Validated at compile time
const email = regex`^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$`;

// Values are escaped for text and quoted attributes
const userInput = "<script>alert('xss')</script>";
const markup = html`<div>${userInput}</div>`;
// Result: "<div>&lt;script&gt;alert(&#039;xss&#039;)&lt;/script&gt;</div>"
```

`html` does not protect a value in a URL, an event handler, a script, a style, an unquoted attribute or a tag. See
[what it protects](https://typesugar.org/guides/strings#what-it-protects).

## Documentation

- [String Macros guide](https://typesugar.org/guides/strings) — full reference
