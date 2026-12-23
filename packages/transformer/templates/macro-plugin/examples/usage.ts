// Uses the built macros (npm run build), as a project that installed this package would.
import "@typesugar/core/required";
import { derive } from "@typesugar/derive";
import { logged, memo, Validation } from "../src/index.js";

const add = logged((a: number, b: number) => a + b);
add(1, 2);

const fib = memo((n: number): number => (n <= 1 ? n : fib(n - 1) + fib(n - 2)));
console.log("fib(50) =", fib(50));

@derive(Validation)
interface User {
  name: string;
  age: number;
}

console.log(validateUser({ name: "Alice", age: 30 }));
console.log(validateUser(JSON.parse('{ "name": "Bob", "age": "30" }')));
