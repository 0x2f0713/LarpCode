// Tailscale egress support. LarpCode talks to an already-authenticated userspace
// tailscaled through its LocalAPI Unix socket: status is read over HTTP,
// per-target connections are opened with the LocalAPI `ts-dial` upgrade, and
// exit-node changes use the `tailscale --socket=... set --exit-node=...` CLI.
// A loopback HTTP CONNECT bridge exposes those per-request tunnels to the
// shared egress router. The shared tailscaled daemon is never started/stopped
// or reconfigured beyond selecting an exit node.

import { execFile } from "node:child_process"
import { request as httpRequest } from "node:http"
import {
  createConnection as netConnect,
  createServer,
  type Server,
  type Socket,
} from "node:net"
import { connect as tlsConnect } from "node:tls"
import { burnIp, isBurnedIp } from "@opencode/util/larpcode-egress-history"
import {
  markIpBurned,
  sleep,
  writeDiag,
} from "@opencode/util/larpcode-egress-state"
import * as LarpcodeSettings from "@opencode/util/larpcode-settings"

export type TailscaleExitNode = {
  readonly hostName: string
  readonly ip: string
  readonly ips: string[]
  readonly online: boolean
  readonly selected: boolean
}

export type TailscaleStatus = {
  readonly backendState: string
  readonly selectedExitNode?: string
  readonly exitNodes: TailscaleExitNode[]
}

export type TailscaleTunnel = {
  readonly owner: string
  readonly socketPath: string
  readonly httpUrl: string
  readonly httpPort: number
  readonly exitNode: string
  readonly exitIp: string
}

export type TailscaleSetupResult =
  | { ok: true; tunnel: TailscaleTunnel }
  | { ok: false; step: string; error: string; logTail?: string[] }

export type TailscaleProbeResult =
  | { ok: true; ip: string }
  | { ok: false; error: string }

export type TailscaleRotationOutcome =
  | {
      status: "rotated"
      ip_before: string | null
      ip_after: string
      exitNode: string
      steps: string[]
    }
  | {
      status: "failed"
      step: string
      error: string
      ip_before: string | null
      ip_after: null
      steps: string[]
      exhausted?: boolean
      exitNodes?: string[]
      ips?: string[]
    }

type RawRecord = Record<string, unknown>

function isRecord(value: unknown): value is RawRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is string => typeof item === "string" && item.length > 0)
}

function isIpv4(value: string): boolean {
  if (!/^(?:\d{1,3}\.){3}\d{1,3}$/.test(value)) return false
  return value.split(".").every((part) => {
    const number = Number(part)
    return Number.isInteger(number) && number >= 0 && number <= 255
  })
}

export function parseTailscaleStatus(raw: unknown): TailscaleStatus {
  if (!isRecord(raw) || typeof raw.BackendState !== "string" || !isRecord(raw.Peer)) {
    throw new Error("invalid Tailscale status")
  }
  const exitNodeStatus = isRecord(raw.ExitNodeStatus) ? raw.ExitNodeStatus : undefined
  const selectedId =
    exitNodeStatus && typeof exitNodeStatus.ID === "string" && exitNodeStatus.ID ? exitNodeStatus.ID : undefined
  const selectedHost =
    exitNodeStatus && typeof exitNodeStatus.HostName === "string" && exitNodeStatus.HostName
      ? exitNodeStatus.HostName
      : undefined
  const exitNodes: TailscaleExitNode[] = []
  for (const value of Object.values(raw.Peer)) {
    if (!isRecord(value)) continue
    if (value.ExitNodeOption !== true) continue
    const hostName =
      typeof value.HostName === "string" && value.HostName.trim()
        ? value.HostName.trim()
        : typeof value.DNSName === "string" && value.DNSName.trim()
          ? value.DNSName.trim().replace(/\.$/, "").split(".")[0]!
          : typeof value.ID === "string"
            ? value.ID
            : ""
    if (!hostName) continue
    const ips = stringList(value.TailscaleIPs)
    const ip = ips.find(isIpv4) ?? ips[0] ?? ""
    const selected =
      value.ExitNode === true ||
      (selectedId !== undefined && value.ID === selectedId) ||
      (selectedHost !== undefined && hostName === selectedHost)
    exitNodes.push({
      hostName,
      ip,
      ips,
      online: value.Online === true,
      selected,
    })
  }
  const selected = exitNodes.find((node) => node.selected)
  return {
    backendState: raw.BackendState,
    ...(selected ? { selectedExitNode: selected.hostName } : selectedHost ? { selectedExitNode: selectedHost } : {}),
    exitNodes,
  }
}

