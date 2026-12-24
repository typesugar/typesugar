// Minimal JSON-RPC server over stdio with Content-Length framing, used by the probe mappers.
export function serve(handlers) {
  let buf = Buffer.alloc(0), queue = Promise.resolve();
  process.stdin.on("data", (d) => { queue = queue.then(() => feed(d)); });
  const feed = async (d) => {
    buf = Buffer.concat([buf, d]);
    for (;;) {
      const h = buf.indexOf("\r\n\r\n");
      if (h < 0) return;
      const len = Number(/Content-Length: *(\d+)/i.exec(buf.subarray(0, h).toString())[1]);
      if (buf.length < h + 4 + len) return;
      const msg = JSON.parse(buf.subarray(h + 4, h + 4 + len).toString("utf8"));
      buf = buf.subarray(h + 4 + len);
      let out;
      try { out = { jsonrpc: "2.0", id: msg.id, result: (await handlers[msg.method]?.(msg.params)) ?? null }; }
      catch (e) { out = { jsonrpc: "2.0", id: msg.id, error: { code: -32603, message: String(e?.stack ?? e) } }; }
      if (msg.id === undefined) continue;
      const body = Buffer.from(JSON.stringify(out));
      process.stdout.write(`Content-Length: ${body.length}\r\n\r\n`);
      process.stdout.write(body);
    }
  };
  process.stdin.on("end", () => process.exit(0));
}
