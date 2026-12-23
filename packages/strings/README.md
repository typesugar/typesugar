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

// Each value is escaped for its position, or is a compile error
const userInput = "<script>alert('xss')</script>";
const markup = html`<div>${userInput}</div>`;
// Result: "<div>&lt;script&gt;alert(&#039;xss&#039;)&lt;/script&gt;</div>"
```

A value in a script, an event handler, a style, an unquoted attribute or a tag is a compile error. See
[what it protects](https://typesugar.org/guides/strings#what-it-protects), and its limits.

## Documentation

- [String Macros guide](https://typesugar.org/guides/strings) — full reference