export function tailscaleCliArgs(socketPath: string, hostName: string): string[] {
  return [`--socket=${socketPath}`, "set", `--exit-node=${hostName}`]
}

export function getTailscaleStatus(socketPath: string, timeoutMs = 10_000): Promise<TailscaleStatus> {
  return new Promise((resolve, reject) => {
    let settled = false
    const finish = (error: unknown, value?: TailscaleStatus) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (error) reject(error instanceof Error ? error : new Error(String(error)))
      else resolve(value!)
    }
    const timer = setTimeout(() => {
      req.destroy(new Error(`Tailscale LocalAPI status timed out after ${timeoutMs}ms`))
    }, timeoutMs)
    const req = httpRequest(
      {
        socketPath,
        path: "/localapi/v0/status",
        method: "GET",
        headers: { Host: "local-tailscaled.sock" },
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on("data", (chunk: Buffer | string) => {
          chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk)
        })
        res.on("error", (error) => finish(new Error(`Tailscale LocalAPI status failed: ${errorMessage(error)}`)))
        res.on("end", () => {
          const body = Buffer.concat(chunks).toString("utf8")
          if (res.statusCode !== 200) {
            finish(new Error(`Tailscale LocalAPI status failed: HTTP ${res.statusCode ?? 0}`))
            return
          }
          try {
            finish(undefined, parseTailscaleStatus(JSON.parse(body)))
          } catch (error) {
            finish(
              new Error(
                `Tailscale LocalAPI status failed: ${
                  error instanceof Error && error.message === "invalid Tailscale status"
                    ? "invalid Tailscale status"
                    : errorMessage(error)
                }`,
              ),
            )
          }
        })
      },
    )
    req.on("error", (error) => finish(new Error(`Tailscale LocalAPI status failed: ${errorMessage(error)}`)))
    req.end()
  })
}

export function setTailscaleExitNode(socketPath: string, hostName: string): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(
      "tailscale",
      tailscaleCliArgs(socketPath, hostName),
      { timeout: 15_000, windowsHide: true },
      (error, _stdout, stderr) => {
        if (!error) {
          resolve()
          return
        }
        const detail = String(stderr ?? "").trim() || error.message
        reject(new Error(`tailscale set --exit-node failed: ${detail}`))
      },
    )
  })
}

const MAX_HEAD_BYTES = 64 * 1024

