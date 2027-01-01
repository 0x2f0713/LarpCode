import { afterAll, describe, expect, test } from "bun:test"
import { createServer as createHttpServer, type Server as HttpServer } from "node:http"
import { createServer as createNetServer, connect as netConnect, type Server as NetServer, type Socket } from "node:net"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  dialThroughLocalApi,
  getTailscaleStatus,
  parseCloudflareTrace,
  parseTailscaleStatus,
  probeTailscaleExit,
  rotateTailscale,
  setupTailscale,
  startTailscaleBridge,
  stopTailscale,
  tailscaleCliArgs,
  type TailscaleBridge,
  type TailscaleStatus,
} from "@opencode/core/larpcode-tailscale"

const root = mkdtempSync(join(tmpdir(), "larpcode-tailscale-test-"))
const servers: Array<HttpServer | NetServer> = []

afterAll(async () => {
  for (const server of servers) {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
  rmSync(root, { recursive: true, force: true })
})

function listenUnix(server: NetServer | HttpServer, path: string): Promise<void> {
  servers.push(server)
  return new Promise((resolve, reject) => {
    server.once("error", reject)
    server.listen(path, () => {
      server.removeListener("error", reject)
      resolve()
    })
  })
}

function closeBridge(bridge: TailscaleBridge): Promise<void> {
  return bridge.close()
}

const rawStatus = {
  BackendState: "Running",
  ExitNodeStatus: { ID: "peer-a", Online: true, TailscaleIPs: ["100.85.162.7/32"] },
  Peer: {
    a: {
      ID: "peer-a",
      HostName: "FPT-S335",
      TailscaleIPs: ["100.85.162.7", "fd7a:115c:a1e0::1"],
      Online: true,
      ExitNodeOption: true,
      ExitNode: true,
    },
    b: {
      ID: "peer-b",
      HostName: "OPI5MAX",
      TailscaleIPs: ["100.65.148.119"],
      Online: true,
      ExitNodeOption: true,
      ExitNode: false,
    },
    c: {
      ID: "peer-c",
      HostName: "offline-exit",
      TailscaleIPs: ["100.65.148.120"],
      Online: false,
      ExitNodeOption: true,
      ExitNode: false,
    },
    d: {
      ID: "peer-d",
      HostName: "not-an-exit",
      TailscaleIPs: ["100.65.148.121"],
      Online: true,
      ExitNodeOption: false,
      ExitNode: false,
    },
  },
}

describe("Tailscale LocalAPI status and CLI helpers", () => {
  test("parses peers, online exit-node options, and the selected exit node", () => {
    const status = parseTailscaleStatus(rawStatus)
    expect(status.backendState).toBe("Running")
    expect(status.selectedExitNode).toBe("FPT-S335")
    expect(status.exitNodes).toEqual([
      {
        hostName: "FPT-S335",
        ip: "100.85.162.7",
        ips: ["100.85.162.7", "fd7a:115c:a1e0::1"],
        online: true,
        selected: true,
      },
      {
        hostName: "OPI5MAX",
        ip: "100.65.148.119",
        ips: ["100.65.148.119"],
        online: true,
        selected: false,
      },
      {
        hostName: "offline-exit",
        ip: "100.65.148.120",
        ips: ["100.65.148.120"],
        online: false,
        selected: false,
      },
    ])
    expect(() => parseTailscaleStatus({})).toThrow("invalid Tailscale status")
  })

  test("builds tailscale CLI args scoped to the configured LocalAPI socket", () => {
    expect(tailscaleCliArgs("/run/user/1001/course-exporter-tailscale/tailscaled.sock", "OPI5MAX")).toEqual([
      "--socket=/run/user/1001/course-exporter-tailscale/tailscaled.sock",
      "set",
      "--exit-node=OPI5MAX",
    ])
  })

  test("getTailscaleStatus handles a chunked LocalAPI status response", async () => {
    const socketPath = join(root, "status.sock")
    const server = createHttpServer((req, res) => {
      expect(req.url).toBe("/localapi/v0/status")
      res.writeHead(200, { "content-type": "application/json" })
      const body = JSON.stringify(rawStatus)
      res.write(body.slice(0, 40))
      res.end(body.slice(40))
    })
    await listenUnix(server, socketPath)
    const status = await getTailscaleStatus(socketPath, 2_000)
    expect(status.backendState).toBe("Running")
    expect(status.selectedExitNode).toBe("FPT-S335")
    expect(status.exitNodes.map((node) => node.hostName)).toEqual(["FPT-S335", "OPI5MAX", "offline-exit"])
  })

  test("getTailscaleStatus returns a clear error when the socket is unavailable", async () => {
    await expect(getTailscaleStatus(join(root, "missing.sock"), 500)).rejects.toThrow()
  })

  test("parses Cloudflare trace bodies", () => {
    expect(parseCloudflareTrace("fl=4f\nip=203.0.113.42\ncolo=HKG\nloc=VN\n")).toEqual({
      ip: "203.0.113.42",
      colo: "HKG",
      loc: "VN",
    })
    expect(parseCloudflareTrace("no ip here")).toEqual({})
  })
})

describe("Tailscale LocalAPI dial and bridge", () => {
  test("dialThroughLocalApi sends a ts-dial upgrade and preserves early bytes", async () => {
    const socketPath = join(root, "dial.sock")
    let headers = ""
    const server = createNetServer((socket: Socket) => {
      let buffer = Buffer.alloc(0)
      let upgraded = false
      socket.on("data", (chunk) => {
        if (!upgraded) {
          buffer = Buffer.concat([buffer, chunk])
          const index = buffer.indexOf("\r\n\r\n")
          if (index === -1) return
          headers = buffer.subarray(0, index).toString("latin1")
          upgraded = true
          socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: ts-dial\r\n\r\nEARLY")
          const rest = buffer.subarray(index + 4)
          if (rest.length > 0) socket.write(rest)
          return
        }
        socket.write(chunk)
      })
    })
    await listenUnix(server, socketPath)

    const dialed = await dialThroughLocalApi(socketPath, "example.test", 443, 2_000)
    expect(headers).toContain("POST /localapi/v0/dial HTTP/1.1")
    expect(headers).toContain("Upgrade: ts-dial")
    expect(headers).toContain("Dial-Network: tcp")
    expect(headers).toContain("Dial-Port: 443")
    expect(headers).toContain("Dial-Host: example.test")
    expect(dialed.rest.toString()).toBe("EARLY")

    const echo = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("echo timeout")), 2_000)
      dialed.socket.once("data", (chunk) => {
        clearTimeout(timer)
        resolve(chunk.toString())
      })
      dialed.socket.write("PING")
      dialed.socket.resume()
    })
    expect(echo).toBe("PING")
    dialed.socket.destroy()
  })

  test("dialThroughLocalApi rejects a non-upgrade LocalAPI response", async () => {
    const socketPath = join(root, "deny.sock")
    const server = createNetServer((socket) => {
      socket.once("data", () => {
        socket.end("HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\n\r\n")
      })
    })
    await listenUnix(server, socketPath)
    await expect(dialThroughLocalApi(socketPath, "example.test", 443, 2_000)).rejects.toThrow(
      "LocalAPI dial failed",
    )
  })

  test("probeTailscaleExit reports a failed LocalAPI dial without throwing", async () => {
    const socketPath = join(root, "probe-fail.sock")
    const server = createNetServer((socket) => {
      socket.once("data", () => {
        socket.end("HTTP/1.1 500 Internal Server Error\r\nContent-Length: 0\r\n\r\n")
      })
    })
    await listenUnix(server, socketPath)
    const result = await probeTailscaleExit(socketPath, 2_000)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toContain("LocalAPI dial failed")
  })

  test("the loopback bridge tunnels CONNECT through LocalAPI and rejects plain HTTP", async () => {
    const socketPath = join(root, "bridge.sock")
    const server = createNetServer((socket) => {
      let upgraded = false
      socket.on("data", (chunk) => {
        if (!upgraded) {
          const index = chunk.indexOf("\r\n\r\n")
          if (index === -1) return
          upgraded = true
          socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: ts-dial\r\n\r\n")
          const rest = chunk.subarray(index + 4)
          if (rest.length > 0) socket.write(rest)
          return
        }
        socket.write(chunk)
      })
    })
    await listenUnix(server, socketPath)
    await stopTailscale("bridge-test")
    const bridge = await startTailscaleBridge("bridge-test", socketPath)
    try {
      const response = await new Promise<string>((resolve, reject) => {
        const socket = netConnect({ host: "127.0.0.1", port: bridge.port })
        const timer = setTimeout(() => reject(new Error("bridge timeout")), 3_000)
        let text = ""
        let echoed = false
        socket.on("connect", () => {
          socket.write("CONNECT example.test:443 HTTP/1.1\r\nHost: example.test:443\r\n\r\nHELLO")
        })
        socket.on("data", (chunk) => {
          text += chunk.toString()
          if (!echoed && text.includes("200 Connection Established")) {
            echoed = true
            socket.write("PING")
          }
          if (text.includes("PING") && text.includes("HELLO")) {
            clearTimeout(timer)
            socket.destroy()
            resolve(text)
          }
        })
        socket.on("error", (error) => {
          clearTimeout(timer)
          reject(error)
        })
      })
      expect(response).toContain("HTTP/1.1 200 Connection Established")
      expect(response).toContain("HELLO")
      expect(response).toContain("PING")

      const plain = await new Promise<string>((resolve, reject) => {
        const socket = netConnect({ host: "127.0.0.1", port: bridge.port })
        const timer = setTimeout(() => reject(new Error("plain timeout")), 2_000)
        let text = ""
        socket.on("connect", () => socket.write("GET / HTTP/1.1\r\nHost: example.test\r\n\r\n"))
        socket.on("data", (chunk) => {
          text += chunk.toString()
        })
        socket.on("end", () => {
          clearTimeout(timer)
          resolve(text)
        })
        socket.on("close", () => {
          clearTimeout(timer)
          resolve(text)
        })
      })
      expect(plain).toContain("501 Not Implemented")
    } finally {
      await closeBridge(bridge)
    }
  })
})

