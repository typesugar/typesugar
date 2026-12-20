/**
 * A test stand-in for remeda's `pipe` and five lazy steps, written from remeda
 * 2.60's `pipe.ts`, `internal/fusedSequence.ts`, `internal/iterableDataFirst.ts`
 * and the steps' lazy implementations (remeda is MIT licensed). It keeps the
 * protocol the PEP-068 "remeda" semantics compile: when `pipe` fuses, each
 * step's own index, the items-so-far `data` for callbacks whose `length` is 0
 * or more than 2 (a sentinel that throws otherwise), take's counting, and
 * reducing steps. Its own `package.json` names it `fakeremeda`, which is the
 * module the tests declare the pipe for.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */

const SKIP = Symbol("skip");
const STOP = Symbol("stop");
const LAST = Symbol("last");

type Slot = { value: unknown };
type Evaluator = ((value: any, index: number, data: any, slot: Slot) => unknown) & {
  requiresData?: boolean;
};
type Factory = ((...args: any[]) => Evaluator) & { isStoppable?: boolean; isReducing?: boolean };
type Step = ((data: any) => any) & { lazy?: Factory; lazyArgument?: unknown[] };

export const SENTINEL: unknown = new Proxy([], {
  get() {
    throw new Error("fakeremeda: data was read by a callback that doesn't declare it");
  },
});

const canReadData = (fn: (...a: any[]) => unknown, index: number) =>
  fn.length === 0 || fn.length > index;

function lazyStep(dataLast: (data: any) => any, lazy: Factory, args: unknown[]): Step {
  return Object.assign(dataLast, { lazy, lazyArgument: args });
}

function callbackEvaluator(
  cb: (v: any, i: number, d: any) => unknown,
  wrap: (result: unknown, value: unknown, slot: Slot) => unknown
): Evaluator {
  const ev: Evaluator = (value, index, data, slot) => wrap(cb(value, index, data), value, slot);
  if (canReadData(cb, 2)) ev.requiresData = true;
  return ev;
}

const mapFactory: Factory = (cb: any) => callbackEvaluator(cb, (r) => r);
const filterFactory: Factory = (cb: any) =>
  callbackEvaluator(cb, (r, value) => (r ? value : SKIP));
const takeFactory: Factory = Object.assign(
  (n: number): Evaluator => {
    if (Number.isNaN(n) || n < 1) return () => STOP;
    let remaining = n;
    return (value, _i, _d, slot) => {
      remaining -= 1;
      if (remaining < 1) {
        slot.value = value;
        return LAST;
      }
      return value;
    };
  },
  { isStoppable: true }
);
const findFactory: Factory = Object.assign(
  (cb: any) =>
    callbackEvaluator(cb, (r, value, slot) => {
      if (!r) return SKIP;
      slot.value = value;
      return LAST;
    }),
  { isStoppable: true, isReducing: true }
);
const firstFactory: Factory = Object.assign(
  (): Evaluator => (value, _i, _d, slot) => {
    slot.value = value;
    return LAST;
  },
  { isStoppable: true, isReducing: true }
);

export function map<T, U>(cb: (value: T, index: number, data: readonly T[]) => U) {
  return lazyStep((data: readonly T[]): U[] => data.map(cb), mapFactory, [cb]) as (
    data: readonly T[]
  ) => U[];
}
export function filter<T>(cb: (value: T, index: number, data: readonly T[]) => boolean) {
  return lazyStep((data: readonly T[]): T[] => data.filter(cb), filterFactory, [cb]) as (
    data: readonly T[]
  ) => T[];
}
export function take<T>(n: number) {
  return lazyStep((data: readonly T[]): T[] => (n < 0 ? [] : data.slice(0, n)), takeFactory, [
    n,
  ]) as (data: readonly T[]) => T[];
}
export function find<T>(cb: (value: T, index: number, data: readonly T[]) => boolean) {
  return lazyStep((data: readonly T[]): T | undefined => data.find(cb), findFactory, [cb]) as (
    data: readonly T[]
  ) => T | undefined;
}
export function first<T>() {
  return lazyStep((data: readonly T[]): T | undefined => data[0], firstFactory, []) as (
    data: readonly T[]
  ) => T | undefined;
}

/** An identity step that isn't lazy, for tests of non-lazy steps. */
export function identity<T>() {
  return (x: T): T => x;
}

/** Run one item through `steps` from `from`; true when the run is done. */
function processItem(
  steps: { ev: Evaluator; index: number; data: unknown[] | undefined }[],
  out: unknown[],
  item: unknown,
  slot: Slot,
  from: number
): boolean {
  let done = false;
  let current = item;
  for (let s = from; s < steps.length; s++) {
    const step = steps[s];
    step.data?.push(current);
    const r = step.ev(current, step.index, step.data ?? SENTINEL, slot);
    step.index += 1;
    if (r === SKIP) return done;
    if (r === STOP) return true;
    if (r === LAST) {
      current = slot.value;
      done = true;
      continue;
    }
    current = r;
  }
  out.push(current);
  return done;
}

function run(input: Iterable<unknown>, fns: Step[]): unknown[] {
  const steps = fns.map((fn) => {
    const ev = fn.lazy!(...fn.lazyArgument!);
    return { ev, index: 0, data: ev.requiresData ? ([] as unknown[]) : undefined };
  });
  const out: unknown[] = [];
  const slot: Slot = { value: undefined };
  for (const item of input) if (processItem(steps, out, item, slot, 0)) break;
  return out;
}

function stoppableFrom(fns: Step[], from: number): boolean {
  for (let i = from; i < fns.length; i++) {
    const lazy = fns[i].lazy;
    if (!lazy) return false;
    if (lazy.isStoppable) return true;
    if (lazy.isReducing) return false;
  }
  return false;
}

export function pipe<A>(input: A): A;
export function pipe<A, B>(input: A, f1: (a: A) => B): B;
export function pipe<A, B, C>(input: A, f1: (a: A) => B, f2: (b: B) => C): C;
export function pipe<A, B, C, D>(input: A, f1: (a: A) => B, f2: (b: B) => C, f3: (c: C) => D): D;
export function pipe<A, B, C, D, E>(
  input: A,
  f1: (a: A) => B,
  f2: (b: B) => C,
  f3: (c: C) => D,
  f4: (d: D) => E
): E;
export function pipe<A, B, C, D, E, F>(
  input: A,
  f1: (a: A) => B,
  f2: (b: B) => C,
  f3: (c: C) => D,
  f4: (d: D) => E,
  f5: (e: E) => F
): F;
export function pipe(input: unknown, ...fns: Step[]): unknown {
  let output: any = input;
  for (let i = 0; i < fns.length; i++) {
    const fn = fns[i];
    if (!fn.lazy) {
      output = fn(output);
      continue;
    }
    const next = fns[i + 1];
    if (next === undefined || !next.lazy || fn.lazy.isReducing) {
      if (Array.isArray(output)) output = fn(output);
      else {
        const r = run(output, [fn]);
        output = fn.lazy.isReducing ? r[0] : r;
      }
      continue;
    }
    if (Array.isArray(output) && !stoppableFrom(fns, i)) {
      output = fn(output);
      continue;
    }
    const seq: Step[] = [];
    for (let j = i; j < fns.length && fns[j].lazy; j++) {
      seq.push(fns[j]);
      if (fns[j].lazy!.isReducing) break;
    }
    const r = run(output, seq);
    i += seq.length - 1;
    output = seq[seq.length - 1].lazy!.isReducing ? r[0] : r;
  }
  return output;
}
