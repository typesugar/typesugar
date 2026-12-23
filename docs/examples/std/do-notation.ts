//! Do-Notation
//! let:/yield: and par: for arrays and promises

import "typesugar/required";
import "@typesugar/std/syntax/do";

// `<<` takes the value out of a container, `=` names a plain value, and an
// empty `if` keeps only the values that pass it.

// Arrays: every combination that passes the guard
const triples = let: {
  a << [3, 4, 5, 6, 7, 8];
  b << [3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
  sum = a * a + b * b;
  c << [5, 10, 13];
  if (sum === c * c && a < b) {}
}
yield: `${a}² + ${b}² = ${c}²`;
console.log(triples); // ["3² + 4² = 5²", "5² + 12² = 13²", "6² + 8² = 10²"]

// Promises: `let:` waits for each step, `par:` starts its steps together, and
// `||` gives a step a fallback for when it fails
const fetchUser = async (id: number) => ({ id, name: "Ada" });
const fetchPosts = async (userId: number) => [`Notes ${userId}`, "Draft"];
const fetchPlan = async (_userId: number): Promise<string> => {
  throw new Error("503");
};

const profile = let: {
  user << fetchUser(7);
  par: {
    posts << fetchPosts(user.id);
    likes << Promise.resolve(3);
  }
  plan << fetchPlan(user.id) || Promise.resolve("free");
}
yield: `${user.name} (${plan}): ${posts.length} posts, ${likes} likes`;
profile.then((line) => console.log(line)); // "Ada (free): 2 posts, 3 likes"

// A block is a value, so it can go inside an expression too
console.log(
  "sums:",
  let: {
    x << [1, 2];
    y << [10, 20];
  }
  yield: { x + y }
); // sums: [11, 21, 12, 22]

// 👀 Check JS Output: the blocks become flatMap/map, then and Promise.all calls
// Try: make fetchPlan return a plan, or change the guard to `a > b`
