// parts first: it loads main, which gets the unfinished parts.
import parts = require("./parts.cjs");
import main = require("./main.cjs");
console.log(`while loading: ${parts.early}, afterwards: ${parts.attempt(() => main.same(new Set(["a"]), new Set(["A"])))}`);
