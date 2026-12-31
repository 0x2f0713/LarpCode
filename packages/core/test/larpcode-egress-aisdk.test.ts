import { createOpenAICompatible } from "@ai-sdk/openai-compatible"
import { AISDK } from "@opencode/core/aisdk"
import { Model } from "@opencode/core/model"
import { Provider } from "@opencode/core/provider"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { LayerNodePlatform } from "@opencode/util/effect/app-node-platform"
import {
  installGlobalEgressFetch,
  routeFetch,
  uninstallGlobalEgressFetch,
} from "@opencode/util/larpcode-egress-router"
import { resetEgressSnapshot, setEgressSnapshot } from "@opencode/util/larpcode-egress-state"
import { ai, AI as AIEffect } from "@opencode/ai/effect"
import { RequestExecutor as RequestExecutorFetch } from "@opencode/ai/route"
import { afterEach, beforeEach, describe, expect } from "bun:test"
import { createServer, type Server, type Socket } from "node:net"
import { Effect, Layer } from "effect"
import { testEffect } from "./lib/effect"

const it = testEffect(Layer.empty)

const model = (packageName: string, settings: Provider.Settings = {}): Model.RuntimeInfo => ({
  ...Model.Info.make({
    ...Model.Info.default(Provider.ID.make("test-provider"), Model.ID.make("catalog-model")),
    modelID: Model.ID.make("api-model"),
    package: Provider.aisdk(packageName),
    limit: { context: 100, output: 20 },
  }),
  settings,
})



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
      targets.push(buffer.slice(0, buffer.indexOf("\r\n")))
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

const envBefore = {
  HTTPS_PROXY: process.env.HTTPS_PROXY,
  HTTP_PROXY: process.env.HTTP_PROXY,
  ALL_PROXY: process.env.ALL_PROXY,
  NO_PROXY: process.env.NO_PROXY,
  no_proxy: process.env.no_proxy,
}

beforeEach(() => {
  delete process.env.HTTPS_PROXY
  delete process.env.HTTP_PROXY
  delete process.env.ALL_PROXY
  delete process.env.NO_PROXY
  delete process.env.no_proxy
  resetEgressSnapshot()
})

afterEach(() => {
  uninstallGlobalEgressFetch()
  resetEgressSnapshot()
  for (const [key, value] of Object.entries(envBefore)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
})

const sendModelRequest = (baseURL: string, baseFetch: typeof fetch) =>
  Effect.gen(function* () {
    const aisdk = yield* AISDK.Service
    yield* aisdk.hook.sdk((event) => {
      event.sdk = createOpenAICompatible({
        ...event.options,
        name: String(event.options.name),
        baseURL: String(event.options.baseURL),
      })
    })
    const resolved = yield* aisdk.model(model("@ai-sdk/openai-compatible", { baseURL, apiKey: "test" }))
    return yield* ai.generate({ model: resolved, prompt: "Hello" })
  }).pipe(
    Effect.provide(
      AIEffect.layerWith(
        RequestExecutorFetch.fetchHttpWith(((input, init) =>
          routeFetch(input, init as RequestInit, { baseFetch: baseFetch as typeof fetch })) as typeof fetch),
      ),
    ),
    Effect.provide(
      AppNodeBuilder.build(AISDK.node, [
        LayerNodePlatform.httpFetch.replace(
          LayerNodePlatform.fetchLayer(baseFetch as unknown as Parameters<typeof LayerNodePlatform.fetchLayer>[0]),
        ),
      ]),
    ),
  )

describe("provider model traffic uses the verified egress snapshot", () => {
  it.effect("sends AI SDK requests through the WARP proxy despite hostile NO_PROXY and proxy env", () =>
    Effect.gen(function* () {
      const tunnel = yield* Effect.promise(() => startFakeProxy())
      const ambient = yield* Effect.promise(() => startFakeProxy())
      try {
        process.env.HTTPS_PROXY = ambient.url
        process.env.HTTP_PROXY = ambient.url
        process.env.ALL_PROXY = ambient.url
        process.env.NO_PROXY = "provider.example.test,.example.test,*"
        process.env.no_proxy = process.env.NO_PROXY
        expect(installGlobalEgressFetch()).toBe(true)
        setEgressSnapshot({
          mode: "warp",
          phase: "ready",
          exitIp: "203.0.113.9",
          warp: { httpUrl: tunnel.url, exitIp: "203.0.113.9" },
        })

        yield* sendModelRequest("https://provider.example.test/v1", globalThis.fetch).pipe(Effect.exit)
        expect(tunnel.targets).toContain("CONNECT provider.example.test:443 HTTP/1.1")
        expect(ambient.targets).toEqual([])
        expect(process.env.NO_PROXY).toBe("provider.example.test,.example.test,*")
      } finally {
        yield* Effect.promise(() => Promise.all([tunnel.close(), ambient.close()]))
      }
    }),
  )

  it.effect("fails closed when the selected tunnel proxy is unavailable", () =>
    Effect.gen(function* () {
      const tunnel = yield* Effect.promise(() => startFakeProxy())
      const ambient = yield* Effect.promise(() => startFakeProxy())
      try {
        process.env.HTTPS_PROXY = ambient.url
        process.env.NO_PROXY = "provider.example.test"
        expect(installGlobalEgressFetch()).toBe(true)
        setEgressSnapshot({
          mode: "warp",
          phase: "ready",
          exitIp: "203.0.113.9",
        })

        const exit = yield* sendModelRequest("https://provider.example.test/v1", globalThis.fetch).pipe(Effect.exit)
        expect(exit._tag).toBe("Failure")
        expect(tunnel.targets).toEqual([])
        expect(ambient.targets).toEqual([])
      } finally {
        yield* Effect.promise(() => Promise.all([tunnel.close(), ambient.close()]))
      }
    }),
  )
})
