---
"@typesugar/transformer-core": patch
---

An instance whose method calls itself (`Show` for a linked list, `Eq` for a tree), directly, through other instances or by passing itself to one, no longer fails the file with `Maximum call stack size exceeded`. Such a method is inlined where your code calls it, and the calls left inside it stay calls. So does what is left after 500 calls inlined into one, or 50 inside each other.

Three cases of inlined instance methods that ran the wrong code are fixed:

- A method written as a named function that calls itself by that name (`show: function self(l) { … self(l.next) … }`) threw a `ReferenceError`, or called an unrelated function of that name.
- A call on a parameter or local variable of an inlined method (`(a, S = showNumber) => S.show(a)`) used another instance in your file if that had the same name.
- A method inlined into another whose local variable has the name of something it reads used that variable.