export function dialThroughLocalApi(
  socketPath: string,
  host: string,
  port: number,
  timeoutMs = 10_000,
): Promise<{ socket: Socket; rest: Buffer }> {
  return new Promise((resolve, reject) => {
    if (!socketPath) {
      reject(new Error("LocalAPI dial failed: missing socket path"))
      return
    }
    if (!host || /[\r\n\0]/.test(host)) {
      reject(new Error("LocalAPI dial failed: invalid host"))
      return
    }
    if (!Number.isInteger(port) || port <= 0 || port > 65_535) {
      reject(new Error("LocalAPI dial failed: invalid port"))
      return
    }
    const socket = netConnect({ path: socketPath })
    let buffer: Buffer = Buffer.alloc(0)
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const cleanup = () => {
      if (timer !== undefined) clearTimeout(timer)
      socket.removeListener("data", onData)
      socket.removeListener("error", onError)
      socket.removeListener("close", onClose)
    }
    const fail = (detail: string) => {
      if (settled) return
      settled = true
      cleanup()
      socket.destroy()
      reject(new Error(`LocalAPI dial failed: ${detail}`))
    }
    const onData = (chunk: Buffer) => {
      buffer = buffer.length === 0 ? chunk : Buffer.concat([buffer, chunk])
      const index = buffer.indexOf("\r\n\r\n")
      if (index === -1) {
        if (buffer.length > MAX_HEAD_BYTES) fail("response headers too large")
        return
      }
      const head = buffer.subarray(0, index).toString("latin1")
      const lines = head.split("\r\n")
      const statusMatch = /^HTTP\/\d(?:\.\d)?\s+(\d{3})\b/.exec(lines[0] ?? "")
      const status = statusMatch ? Number(statusMatch[1]) : 0
      if (status !== 101) {
        fail(`HTTP ${status || "invalid response"}`)
        return
      }
      const headers = new Map<string, string>()
      for (const line of lines.slice(1)) {
        const colon = line.indexOf(":")
        if (colon <= 0) continue
        headers.set(line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim().toLowerCase())
      }
      if (!headers.get("upgrade")?.includes("ts-dial")) {
        fail("missing ts-dial upgrade response")
        return
      }
      const rest = buffer.subarray(index + 4)
      settled = true
      cleanup()
      socket.setTimeout(0)
      socket.pause()
      resolve({ socket, rest })
    }
    const onError = (error: Error) => fail(error.message)
    const onClose = () => fail("connection closed before upgrade")
    timer = setTimeout(() => fail(`timed out after ${timeoutMs}ms`), timeoutMs)
    socket.once("connect", () => {
      const request = [
        "POST /localapi/v0/dial HTTP/1.1",
        "Host: local-tailscaled.sock",
        "Upgrade: ts-dial",
        "Connection: upgrade",
        "Dial-Network: tcp",
        `Dial-Host: ${host}`,
        `Dial-Port: ${port}`,
        "",
        "",
      ].join("\r\n")
      socket.write(request)
    })
    socket.on("data", onData)
    socket.once("error", onError)
    socket.once("close", onClose)
  })
}

export function parseCloudflareTrace(body: string): { ip?: string; colo?: string; loc?: string } {
  const result: { ip?: string; colo?: string; loc?: string } = {}
  for (const line of body.split(/\r?\n/)) {
    const colon = line.indexOf("=")
    if (colon <= 0) continue
    const key = line.slice(0, colon).trim()
    const value = line.slice(colon + 1).trim()
    if (!value) continue
    if (key === "ip" || key === "colo" || key === "loc") result[key] = value
  }
  return result
}

function decodeChunked(body: string): string {
  let out = ""
  let index = 0
  while (index < body.length) {
    const lineEnd = body.indexOf("\r\n", index)
    if (lineEnd === -1) break
    const sizeText = body.slice(index, lineEnd).split(";")[0]!.trim()
    const size = Number.parseInt(sizeText, 16)
    if (!Number.isFinite(size) || size < 0) return out || body
    index = lineEnd + 2
    if (size === 0) break
    out += body.slice(index, index + size)
    index += size
    if (body.slice(index, index + 2) === "\r\n") index += 2
  }
  return out
}

