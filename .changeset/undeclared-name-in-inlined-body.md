---
"@typesugar/macros": patch
---

A method whose body uses a name that nothing declares, such as a macro whose import is missing, is called and no longer
inlined. The error is given once, where the name is written. Before, it was repeated at each call, unless another file
or an earlier `typesugar watch` cycle had loaded a macro of that name.
