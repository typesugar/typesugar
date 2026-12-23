---
"@typesugar/strings": patch
---

The docs no longer call `html` XSS-safe. It escapes values for text and quoted attributes only, and the guide now lists the positions where it does not protect: URLs, event handlers, `srcdoc`, scripts, styles, unquoted attributes and tags. The guide also describes the `fmt` specifiers, and says that `regex` checks a pattern without flags.
