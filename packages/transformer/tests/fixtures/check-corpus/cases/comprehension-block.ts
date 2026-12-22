// ComprehensionBlock: the names a `let:` block binds are undeclared as
// written; the expanded check reports the errors in their uses. From
// packages/transformer/tests/check-build-agreement.test.ts.
import "@typesugar/std/syntax/do";
const fetchUser = (id: number) => Promise.resolve({ id, name: "u" + id });
const fetchAge = (_n: string) => Promise.resolve(40);

export const describe = (id: number) =>
  let: {
    user << fetchUser(id);
    age << fetchAge(user./*!TS2551*/nme);
  }
  yield: `${user.name} is ${age}`;

export const both =
  let: {
    a << Promise.resolve(1);
    b << Promise.resolve(2);
  }
  yield: a + b;