describe("Tailscale setup and rotation", () => {
  const baseStatus: TailscaleStatus = parseTailscaleStatus(rawStatus)
  const fakeBridge = (owner: string, socketPath: string): TailscaleBridge => ({
    owner,
    socketPath,
    port: 45001,
    url: "http://127.0.0.1:45001",
    server: undefined as unknown as TailscaleBridge["server"],
    streams: new Set(),
    close: async () => undefined,
    dropTunnels: () => undefined,
  })

  test("setup switches to a healthy online exit node and starts the bridge", async () => {
    const status = parseTailscaleStatus({
      ...rawStatus,
      ExitNodeStatus: undefined,
      Peer: {
        ...rawStatus.Peer,
        a: { ...rawStatus.Peer.a, Online: false, ExitNode: false },
      },
    })
    const switched: string[] = []
    const result = await setupTailscale({
      owner: "setup-test",
      socketPath: "/tmp/setup.sock",
      getStatus: async () => status,
      setExitNode: async (_socket, host) => {
        switched.push(host)
      },
      probe: async () => ({ ok: true, ip: "203.0.113.44" }),
      startBridge: async (owner, socketPath) => fakeBridge(owner, socketPath),
      isBurned: () => false,
    })
    expect(result).toMatchObject({
      ok: true,
      tunnel: {
        owner: "setup-test",
        socketPath: "/tmp/setup.sock",
        httpUrl: "http://127.0.0.1:45001",
        httpPort: 45001,
        exitNode: "OPI5MAX",
        exitIp: "203.0.113.44",
      },
    })
    expect(switched).toEqual(["OPI5MAX"])
  })

  test("setup fails when the daemon has no online exit node", async () => {
    const status = parseTailscaleStatus({
      ...rawStatus,
      Peer: { a: { ...rawStatus.Peer.a, Online: false, ExitNode: false } },
    })
    const result = await setupTailscale({
      socketPath: "/tmp/none.sock",
      getStatus: async () => status,
      setExitNode: async () => undefined,
      probe: async () => ({ ok: true, ip: "203.0.113.1" }),
      startBridge: async (owner, socketPath) => fakeBridge(owner, socketPath),
      isBurned: () => false,
    })
    expect(result).toMatchObject({ ok: false, step: "exit-node" })
  })

  test("rotation burns the current IP, probes another exit node, and reports the fresh IP", async () => {
    const burned = new Set<string>()
    const switched: string[] = []
    const result = await rotateTailscale({
      socketPath: "/tmp/rotate.sock",
      tunnel: { exitNode: "FPT-S335", exitIp: "203.0.113.10" },
      getStatus: async () => baseStatus,
      setExitNode: async (_socket, host) => {
        switched.push(host)
      },
      probe: async () => ({ ok: true, ip: "203.0.113.20" }),
      burn: (ip) => burned.add(ip),
      isBurned: (ip) => burned.has(ip),
    })
    expect(result).toMatchObject({
      status: "rotated",
      ip_before: "203.0.113.10",
      ip_after: "203.0.113.20",
      exitNode: "OPI5MAX",
    })
    expect(switched).toEqual(["OPI5MAX"])
    expect([...burned]).toEqual(["203.0.113.10"])
  })

  test("rotation exhausts all exit-node IPs, restores the original node, and returns exhausted", async () => {
    const burned = new Set<string>(["203.0.113.20", "203.0.113.30"])
    const switched: string[] = []
    const probeByNode: Record<string, string> = {
      "FPT-S335": "203.0.113.10",
      OPI5MAX: "203.0.113.20",
      "third-exit": "203.0.113.30",
    }
    let selected = "FPT-S335"
    const status = parseTailscaleStatus({
      ...rawStatus,
      Peer: {
        ...rawStatus.Peer,
        c: { ...rawStatus.Peer.c, HostName: "third-exit", Online: true },
      },
    })
    const result = await rotateTailscale({
      socketPath: "/tmp/rotate.sock",
      tunnel: { exitNode: "FPT-S335", exitIp: "203.0.113.10" },
      getStatus: async () => status,
      setExitNode: async (_socket, host) => {
        switched.push(host)
        selected = host
      },
      probe: async () => ({ ok: true, ip: probeByNode[selected]! }),
      burn: (ip) => burned.add(ip),
      isBurned: (ip) => burned.has(ip),
    })
    expect(result).toMatchObject({
      status: "failed",
      step: "exhausted",
      ip_before: "203.0.113.10",
      ip_after: null,
      exhausted: true,
    })
    expect(result.steps.some((line) => line.includes("restore=FPT-S335"))).toBe(true)
    expect(switched).toContain("OPI5MAX")
    expect(switched.at(-1)).toBe("FPT-S335")
    expect(burned.has("203.0.113.10")).toBe(true)
  })
})
