// Types that have no end, or contain themselves.
import type { Eq } from "@typesugar/std";
type Loop = Map<string, Loop>;
type Grow<A> = Set<Grow<A[]>>;
type Wide<A> = Map<Wide<A[]>, Wide<A[]>>;
type Json = string | Json[];
interface Goals {
  a: Eq<Loop>; // => the type contains itself: Eq<Loop> needs Eq<Loop>
  b: Eq<Grow<string>>; // => still growing after 32 levels: Eq<Grow<string>> needs Eq<Grow<string[]>>
  c: Eq<Wide<string>>; // => still growing after 32 levels: Eq<Wide<string>> needs Eq<Wide<string[]>>
  d: Eq<Set<Json>>; // => no instance: Eq<Set<Json>> needs Eq<Json>
}
