import { createServer, type Server } from 'node:http'
import { randomBytes, randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { AudioFrameMetadata } from '../../shared/contracts'

/** Only the paired extension can deliver audio; no capture exists before session consent. */
export class BrowserTabBridge {
  private server?: Server
  private opening?: Promise<string>
  private idleTimer?: ReturnType<typeof setInterval>
  private lastPacket = 0
  private token = randomBytes(32).toString('hex')
  private tickets = new Map<string, number>()
  constructor(private assetRoot = existsSync(join(process.resourcesPath ?? '', 'tab-capture'))
    ? join(process.resourcesPath, 'tab-capture') : resolve('resources/tab-capture')) {}
  async pairingUrl(): Promise<string> {
    const connection = new URL(await this.connection())
    for (const [ticket, expires] of this.tickets) if (expires < Date.now()) this.tickets.delete(ticket)
    if (this.tickets.size >= 16) this.tickets.delete(this.tickets.keys().next().value!)
    const ticket = randomBytes(32).toString('hex')
    this.tickets.set(ticket, Date.now() + 5 * 60_000)
    return `${connection.origin}/start#${ticket}`
  }
  private sink?: { id: string; epoch: number; sequence: number; nextSample?: number; busy?: boolean;
    frame: (pcm: Uint8Array, timing: AudioFrameMetadata) => void | Promise<void>; notice: (message: string) => void }
  connection(): Promise<string> {
    return this.opening ??= new Promise((resolve, reject) => {
      this.server = createServer((req, res) => { void (async () => {
        const address = this.server!.address()
        const ownOrigin = address && typeof address !== 'string' ? `http://127.0.0.1:${address.port}` : ''
        const origin = req.headers.origin ?? ''
        // Privileged extension fetches can omit Origin. Ordinary websites cannot
        // send the secret Authorization header without an origin-bearing preflight.
        if (req.headers.host !== ownOrigin.slice(7) || origin && origin !== ownOrigin && !/^chrome-extension:\/\/[a-p]{32}$/.test(origin)) { res.writeHead(403).end(); return }
        if (origin) res.setHeader('Access-Control-Allow-Origin', origin)
        res.setHeader('Vary', 'Origin')
        res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Session, X-Sequence')
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
        res.setHeader('Cache-Control', 'no-store')
        res.setHeader('Referrer-Policy', 'no-referrer')
        res.setHeader('X-Content-Type-Options', 'nosniff')
        res.setHeader('X-Frame-Options', 'DENY')
        if (req.method === 'OPTIONS') { res.writeHead(204).end(); return }
        const assets: Record<string, [string, string]> = {
          '/start': ['index.html', 'text/html; charset=utf-8'], '/capture.js': ['capture.js', 'text/javascript'],
          '/capture.css': ['capture.css', 'text/css'], '/pcm-worklet.js': ['pcm-worklet.js', 'text/javascript']
        }
        if (req.method === 'GET' && req.url && assets[req.url]) {
          const [file, type] = assets[req.url]
          res.setHeader('Content-Type', type)
          res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; media-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
          res.end(readFileSync(join(this.assetRoot, file))); return
        }
        if (req.url === '/pair' && req.method === 'POST') {
          const ticket = req.headers.authorization?.replace(/^Pair /, '') ?? ''
          const expires = this.tickets.get(ticket)
          this.tickets.delete(ticket)
          if (!expires || expires < Date.now()) { res.writeHead(403).end(); return }
          res.setHeader('Content-Type', 'application/json')
          res.end(JSON.stringify({ token: this.token })); return
        }
        if (req.headers.authorization !== 'Bearer ' + this.token) { res.writeHead(403).end(); return }
        const sink = this.sink
        if (req.url === '/claim' && req.method === 'POST') {
          if (!sink) { res.writeHead(409).end(); return }
          // Selecting another tab revokes the previous browser page's stream.
          sink.id = randomUUID()
          res.setHeader('Content-Type', 'application/json')
          res.end(JSON.stringify({ session: sink.id, sequence: sink.sequence })); return
        }
        if (req.url === '/status' && req.method === 'GET') {
          res.setHeader('Content-Type', 'application/json')
          res.end(JSON.stringify({ recording: !!sink, session: sink?.id, sequence: sink?.sequence })); return
        }
        if (req.url !== '/audio' || req.method !== 'POST' || !sink || req.headers['x-session'] !== sink.id) { res.writeHead(409).end(); return }
        const sequence = Number(req.headers['x-sequence'])
        if (sink.busy || !Number.isSafeInteger(sequence) || sequence !== sink.sequence) { res.writeHead(409).end(); return }
        const chunks: Buffer[] = []; let size = 0
        for await (const chunk of req) {
          size += chunk.length
          if (size > 3200) { res.writeHead(413).end(); req.destroy(); return }
          chunks.push(chunk)
        }
        if (this.sink !== sink || req.headers['x-session'] !== sink.id || size !== 3200 || sequence !== sink.sequence) { res.writeHead(409).end(); return }
        const pcm = Buffer.concat(chunks)
        // Preserve real gaps and never move backwards when a packet is delayed.
        const measured = Math.max(0, Math.round((performance.now() - sink.epoch - 100) * 16))
        const startSample = sink.nextSample === undefined ? measured : Math.max(sink.nextSample, measured - 1600)
        this.lastPacket = performance.now()
        sink.sequence++; sink.nextSample = startSample + 1600
        sink.busy = true
        try { await sink.frame(pcm, { sequence, startSample, sampleCount: 1600,
          captureTimeMs: sink.epoch + startSample / 16, captureErrorMs: 100, captureKind: 'render-estimate' }) }
        finally { sink.busy = false }
        res.writeHead(204).end()
      })().catch(() => { if (!res.headersSent) res.writeHead(500); res.end() }) })
      this.server.requestTimeout = 3000
      this.server.headersTimeout = 3000
      this.server.maxConnections = 8
      this.server.once('error', reject)
      this.server.listen(0, '127.0.0.1', () => {
        const address = this.server!.address()
        if (!address || typeof address === 'string') { reject(new Error('Tab connection unavailable.')); return }
        this.server!.unref()
        resolve(`http://127.0.0.1:${address.port}/#${this.token}`)
      })
    })
  }
  start(epoch: number, frame: (pcm: Uint8Array, timing: AudioFrameMetadata) => void | Promise<void>, notice: (message: string) => void): () => void {
    if (this.sink) throw new Error('Browser tab capture is already active.')
    const sink = { id: randomUUID(), epoch, sequence: 0, frame, notice }
    this.sink = sink
    this.lastPacket = performance.now()
    let waiting = true
    this.idleTimer = setInterval(() => {
      const quiet = performance.now() - this.lastPacket > 2000
      if (quiet && !waiting) notice('Tab audio disconnected. Return to the Vinxa browser page and choose your tab again.')
      waiting = quiet
    }, 500)
    this.idleTimer.unref()
    notice('Waiting for your browser tab. Open the browser from Vinxa, choose a tab and enable Share tab audio.')
    return () => { if (this.sink === sink) { this.sink = undefined; clearInterval(this.idleTimer) } }
  }
  close(): void { clearInterval(this.idleTimer); this.tickets.clear(); this.sink = undefined; this.server?.close(); this.server?.closeAllConnections(); this.server = undefined; this.opening = undefined; this.token = randomBytes(32).toString('hex') }
}
export const browserTab = new BrowserTabBridge()
