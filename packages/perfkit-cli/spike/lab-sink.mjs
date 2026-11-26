// Test harness (NOT the CLI sink; that is ticket 2.2). Implements the SDK lab protocol:
//   POST /lab/samples  (JSON batch, no gzip)   POST /lab/ping -> {th, hold?}
// Control: GET /lab/hold?ms=5000 arms a one-shot measurement window, delivered in the next ping reply.
// Usage: node lab-sink.mjs [port] [outfile.jsonl]
import http from 'node:http';
import zlib from 'node:zlib';
import fs from 'node:fs';
const port = Number(process.argv[2] ?? 7777);
const out = fs.createWriteStream(process.argv[3] ?? 'lab-raw.jsonl');
const hostNow = () => performance.timeOrigin + performance.now(); // epoch ms, sub-ms
let pendingHold = 0; // one-shot, consumed by the next ping reply
const stats = { batches: 0, samples: 0 };

http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const recv = hostNow();
    let body = Buffer.concat(chunks);
    if (req.headers['content-encoding'] === 'gzip') body = zlib.gunzipSync(body);
    if (req.url.startsWith('/lab/ping')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      const reply = { th: hostNow() }; // host stamp taken as close to send as possible
      if (pendingHold) { reply.hold = pendingHold; pendingHold = 0; }
      return res.end(JSON.stringify(reply));
    }
    if (req.url.startsWith('/lab/samples')) {
      stats.batches++;
      const j = JSON.parse(body.toString());
      stats.samples += j.samples?.length ?? 0;
      out.write(JSON.stringify({ recv, bytes: body.length, ...j }) + '\n');
      res.writeHead(204);
      return res.end();
    }
    if (req.url.startsWith('/lab/hold')) { pendingHold = Number(new URL(req.url, 'http://x').searchParams.get('ms') ?? 0); res.writeHead(200); return res.end(String(pendingHold)); }
    if (req.url.startsWith('/lab/stats')) { res.writeHead(200); return res.end(JSON.stringify(stats)); }
    res.writeHead(404); res.end();
  });
}).listen(port, '0.0.0.0', () => console.log(`lab sink on :${port}`));
setInterval(() => console.log(JSON.stringify(stats)), 5000);
