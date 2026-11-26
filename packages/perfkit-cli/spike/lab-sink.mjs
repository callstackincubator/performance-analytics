// SPIKE 0.2 (throwaway): host sink + clock-ping endpoint. Usage: node lab-sink.mjs [port] [outfile.jsonl]
import http from 'node:http';
import zlib from 'node:zlib';
import fs from 'node:fs';
const port = Number(process.argv[2] ?? 7777);
const out = fs.createWriteStream(process.argv[3] ?? 'lab-raw.jsonl');
const hostNow = () => performance.timeOrigin + performance.now(); // epoch ms, sub-ms
const cfg = {}; // pushed to the device in every ping reply: /lab/set?batch=100&base=http://x:7777
const stats = { batches: 0, samples: 0, sessions: 0 };

http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const recv = hostNow();
    let body = Buffer.concat(chunks);
    if (req.headers['content-encoding'] === 'gzip') body = zlib.gunzipSync(body);
    if (req.url.startsWith('/lab/ping')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ th: hostNow(), ...cfg })); // host stamp taken as close to send as possible
    }
    if (req.url.startsWith('/lab/samples')) {
      stats.batches++;
      const j = JSON.parse(body.toString());
      stats.samples += j.samples?.length ?? 0;
      out.write(JSON.stringify({ recv, bytes: body.length, ...j }) + '\n');
      res.writeHead(204);
      return res.end();
    }
    if (req.url.startsWith('/api/v1/sessions')) { // what the stock SDK POSTs
      stats.sessions++;
      const j = JSON.parse(body.toString());
      console.log(`[stock] POST sessions bytes=${body.length} samples=${j.samples?.length}`);
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end('{"ok":true}');
    }
    if (req.url.startsWith('/lab/set')) { const u = new URL(req.url, 'http://x'); for (const [k, v] of u.searchParams) cfg[k] = k === 'batch' ? Number(v) : v; res.writeHead(200); return res.end(JSON.stringify(cfg)); }
    if (req.url.startsWith('/lab/stats')) { res.writeHead(200); return res.end(JSON.stringify(stats)); }
    res.writeHead(404); res.end();
  });
}).listen(port, '0.0.0.0', () => console.log(`lab sink on :${port}`));
setInterval(() => console.log(JSON.stringify(stats)), 5000);
