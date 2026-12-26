interface Tags extends Set<string> {} // => refused
interface Loop extends Map<string, Loop> {} // => refused
interface Labelled extends Tags { label: string } // => refused
class Bag extends Set<string> { label = "x"; } // => refused
type Mixed = Set<string> & { label: string }; // => refused
type Branded = Map<string, number> & { readonly __stock: unique symbol }; // => refused
interface Stamp extends Date { label: string } // => refused
interface Names extends Array<string> {} // => refused
class NotFound extends Error { constructor(readonly id: string) { super("not found"); } } // => derived
interface Tea { name: string } // => derived
interface Green extends Tea { steep: number } // => derived
interface Node2 { kids: Map<string, Node2> } // => derived
type Partly = Partial<Tea>; // => derived
type Both = Tea & { cups: number }; // => derived
