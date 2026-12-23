/** Callbacks a chain in another file imports. */

export function half(x: number): number {
  return x / 2;
}

/** Reassigned below, so its declaration doesn't say what it reads. */
export let countAll = function (_x: number): number {
  return 0;
};
countAll = ((_x: number, _i: number, all: readonly number[]) => all.length) as typeof countAll;
