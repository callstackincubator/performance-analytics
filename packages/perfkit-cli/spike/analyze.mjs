// Test harness: node analyze.mjs lab-raw.jsonl  -> interval, latency, clock offset, monotonicity, CPU delta stats
import fs from 'node:fs';
const rows = fs.readFileSync(process.argv[2], 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const q = (a, p) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };
const f = (x) => x.toFixed(2);
const sum = (a) => `n=${a.length} mean=${f(a.reduce((x, y) => x + y, 0) / a.length)} p50=${f(q(a, .5))} p95=${f(q(a, .95))} max=${f(Math.max(...a))}`;
// pings: {t0,t1,th} device mono ms, host epoch ms
const pings = rows.flatMap((r) => r.pings ?? []).map((p) => ({ ...p, rtt: p.t1 - p.t0, off: p.th - (p.t0 + p.t1) / 2 }));
console.log('pings', pings.length, 'rtt', sum(pings.map((p) => p.rtt)));
// min-RTT filtered offset per window of 10 pings
const W = 10, wins = [];
for (let i = 0; i + W <= pings.length; i += W) { const w = pings.slice(i, i + W); wins.push(w.reduce((a, b) => (b.rtt < a.rtt ? b : a))); }
const offs = wins.map((w) => w.off);
const mean = offs.reduce((a, b) => a + b, 0) / offs.length;
const sd = Math.sqrt(offs.reduce((a, b) => a + (b - mean) ** 2, 0) / offs.length);
console.log(`min-RTT window offsets: n=${offs.length} mean=${f(mean)}ms sd=${f(sd)}ms range=${f(Math.min(...offs))}..${f(Math.max(...offs))}`);
console.log(`worst-case asymmetry bound (minRTT/2) median window: ${f(q(wins.map((w) => w.rtt / 2), .5))}ms`);
// drift: linear fit offset vs device time
if (wins.length > 3) { const xs = wins.map((w) => w.t0), n = xs.length, mx = xs.reduce((a, b) => a + b) / n, my = mean;
  const slope = xs.reduce((a, x, i) => a + (x - mx) * (offs[i] - my), 0) / xs.reduce((a, x) => a + (x - mx) ** 2, 0);
  console.log(`drift ${f(slope * 1000 * 60)} ms/min`); }
// samples
const gm = mean; // global offset
const smp = []; for (const r of rows) for (const s of r.samples ?? []) smp.push({ ...s, recv: r.recv, bytes: r.bytes, n: r.samples.length });
smp.sort((a, b) => a.tm - b.tm);
const d = smp.slice(1).map((s, i) => s.tm - smp[i].tm);
console.log('sample interval ms', sum(d), 'samples', smp.length);
const lat = smp.map((s) => s.recv - (s.tm + gm));
console.log('delivery latency ms (sample->host recv, offset-corrected)', sum(lat));
const bl = rows.filter((r) => r.samples?.length).map((r) => r.recv - (r.samples.at(-1).tm + gm));
console.log('newest-sample-in-batch latency', sum(bl), 'batch size', sum(rows.filter((r) => r.samples?.length).map((r) => r.samples.length)));
const gaps = rows.filter((r) => r.samples?.length).map((r) => r.recv); const gd = gaps.slice(1).map((v, i) => v - gaps[i]);
console.log('batch arrival gap ms', sum(gd));
console.log('bytes/batch', sum(rows.map((r) => r.bytes)));
// monotonic stamps + cumulative CPU / memory
const seqs = smp.map((s) => s.seq); console.log('seq gaps', seqs.slice(1).filter((v, i) => v !== seqs[i] + 1).length, 'tm non-monotonic', d.filter((v) => v <= 0).length);
const cpu = smp.filter((s) => s.cpuMs != null); const cd = cpu.slice(1).map((s, i) => s.cpuMs - cpu[i].cpuMs);
console.log('cpuMs cumulative: decreases', cd.filter((v) => v < 0).length, 'total', f((cpu.at(-1)?.cpuMs ?? 0) - (cpu[0]?.cpuMs ?? 0)), 'ms over', f(((cpu.at(-1)?.tm ?? 0) - (cpu[0]?.tm ?? 0)) / 1000), 's');
const mem = smp.filter((s) => s.memBytes != null).map((s) => s.memBytes / 1048576); if (mem.length) console.log('memBytes MiB', sum(mem));
// windows: gaps in batch arrival longer than 1 s are held windows
const arr = rows.filter((r) => r.samples?.length); const held = arr.filter((r) => r.samples.length > 12).map((r) => r.samples.length);
console.log('big batches (held windows flushed)', held.length, held.join(','));
console.log('clock best-of-10 reports', rows.filter((r) => r.clock).length);
