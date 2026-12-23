// ExtensionMethodCall (PEP-070 D6): a const object tagged @extension supplies
// its functions in its own file, and nothing else in it. A call counts as a
// use of the object (ExtensionImport, under the corpus's noUnusedLocals).
/** @extension */
const NumberOps = {
  double: (n: number) => n * 2,
  nested: { deep: (n: number) => n },
};

console.log((5).double());
console.log((5)./*!TS2339*/nested());
console.log((5)./*!TS2339*/deep());
console.log("a"./*!TS2339*/double());

/** @extension */
const /*!TS6133*/Unused = { triple: (n: number) => n * 3 };
export {};
