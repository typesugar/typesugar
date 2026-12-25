import "typesugar/required";
export interface _BoxTag { readonly _tag: "Box" }
export class Box<A> { constructor(readonly value: A) {} map<B>(f: (a: A) => B) { return new Box(f(this.value)); } flatMap<B>(f: (a: A) => Box<B>) { return f(this.value); } }
