import { attempt, early } from "./parts.js";
import { same } from "./main.js";
console.log(`while loading: ${early}, afterwards: ${attempt(() => same(new Set(["a"]), new Set(["A"])))}`);
