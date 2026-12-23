import { tests } from "./runner.js";
import { Account, root } from "./account.js";
import { names, sum } from "./checks.js";
import { both, sums } from "./comprehensions.js";
import { halved, shouted } from "./extensions.js";
import { greeting } from "./greeting.js";
import { people } from "./people.js";
import { load } from "./saved.js";
import { logged } from "./services.js";
import { area, corners, size, type Shape } from "./shapes.js";

const broken = (run: () => unknown): string => {
  try {
    return `no error: ${run()}`;
  } catch (e) {
    return (e as Error).message;
  }
};
const shapes: Shape[] = [{ kind: "circle", r: 2 }, { kind: "rect", w: 2, h: 3 }, { kind: "dot" }];

console.log(
  JSON.stringify(
    {
      sums: sums([1, 2]),
      both: await both(),
      greeting,
      halved,
      shouted,
      areas: shapes.map(area),
      corners: shapes.map(corners),
      sizes: [0, 1, 7].map(size),
      people,
      withdrawn: [new Account().withdraw(4), broken(() => new Account().withdraw(11))],
      roots: [root(9), broken(() => root(-1))],
      settings: load('{"__v":1,"theme":"dark","caption":"Main"}'),
      logged: logged(),
      names,
      sum: sum.combine(1, 2),
      tests: tests.map(({ name, run }) => [name, broken(run)]),
    },
    null,
    2
  )
);
