<!-- generated:begin — do not edit inside this block; regenerate with `node scripts/generate-error-docs.mjs` -->
<!-- prettier-ignore-start -->

# EFFECT003

**Category:** service-resolution · **Severity:** Error

## Message

```
Multiple layers provide `{service}`
```

## Explanation

More than one layer provides {service}, and nothing says which one is meant.

resolveLayer&lt;R&gt;() considers every layer const (const live = layer&lt;Service&gt;(...)) this file declares or imports. A layer declared
in this file wins over imported ones, as a local declaration shadows an import. Between imported
layers (or several declared in this file) it does not pick: no order between them (program file
order, import order) reflects a choice you made, so it reports this error and lists the
candidates instead.

To resolve:
1. Import only the layer you want into this file (keep the others in files this one doesn't import)
2. Wire the layers explicitly with layerMake&lt;R&gt;(theLayerYouWant, ...)
3. In layerMake&lt;R&gt;(...), pass only one layer for each service

<!-- prettier-ignore-end -->
<!-- generated:end -->