function parseHttpResponse(
  raw: string,
): { status: number; headers: Record<string, string>; body: string } | undefined {
  const split = raw.indexOf("\r\n\r\n")
  if (split === -1) return undefined
  const lines = raw.slice(0, split).split("\r\n")
  const match = /^HTTP\/\S+\s+(\d{3})\b/.exec(lines[0] ?? "")
  if (!match) return undefined
  const headers: Record<string, string> = {}
  for (const line of lines.slice(1)) {
    const colon = line.indexOf(":")
    if (colon <= 0) continue
    headers[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim()
  }
  let body = raw.slice(split + 4)
  if ((headers["transfer-encoding"] ?? "").toLowerCase().includes("chunked")) {
    body = decodeChunked(body)
  }
  return { status: Number(match[1]), headers, body }
}

export function probeTailscaleExit(socketPath: string, timeoutMs = 15_000): Promise<TailscaleProbeResult> {
  return new Promise((resolve) => {
    let settled = false
    let rawSocket: Socket | undefined
    let tlsSocket: ReturnType<typeof tlsConnect> | undefined
    const finish = (result: TailscaleProbeResult) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try {
        tlsSocket?.destroy()
      } catch {
        /* ignore */
      }
      try {
        rawSocket?.destroy()
      } catch {
        /* ignore */
      }
      resolve(result)
    }
    const timer = setTimeout(() => finish({ ok: false, error: "Tailscale exit probe timed out" }), timeoutMs)
    void (async () => {
      try {
        const dialed = await dialThroughLocalApi(
          socketPath,
          "www.cloudflare.com",
          443,
          Math.max(500, Math.min(timeoutMs, 10_000)),
        )
        rawSocket = dialed.socket
        if (dialed.rest.length > 0) rawSocket.unshift(dialed.rest)
        rawSocket.resume()
      } catch (error) {
        finish({ ok: false, error: errorMessage(error) })
        return
      }
      if (settled) return
      const tls = tlsConnect({ socket: rawSocket, servername: "www.cloudflare.com", ALPNProtocols: ["http/1.1"] })
      tlsSocket = tls
      let raw = ""
      tls.once("secureConnect", () => {
        tls.write(
          "GET /cdn-cgi/trace HTTP/1.1\r\n" +
            "Host: www.cloudflare.com\r\n" +
            "User-Agent: LarpCode-tailscale-probe\r\n" +
            "Accept: text/plain\r\n" +
            "Connection: close\r\n\r\n",
        )
      })
      tls.on("data", (chunk: Buffer) => {
        raw += chunk.toString("utf8")
      })
      tls.once("end", () => {
        const response = parseHttpResponse(raw)
        if (!response) {
          finish({ ok: false, error: "Tailscale exit probe returned no HTTP response" })
          return
        }
        if (response.status !== 200) {
          finish({ ok: false, error: `Tailscale exit probe returned HTTP ${response.status}` })
          return
        }
        const trace = parseCloudflareTrace(response.body)
        if (!trace.ip) {
          finish({ ok: false, error: "Tailscale exit probe returned no IP" })
          return
        }
        finish({ ok: true, ip: trace.ip })
      })
      tls.once("error", (error: Error) => finish({ ok: false, error: error.message }))
      tls.once("close", () => {
        if (!settled) finish({ ok: false, error: "Tailscale exit probe connection closed" })
      })
    })()
  })
}

// --- Loopback HTTP CONNECT -> LocalAPI ts-dial bridge ----------------------

export type TailscaleBridge = {
  readonly owner: string
  readonly socketPath: string
  readonly port: number
  readonly url: string
  readonly server: Server
  readonly streams: Set<Socket>
  close(): Promise<void>
  dropTunnels(): void
}

const bridges = new Map<string, TailscaleBridge>()

async function closeBridge(owner: string): Promise<void> {
  const bridge = bridges.get(owner)
  if (!bridge) return
  bridges.delete(owner)
  await bridge.close()
}

