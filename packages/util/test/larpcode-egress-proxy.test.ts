import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { createServer, type Server, type Socket } from "node:net"
import { resetEgressSnapshot, type EgressSnapshot } from "../src/larpcode-egress-state.js"
import { routeFetch } from "../src/larpcode-egress-router.js"

const noProxyBefore = process.env.NO_PROXY
const lowerNoProxyBefore = process.env.no_proxy

type FakeProxy = {
  readonly url: string
  readonly targets: string[]
  close: () => Promise<void>
}

async function startFakeProxy(): Promise<FakeProxy> {
  const targets: string[] = []
  const sockets = new Set<Socket>()
  const server: Server = createServer((socket) => {
    sockets.add(socket)
    socket.on("close", () => sockets.delete(socket))
    socket.on("error", () => {})
    let buffer = ""
    socket.on("data", (chunk) => {
      buffer += chunk.toString("latin1")
      const end = buffer.indexOf("\r\n\r\n")
      if (end === -1) return
      const first = buffer.slice(0, buffer.indexOf("\r\n"))
      targets.push(first)
      buffer = buffer.slice(end + 4)
      // Any contact proves the runtime chose the explicit tunnel proxy rather
      // than leaking the request directly when NO_PROXY names the host.
      socket.end("HTTP/1.1 502 Bad Gateway\r\ncontent-length: 0\r\nconnection: close\r\n\r\n")
    })
  })
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => resolve())
  })
  const address = server.address()
  if (!address || typeof address === "string") throw new Error("proxy did not bind a TCP port")
  return {
    url: `http://127.0.0.1:${address.port}`,
    targets,
    close: async () => {
      for (const socket of sockets) socket.destroy()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}

async function expectProxyContacted(proxy: FakeProxy, url: string): Promise<string> {
  await expect(
    routeFetch(
      url,
      { method: "GET", signal: AbortSignal.timeout(5_000) },
      {
        snapshot: {
          mode: "warp",
          phase: "ready",
          exitIp: "203.0.113.9",
          warp: { httpUrl: proxy.url, exitIp: "203.0.113.9" },
        } satisfies EgressSnapshot,
      },
    ),
  ).rejects.toBeTruthy()
  await Promise.resolve()
  expect(proxy.targets.length).toBeGreaterThan(0)
  return proxy.targets[0]!
}

beforeEach(() => {
  delete process.env.NO_PROXY
  delete process.env.no_proxy
  resetEgressSnapshot()
})

afterEach(() => {
  resetEgressSnapshot()
  if (noProxyBefore === undefined) delete process.env.NO_PROXY
  else process.env.NO_PROXY = noProxyBefore
  if (lowerNoProxyBefore === undefined) delete process.env.no_proxy
  else process.env.no_proxy = lowerNoProxyBefore
})

describe("tunnel dispatch fails closed against ambient NO_PROXY", () => {
  test("uses the explicit proxy for host, suffix, wildcard, port, scheme, and list entries", async () => {
    const proxy = await startFakeProxy()
    try {
      const entries = [
        "no-proxy-host.invalid",
        ".invalid",
        "*.invalid",
        "*",
        "no-proxy-host.invalid:443",
        "https://no-proxy-host.invalid",
        "other.example, no-proxy-host.invalid",
      ]
      for (const entry of entries) {
        proxy.targets.length = 0
        process.env.no_proxy = entry
        process.env.NO_PROXY = entry
        const first = await expectProxyContacted(proxy, "https://no-proxy-host.invalid/v1")
        expect(first, entry).toBe("CONNECT no-proxy-host.invalid:443 HTTP/1.1")
        expect(process.env.no_proxy, entry).toBe(entry)
      }
    } finally {
      await proxy.close()
    }
  })

  test("uses the explicit proxy for CIDR and exact-IP NO_PROXY entries", async () => {
    const proxy = await startFakeProxy()
    try {
      for (const entry of ["198.51.100.0/24", "0.0.0.0/0", "198.51.100.20", "198.51.100.20:443"]) {
        proxy.targets.length = 0
        process.env.no_proxy = entry
        process.env.NO_PROXY = entry
        const first = await expectProxyContacted(proxy, "https://198.51.100.20/v1")
        expect(first, entry).toBe("CONNECT 198.51.100.20:443 HTTP/1.1")
      }
    } finally {
      await proxy.close()
    }
  })

  test("masks only synchronously, restores the environment, and keeps concurrent direct decisions isolated", async () => {
    const proxy = await startFakeProxy()
    try {
      process.env.no_proxy = "api.kilo.ai"
      process.env.NO_PROXY = "api.kilo.ai"
      const during: Array<string | undefined> = []
      const base = (async () => {
        during.push(process.env.NO_PROXY)
        await Promise.resolve()
        during.push(process.env.NO_PROXY)
        return new Response("ok")
      }) as unknown as typeof fetch
      const warpReady: EgressSnapshot = {
        mode: "warp",
        phase: "ready",
        exitIp: "203.0.113.9",
        warp: { httpUrl: proxy.url, exitIp: "203.0.113.9" },
      }
      const direct: EgressSnapshot = { mode: "direct", phase: "off" }
      const [tunneled, directResponse] = await Promise.all([
        routeFetch("https://api.kilo.ai/v1", undefined, { baseFetch: base, snapshot: warpReady }),
        routeFetch("https://api.kilo.ai/v1", undefined, { baseFetch: base, snapshot: direct }),
      ])
      expect(tunneled.ok).toBe(true)
      expect(directResponse.ok).toBe(true)
      // The tunnel dispatch hides NO_PROXY during its synchronous fetch call
      // and restores it before awaiting; direct mode never masks.
      expect(during.filter((value) => value === undefined)).toHaveLength(1)
      expect(during.filter((value) => value !== undefined)).toEqual(["api.kilo.ai", "api.kilo.ai", "api.kilo.ai"])
      expect(process.env.NO_PROXY).toBe("api.kilo.ai")
      expect(process.env.no_proxy).toBe("api.kilo.ai")
    } finally {
      await proxy.close()
    }
  })
})
