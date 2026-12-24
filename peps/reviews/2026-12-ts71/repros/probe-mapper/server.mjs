// Identity mapper that logs every request with its pid: shows who starts it, how often, and in what order.
import { appendFileSync } from "node:fs";
import { serve } from "../rpc.mjs";
const log = (m) => process.env.PROBE_LOG && appendFileSync(process.env.PROBE_LOG, `${process.pid} ${m}\n`);
log("start ppid=" + process.ppid);
serve({
  initialize: () => ({ positionEncoding: "utf-16", diagnosticSource: "probe" }),
  openProject: (p) => { log(`openProject ${p.projectHandle} ${p.configFileName}`); return {}; },
  closeProject: (p) => { log(`closeProject ${p.projectHandle}`); return null; },
  transform: (p) => {
    log(`transform ${p.projectHandle} ${p.fileName}`);
    return { text: p.content, extension: ".ts", mappings: [[0, p.content.length, 0, p.content.length, 0]] };
  },
});
