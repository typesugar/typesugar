---
"@typesugar/effect": patch
---

`layerMake<R>()` no longer mixes up its arguments. Two inline layers, or two members with the same name (`a.live, b.live`), were treated as one layer, so the program failed at runtime with "Service not found". An inline layer that provides several services was built once for each of them; it is now built once. Messages name a member by its full path (`a.live`) and an inline layer by its position (`<layer argument 2>`).
