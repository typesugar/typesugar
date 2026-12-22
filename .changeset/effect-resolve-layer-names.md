---
"@typesugar/effect": patch
---

When `resolveLayer<R>()` finds no layer for a service, the EFFECT001 message names the service alone ("No layer provides `Database`"). It used to add the declaring file's absolute path whenever some other module of the program, even one the file doesn't import, declared a service with the same name. It still does when the file can see two services of that name.
