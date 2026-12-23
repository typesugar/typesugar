<!-- generated:begin — do not edit inside this block; regenerate with `node scripts/generate-error-docs.mjs` -->
<!-- prettier-ignore-start -->

# EFFECT001

**Category:** service-resolution · **Severity:** Error

## Message

```
No layer provides `{service}`
```

## Explanation

The Effect requires a service that no layer in scope provides.

Effect&lt;{successType}, {errorType}, {requirements}&gt; needs:
- {service} (no layer found)

To fix:
1. Define a layer for the service:
   const {serviceLower}Live = layer&lt;{service}&gt;({ ... })
   or: @layer({service})
       const {serviceLower}Live = { ... }

2. Or provide the service directly:
   Effect.provideService(program, {service}, impl)

resolveLayer&lt;R&gt;() only uses layer consts (layer&lt;Service&gt;(...), or @layer) declared
in this file or imported into it. If the layer is in another module, import it.

<!-- prettier-ignore-end -->
<!-- generated:end -->
