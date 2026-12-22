// ExtensionMethodCall and ExtensionImport (PEP-064): a call on an object
// import tagged @extension is rewritten (no TS2551 on `user.info()`); an
// untagged import's call is the mistake it looks like. From
// packages/transformer/tests/check-build-agreement.test.ts.
/** @extension */
import { log } from "./logger.js";
import { util } from "./logger.js";

const user = { id: 1, infos: 2 };
console.log(user.info());
console.log(user./*!TS2339*/identity());
console.log(util.identity(1));
