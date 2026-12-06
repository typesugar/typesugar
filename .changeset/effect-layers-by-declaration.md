---
"@typesugar/effect": minor
---

`@service` and `@layer` are found by declaration identity, not by name. `resolveLayer<R>()` and `layerMake<R>()` read what each `@layer` const provides and requires from its decorator, and match services through the type checker, so a renamed import names the same service, two unrelated `Database` interfaces in different modules are two services, and the output no longer depends on which file is transformed first. `resolveLayer` uses the `@layer` consts declared in the file or imported into it, by the name they were imported under. `@layer(Service)` now builds the layer on `Service.Tag` (the namespace `@service` generates) instead of `ServiceTag`, and on the service itself when it is a `Context.Tag` class or tag value.

**Breaking:** removes `serviceRegistry`, `registerService`, `getService`, `ServiceInfo`, `layerRegistry`, `registerLayer`, `getLayer`, `getLayersForService` and `extractServiceNames`. `getProgramLayers(program)` and `getLayerDeclaration(program, declaration)` (from `@typesugar/effect/macros`) derive a program's layers from their declarations.
