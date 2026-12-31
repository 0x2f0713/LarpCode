import { describe, expect, test } from "bun:test"
import { WebSocketTransport } from "@opencode/ai/route"
import { WebSocketConstructor } from "@opencode/core/effect/websocket-constructor"
import {
  EgressNotReadyError,
  resetEgressSnapshot,
  setEgressSnapshot,
  type EgressSnapshot,
} from "@opencode/util/larpcode-egress-state"
import { Effect } from "effect"
import { Headers } from "effect/http"
import { Socket } from "effect/socket"

const makeServer = (fetch: (request: Request, server: Bun.Server<undefined>) => Response | undefined) =>
  Effect.acquireRelease(
    Effect.sync(() =>
      Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch,
        websocket: { message() {} },
      }),
    ),
    (server) => Effect.promise(() => server.stop(true)),
  )

describe("WebSocket network policy", () => {
  test("uses protocol-specific and standard proxy variables", () => {
    expect(
      WebSocketConstructor.proxy("wss://provider.test/responses", {
        WSS_PROXY: "http://wss-proxy.test",
        HTTPS_PROXY: "http://https-proxy.test",
      }),
    ).toBe("http://wss-proxy.test")
    expect(
      WebSocketConstructor.proxy("wss://provider.test/responses", { HTTPS_PROXY: "http://https-proxy.test" }),
    ).toBe("http://https-proxy.test")
    expect(WebSocketConstructor.proxy("ws://provider.test/responses", { HTTP_PROXY: "http://http-proxy.test" })).toBe(
      "http://http-proxy.test",
    )
    expect(WebSocketConstructor.proxy("ws://provider.test/responses", { ALL_PROXY: "http://all-proxy.test" })).toBe(
      "http://all-proxy.test",
    )
  })

  test("respects no-proxy hosts, domains, ports, and wildcards", () => {
    const environment = { HTTPS_PROXY: "http://proxy.test" }
    expect(
      WebSocketConstructor.proxy("wss://provider.test/responses", { ...environment, NO_PROXY: "provider.test" }),
    ).toBeUndefined()
    expect(
      WebSocketConstructor.proxy("wss://api.provider.test/responses", { ...environment, NO_PROXY: ".provider.test" }),
    ).toBeUndefined()
    expect(
      WebSocketConstructor.proxy("wss://provider.test:8443/responses", {
        ...environment,
        NO_PROXY: "provider.test:443",
      }),
    ).toBe("http://proxy.test")
    expect(
      WebSocketConstructor.proxy("wss://provider.test/responses", { ...environment, NO_PROXY: "*" }),
    ).toBeUndefined()
  })

  test("resolves tunnel-mode WebSocket routes from the snapshot", () => {
    const environment = {
      HTTPS_PROXY: "http://ambient.test:8080",
      NO_PROXY: "provider.test,opencode.ai",
    }
    const warp: EgressSnapshot = {
      mode: "warp",
      phase: "ready",
      exitIp: "203.0.113.9",
      warp: { httpUrl: "http://127.0.0.1:19191", exitIp: "203.0.113.9" },
    }
    const tor: EgressSnapshot = {
      mode: "tor",
      phase: "ready",
      exitIp: "203.0.113.10",
      tor: { socksUrl: "socks5://127.0.0.1:19250", httpUrl: "http://127.0.0.1:19251" },
    }
    const direct: EgressSnapshot = { mode: "direct", phase: "off" }

    // Tunnel routes ignore ambient proxy variables and NO_PROXY entirely.
    expect(WebSocketConstructor.resolveProxy("wss://provider.test/v1", { snapshot: warp, environment })).toBe(
      "http://127.0.0.1:19191",
    )
    expect(WebSocketConstructor.resolveProxy("wss://provider.test/v1", { snapshot: tor, environment })).toBeUndefined()
    expect(WebSocketConstructor.resolveProxy("wss://opencode.ai/v1", { snapshot: tor, environment })).toBe(
      "http://127.0.0.1:19251",
    )
    // Direct decisions inside tunnel mode bypass ambient proxies.
    expect(WebSocketConstructor.resolveProxy("wss://127.0.0.1:8443/v1", { snapshot: warp, environment })).toBeUndefined()
    // Direct mode preserves the historical ambient proxy behavior.
    expect(
      WebSocketConstructor.resolveProxy("wss://provider.test/v1", {
        snapshot: direct,
        environment: { HTTPS_PROXY: "http://ambient.test:8080" },
      }),
    ).toBe("http://ambient.test:8080")
    expect(WebSocketConstructor.resolveProxy("wss://provider.test/v1", { snapshot: direct, environment })).toBeUndefined()
    // A selected tunnel that is not ready fails closed.
    expect(() =>
      WebSocketConstructor.resolveProxy("wss://provider.test/v1", {
        snapshot: { mode: "warp", phase: "starting", step: "Starting WARP" },
        environment,
      }),
    ).toThrow(EgressNotReadyError)
  })

  test("masks NO_PROXY for tunnel WebSockets and disables ambient proxies on direct decisions", async () => {
    const originalNoProxy = process.env.NO_PROXY
    const originalLowerNoProxy = process.env.no_proxy
    const OriginalWebSocket = globalThis.WebSocket
    const calls: Array<{
      readonly url: string
      readonly options: { readonly proxy?: string | false }
      readonly noProxy: string | undefined
      readonly lowerNoProxy: string | undefined
    }> = []
    class FakeWebSocket {
      constructor(url: string, options: { readonly proxy?: string | false }) {
        calls.push({
          url,
          options,
          noProxy: process.env.NO_PROXY,
          lowerNoProxy: process.env.no_proxy,
        })
      }
      close() {}
    }
    ;(globalThis as { WebSocket: unknown }).WebSocket = FakeWebSocket
    try {
      setEgressSnapshot({
        mode: "warp",
        phase: "ready",
        exitIp: "203.0.113.9",
        warp: { httpUrl: "http://127.0.0.1:19191", exitIp: "203.0.113.9" },
      })
      process.env.NO_PROXY = "provider.test"
      process.env.no_proxy = "provider.test"
      const constructor = await Effect.runPromise(
        Effect.gen(function* () {
          return yield* Socket.WebSocketConstructor
        }).pipe(Effect.provide(WebSocketConstructor.layer)),
      )

      constructor("wss://provider.test/v1", { headers: { authorization: "Bearer secret" } } as never)
      expect(calls[0]?.options.proxy).toBe("http://127.0.0.1:19191")
      expect(calls[0]?.noProxy).toBeUndefined()
      expect(calls[0]?.lowerNoProxy).toBeUndefined()
      expect(process.env.NO_PROXY).toBe("provider.test")
      expect(process.env.no_proxy).toBe("provider.test")

      constructor("wss://127.0.0.1:8443/v1", undefined)
      expect(calls[1]?.options.proxy).toBe(false)
      expect(calls[1]?.noProxy).toBe("provider.test")

      setEgressSnapshot({ mode: "warp", phase: "starting", step: "Starting WARP" })
      expect(() => constructor("wss://provider.test/v1", undefined)).toThrow(EgressNotReadyError)
    } finally {
      ;(globalThis as { WebSocket: unknown }).WebSocket = OriginalWebSocket
      resetEgressSnapshot()
      if (originalNoProxy === undefined) delete process.env.NO_PROXY
      else process.env.NO_PROXY = originalNoProxy
      if (originalLowerNoProxy === undefined) delete process.env.no_proxy
      else process.env.no_proxy = originalLowerNoProxy
    }
  })

  test("rejects redirects without forwarding authorization", async () => {
    let destinationRequests = 0
    await Effect.runPromise(
      Effect.gen(function* () {
        const destination = yield* makeServer((request, server) => {
          destinationRequests++
          if (server.upgrade(request)) return undefined
          return new Response("upgrade failed", { status: 426 })
        })
        const redirect = yield* makeServer(
          () =>
            new Response(null, {
              status: 302,
              headers: { location: destination.url.toString().replace(/^http/, "ws") },
            }),
        )
        const constructor = yield* Socket.WebSocketConstructor

        yield* WebSocketTransport.open({
          url: redirect.url.toString().replace(/^http/, "ws"),
          headers: Headers.fromInput({ authorization: "Bearer secret" }),
        }).pipe(Effect.provideService(Socket.WebSocketConstructor, constructor), Effect.flip)

        expect(destinationRequests).toBe(0)
      }).pipe(Effect.scoped, Effect.provide(WebSocketConstructor.layer)),
    )
  })
})