function readHttpHead(socket: Socket): Promise<{ head: string; rest: Buffer } | undefined> {
  return new Promise((resolve) => {
    let buffer: Buffer = Buffer.alloc(0)
    let settled = false
    const finish = (value: { head: string; rest: Buffer } | undefined) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      socket.removeListener("data", onData)
      socket.removeListener("end", onEnd)
      socket.removeListener("error", onEnd)
      socket.removeListener("close", onEnd)
      if (value) socket.pause()
      resolve(value)
    }
    const onData = (chunk: Buffer) => {
      buffer = buffer.length === 0 ? chunk : Buffer.concat([buffer, chunk])
      const crlf = buffer.indexOf("\r\n\r\n")
      const lf = crlf === -1 ? buffer.indexOf("\n\n") : -1
      if (crlf !== -1) {
        finish({ head: buffer.subarray(0, crlf).toString("latin1"), rest: buffer.subarray(crlf + 4) })
        return
      }
      if (lf !== -1) {
        finish({ head: buffer.subarray(0, lf).toString("latin1"), rest: buffer.subarray(lf + 2) })
        return
      }
      if (buffer.length > MAX_HEAD_BYTES) {
        socket.destroy()
        finish(undefined)
      }
    }
    const onEnd = () => finish(undefined)
    const timer = setTimeout(() => {
      socket.destroy()
      finish(undefined)
    }, 10_000)
    socket.on("data", onData)
    socket.once("end", onEnd)
    socket.once("error", onEnd)
    socket.once("close", onEnd)
  })
}

function parseConnectTarget(authority: string): { host: string; port: number } | undefined {
  const colon = authority.lastIndexOf(":")
  if (colon <= 0) return undefined
  const hostPart = authority.slice(0, colon)
  const portText = authority.slice(colon + 1)
  if (!/^\d+$/.test(portText)) return undefined
  const port = Number(portText)
  if (!Number.isInteger(port) || port <= 0 || port > 65_535) return undefined
  const host = hostPart.startsWith("[") && hostPart.endsWith("]") ? hostPart.slice(1, -1) : hostPart
  if (!host || /[\r\n\0]/.test(host)) return undefined
  return { host, port }
}

async function handleBridgeClient(client: Socket, bridge: TailscaleBridge): Promise<void> {
  const request = await readHttpHead(client)
  if (!request) {
    client.destroy()
    return
  }
  const firstLine = request.head.split(/\r?\n/, 1)[0] ?? ""
  const parts = firstLine.trim().split(/\s+/)
  if (parts[0] !== "CONNECT") {
    client.end("HTTP/1.1 501 Not Implemented\r\nContent-Length: 0\r\n\r\n")
    return
  }
  const target = parts[1] ? parseConnectTarget(parts[1]) : undefined
  if (!target) {
    client.end("HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\n\r\n")
    return
  }
  let upstream: Socket
  let upstreamRest: Buffer = Buffer.alloc(0)
  try {
    const dialed = await dialThroughLocalApi(bridge.socketPath, target.host, target.port, 15_000)
    upstream = dialed.socket
    upstreamRest = dialed.rest
  } catch {
    client.end("HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n")
    return
  }
  if (client.destroyed) {
    upstream.destroy()
    return
  }

  bridge.streams.add(client)
  bridge.streams.add(upstream)
  const cleanup = () => {
    bridge.streams.delete(client)
    bridge.streams.delete(upstream)
  }
  const abort = () => {
    client.destroy()
    upstream.destroy()
    cleanup()
  }
  client.once("error", abort)
  upstream.once("error", abort)
  client.once("close", () => {
    upstream.destroy()
    cleanup()
  })
  upstream.once("close", () => {
    client.destroy()
    cleanup()
  })

  try {
    client.write("HTTP/1.1 200 Connection Established\r\n\r\n")
  } catch {
    abort()
    return
  }
  if (upstreamRest.length > 0) client.write(upstreamRest)
  if (request.rest.length > 0) upstream.write(request.rest)
  client.pipe(upstream)
  upstream.pipe(client)
}

