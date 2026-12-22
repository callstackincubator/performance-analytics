import { writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'

const samples = []
const events = []
const requests = []
const pings = []
let pending
let ack
let drain
let id = 0

async function waitFor(ready) {
  const start = performance.now()
  while (!ready()) {
    const elapsed = performance.now() - start
    if (elapsed > 12000) throw new Error('SDK response timed out')
    await delay(10)
  }
}

async function command(cmd) {
  await waitFor(() => pending != null)
  id += 1
  const body = JSON.stringify({ cmd, id, maxMs: 15000 })
  pending.end(body)
  pending = undefined
  await waitFor(() => ack === id)
  if (cmd === 'close') await waitFor(() => drain === id)
}

async function idle(ms) {
  await command('open')
  await delay(120)
  const start = performance.now()
  await delay(ms)
  const end = performance.now()
  const firstPing = pings.length
  await command('close')

  // Place the host's end time on the device clock using a ping from this drain.
  const burst = pings.slice(firstPing)
  burst.sort((a, b) => (a.t1 - a.t0) - (b.t1 - b.t0))
  const best = burst[0]
  const midpoint = (best.t0 + best.t1) / 2
  const offset = midpoint - (best.th - performance.timeOrigin)
  const endOnDevice = end + offset
  await waitFor(() => samples.at(-1)?.tm >= endOnDevice)

  const index = samples.findIndex(s => s.tm >= endOnDevice)
  const last = samples[index]
  const previous = samples[index - 1]
  const first = samples.findLast(s => s.tm <= start + offset)
  const after = requests.filter(t => t >= end && t + offset < last.tm)
  const within = requests.filter(t => t >= start && t < end)
  console.log({
    idleMs: ms,
    postsDuringWindow: within.length,
    postsBetweenCloseAndFinalSample: after.length,
    finalSampleDelayMs: last.tm - endOnDevice,
    finalIntervalCpuMs: last.cpuMs - previous.cpuMs,
    totalCpuMs: last.cpuMs - first.cpuMs,
  })
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1')
  const path = url.pathname
  if (path === '/lab/control') {
    const token = url.searchParams.get('ack')
    ack = Number(token)
    pending = res
    res.setHeader('Content-Type', 'application/json')
    return
  }
  if (path === '/ready') {
    await waitFor(() => samples.length > 0)
    for (const ms of [500, 1010, 2030]) await idle(ms)
    await command('open')
    res.end('go')
    return
  }
  if (path === '/finish') {
    await command('close')
    const route = events.find(e => e.name === 'app.navigation.route-change')
    const visible = events.find(e => e.name === 'visible')
    const elapsed = Number(req.headers['x-elapsed-ms'])
    console.log({
      drainConfirmed: drain === id,
      sent: 2001,
      received: events.length,
      routeReceived: route !== undefined,
      elapsedSinceRouteMs: elapsed,
      measureDurationMs: visible?.dur,
    })
    res.end('done')
    res.on('finish', () => server.close())
    res.on('finish', () => server.closeAllConnections())
    return
  }
  requests.push(performance.now())
  if (path === '/lab/ping') {
    const th = performance.timeOrigin + performance.now()
    const reply = JSON.stringify({ th })
    res.setHeader('Content-Type', 'application/json')
    res.end(reply)
    return
  }
  if (path === '/lab/samples') {
    let body = ''
    req.setEncoding('utf8')
    for await (const chunk of req) body += chunk
    const batch = JSON.parse(body)
    samples.push(...batch.samples)
    pings.push(...batch.pings)
    if (batch.events) events.push(...batch.events)
    if (batch.drain) drain = batch.drain
    res.writeHead(204)
    res.end()
    return
  }
  res.writeHead(404)
  res.end()
})

server.listen(0, '127.0.0.1', () => {
  const address = server.address()
  const port = String(address.port)
  writeFileSync('port', port)
})
