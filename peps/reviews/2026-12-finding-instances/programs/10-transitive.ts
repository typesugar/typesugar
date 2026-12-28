import "typesugar/required";
import { nodeList } from "./lib/gl.js";
import { make } from "./lib/make.js";
console.log(nodeList(make()).length);