export async function startTailscaleBridge(owner: string, socketPath: string): Promise<TailscaleBridge> {
  await closeBridge(owner)
  const streams = new Set<Socket>()
  const server = createServer((client) => {
    void handleBridgeClient(client, bridge)
  })
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      server.removeListener("error", reject)
      resolve()
    })
  })
  const address = server.address()
  if (!address || typeof address === "string") {
    server.close()
    throw new Error("Could not bind the Tailscale HTTP bridge")
  }
  const port = address.port
  const bridge: TailscaleBridge = {
    owner,
    socketPath,
    port,
    url: `http://127.0.0.1:${port}`,
    server,
    streams,
    dropTunnels() {
      for (const stream of [...streams]) {
        try {
          stream.destroy()
        } catch {
          /* ignore */
        }
      }
      streams.clear()
    },
    close() {
      bridge.dropTunnels()
      if (bridges.get(owner) === bridge) bridges.delete(owner)
      return new Promise((resolve) => {
        server.close(() => resolve())
        const closer = server as Server & { closeAllConnections?: () => void }
        closer.closeAllConnections?.()
      })
    },
  }
  server.on("error", () => {
    bridge.dropTunnels()
  })
  server.unref?.()
  bridges.set(owner, bridge)
  return bridge
}

export function dropTailscaleTunnels(owner?: string): void {
  for (const [key, bridge] of bridges) {
    if (owner === undefined || key === owner) bridge.dropTunnels()
  }
}

/** Stop the app-owned bridge. The shared tailscaled daemon is left running. */
export async function stopTailscale(owner = "default"): Promise<void> {
  await closeBridge(owner)
  writeDiag(`[tailscale] stopped owner=${owner}`)
}

function logLine(options: { log?: (line: string) => void }, line: string): void {
  if (options.log) options.log(line)
  else writeDiag(line)
}

async function probeWithRetry(
  probe: (socketPath: string, timeoutMs?: number) => Promise<TailscaleProbeResult>,
  socketPath: string,
  timeoutMs: number,
  attempts = 2,
): Promise<TailscaleProbeResult> {
  let last: TailscaleProbeResult = { ok: false, error: "Tailscale probe failed" }
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (attempt > 0) await sleep(250)
    try {
      last = await probe(socketPath, timeoutMs)
    } catch (error) {
      last = { ok: false, error: errorMessage(error) }
    }
    if (last.ok) return last
  }
  return last
}

export type TailscaleSetupOptions = {
  readonly owner?: string
  readonly socketPath?: string
  readonly log?: (line: string) => void
  readonly getStatus?: (socketPath: string) => Promise<TailscaleStatus>
  readonly setExitNode?: (socketPath: string, hostName: string) => Promise<void>
  readonly probe?: (socketPath: string, timeoutMs?: number) => Promise<TailscaleProbeResult>
  readonly startBridge?: (owner: string, socketPath: string) => Promise<TailscaleBridge>
  readonly isBurned?: (ip: string) => boolean
  readonly probeTimeoutMs?: number
}

