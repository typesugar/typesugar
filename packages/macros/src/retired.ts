/**
 * `@verifyLaws` never verified anything, so what replaces it is another
 * package's call (PEP-070 D2).
 */
import { defineRetiredDecorator, globalRegistry } from "@typesugar/core";

globalRegistry.register(
  defineRetiredDecorator({
    name: "verifyLaws",
    module: "typesugar",
    instead: "write `laws(instance, myLaws, { arbitrary })` in a test file",
    help: '`laws`, from "@typesugar/contracts", is one test per law.',
  })
);
