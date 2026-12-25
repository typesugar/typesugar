import { sameTags } from "./tags.js";
// Runs before the body of tags.ts, which imports this file.
export const isSame = sameTags(new Set(["a", "b"]), new Set(["b", "a"]));