export async function setupTailscale(options: TailscaleSetupOptions = {}): Promise<TailscaleSetupResult> {
  const log = (line: string) => logLine(options, line)
  const owner = options.owner ?? "default"
  const socketPath = options.socketPath?.trim() || LarpcodeSettings.tailscaleSocket()
  const getStatus = options.getStatus ?? ((socket) => getTailscaleStatus(socket))
  const setExitNode = options.setExitNode ?? setTailscaleExitNode
  const probe = options.probe ?? probeTailscaleExit
  const startBridge = options.startBridge ?? startTailscaleBridge
  const isBurned = options.isBurned ?? ((ip: string) => isBurnedIp(ip))
  const probeTimeoutMs = options.probeTimeoutMs ?? 10_000

  let status: TailscaleStatus
  try {
    status = await getStatus(socketPath)
  } catch (error) {
    return { ok: false, step: "status", error: `Tailscale status failed: ${errorMessage(error)}` }
  }
  if (status.backendState !== "Running") {
    return {
      ok: false,
      step: "daemon",
      error: `Tailscale daemon is not running (state: ${status.backendState || "unknown"})`,
    }
  }
  const selected = status.exitNodes.find((node) => node.selected)
  if (selected && !selected.online) {
    return {
      ok: false,
      step: "exit-node",
      error: `Selected Tailscale exit node ${selected.hostName} is offline.`,
    }
  }
  const online = status.exitNodes.filter((node) => node.online)
  if (online.length === 0) {
    return { ok: false, step: "exit-node", error: "No online Tailscale exit node is available." }
  }
  const candidates = selected ? [selected, ...online.filter((node) => node.hostName !== selected.hostName)] : online
  const observed: string[] = []
  let currentSelection = status.selectedExitNode
  let lastError = "Tailscale exit proof failed"
  let sawBurned = false
  let sawProbe = false
  for (const node of candidates) {
    if (currentSelection !== node.hostName) {
      try {
        await setExitNode(socketPath, node.hostName)
        currentSelection = node.hostName
        log(`[tailscale] setup selected exit node=${node.hostName}`)
      } catch (error) {
        lastError = errorMessage(error)
        log(`[tailscale] setup select=${node.hostName} failed: ${lastError}`)
        continue
      }
    }
    const proof = await probeWithRetry(probe, socketPath, probeTimeoutMs)
    if (!proof.ok) {
      lastError = proof.error
      log(`[tailscale] setup exit=${node.hostName} probe failed: ${proof.error}`)
      sawProbe = true
      continue
    }
    sawProbe = true
    if (!observed.includes(proof.ip)) observed.push(proof.ip)
    if (isBurned(proof.ip)) {
      sawBurned = true
      log(`[tailscale] setup exit=${node.hostName} ip=${proof.ip} burned`)
      continue
    }
    let bridge: TailscaleBridge
    try {
      bridge = await startBridge(owner, socketPath)
    } catch (error) {
      return {
        ok: false,
        step: "bridge",
        error: `Tailscale HTTP bridge failed: ${errorMessage(error)}`,
      }
    }
    const tunnel: TailscaleTunnel = {
      owner,
      socketPath,
      httpUrl: bridge.url,
      httpPort: bridge.port,
      exitNode: node.hostName,
      exitIp: proof.ip,
    }
    log(`[tailscale] ready exit=${node.hostName} ip=${proof.ip} bridge=${bridge.url}`)
    return { ok: true, tunnel }
  }
  if (sawBurned) {
    return {
      ok: false,
      step: "exhausted",
      error: `All Tailscale exit-node IPs are already burned (${observed.join(", ") || "unknown"}). Reset an exit node IP manually, then retry.`,
    }
  }
  return {
    ok: false,
    step: sawProbe ? "proof" : "exit-node",
    error: sawProbe ? `Tailscale exit proof failed: ${lastError}` : `Tailscale exit-node selection failed: ${lastError}`,
  }
}

export type TailscaleRotateOptions = {
  readonly owner?: string
  readonly socketPath?: string
  readonly tunnel: Pick<TailscaleTunnel, "exitNode"> & Partial<Pick<TailscaleTunnel, "exitIp">> & {
    readonly exitIp?: string | null
  }
  readonly log?: (line: string) => void
  readonly getStatus?: (socketPath: string) => Promise<TailscaleStatus>
  readonly setExitNode?: (socketPath: string, hostName: string) => Promise<void>
  readonly probe?: (socketPath: string, timeoutMs?: number) => Promise<TailscaleProbeResult>
  readonly burn?: (ip: string) => void
  readonly isBurned?: (ip: string) => boolean
  readonly probeTimeoutMs?: number
}

export async function rotateTailscale(options: TailscaleRotateOptions): Promise<TailscaleRotationOutcome> {
  const log = (line: string) => logLine(options, line)
  const steps: string[] = []
  const step = (line: string) => {
    steps.push(line)
    log(line)
  }
  const socketPath = options.socketPath?.trim() || LarpcodeSettings.tailscaleSocket()
  const getStatus = options.getStatus ?? ((socket) => getTailscaleStatus(socket))
  const setExitNode = options.setExitNode ?? setTailscaleExitNode
  const probe = options.probe ?? probeTailscaleExit
  const burn =
    options.burn ??
    ((ip: string) => {
      burnIp(ip, "quota limit", "tailscale")
      markIpBurned(ip)
    })
  const isBurned = options.isBurned ?? ((ip: string) => isBurnedIp(ip))
  const probeTimeoutMs = options.probeTimeoutMs ?? 10_000
  const before = options.tunnel.exitIp ?? null
  step(`ip_before=${before ?? "unknown"}`)
  const observed: string[] = []
  if (before) {
    observed.push(before)
    try {
      burn(before)
      step(`burn=${before}`)
    } catch (error) {
      step(`burn=${before} error=${errorMessage(error)}`)
    }
  }

  let status: TailscaleStatus
  try {
    status = await getStatus(socketPath)
  } catch (error) {
    return {
      status: "failed",
      step: "status",
      error: `Tailscale status failed: ${errorMessage(error)}`,
      ip_before: before,
      ip_after: null,
      steps,
    }
  }
  const online = status.exitNodes.filter((node) => node.online)
  const originalNode =
    options.tunnel.exitNode || status.selectedExitNode || status.exitNodes.find((node) => node.selected)?.hostName
  if (online.length === 0) {
    return {
      status: "failed",
      step: "exit-node",
      error: "No online Tailscale exit node is available.",
      ip_before: before,
      ip_after: null,
      steps,
    }
  }
  const ordered = [
    ...online.filter((node) => node.hostName !== originalNode),
    ...online.filter((node) => node.hostName === originalNode),
  ]
  let currentSelection = status.selectedExitNode
  let sawProbe = false
  let sawBurned = false
  let lastError = "Tailscale exit proof failed"

  for (const node of ordered) {
    if (currentSelection !== node.hostName) {
      try {
        await setExitNode(socketPath, node.hostName)
        currentSelection = node.hostName
        step(`node=${node.hostName} selected`)
      } catch (error) {
        lastError = errorMessage(error)
        step(`node=${node.hostName} select-failed=${lastError}`)
        continue
      }
    } else {
      step(`node=${node.hostName} already-selected`)
    }
    const proof = await probeWithRetry(probe, socketPath, probeTimeoutMs)
    if (!proof.ok) {
      sawProbe = true
      lastError = proof.error
      step(`node=${node.hostName} probe-failed=${proof.error}`)
      continue
    }
    sawProbe = true
    if (!observed.includes(proof.ip)) observed.push(proof.ip)
    if (isBurned(proof.ip) || proof.ip === before) {
      sawBurned = true
      step(`node=${node.hostName} ip=${proof.ip} burned`)
      continue
    }
    step(`node=${node.hostName} ip=${proof.ip} fresh`)
    return {
      status: "rotated",
      ip_before: before,
      ip_after: proof.ip,
      exitNode: node.hostName,
      steps,
    }
  }

  let restoreError: string | undefined
  if (originalNode) {
    if (currentSelection === originalNode) {
      step(`restore=${originalNode} already-selected`)
    } else {
      try {
        await setExitNode(socketPath, originalNode)
        currentSelection = originalNode
        step(`restore=${originalNode}`)
      } catch (error) {
        restoreError = errorMessage(error)
        step(`restore=${originalNode} failed=${restoreError}`)
      }
    }
  }
  if (sawBurned) {
    return {
      status: "failed",
      step: "exhausted",
      error: `All Tailscale exit-node IPs are already burned. Reset an exit node IP manually, then retry rotation.${
        restoreError ? ` (restore failed: ${restoreError})` : ""
      }`,
      ip_before: before,
      ip_after: null,
      steps,
      exhausted: true,
      exitNodes: online.map((node) => node.hostName),
      ips: observed,
    }
  }
  return {
    status: "failed",
    step: sawProbe ? "probe" : "exit-node",
    error: sawProbe ? `Tailscale exit proof failed: ${lastError}` : `Tailscale exit-node selection failed: ${lastError}`,
    ip_before: before,
    ip_after: null,
    steps,
  }
}
