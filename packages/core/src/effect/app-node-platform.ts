import { LLMClient, RequestExecutor } from "@opencode/ai/route"
import { Effect, Layer, Option } from "effect"
import { FetchHttpClient, HttpClient, HttpClientError } from "effect/http"
import { Socket } from "effect/socket"
import { makeGlobalNode } from "@opencode/util/effect/app-node"
import { httpClient } from "@opencode/util/effect/app-node-platform"
import { routeCertifiedFetch } from "@opencode/util/larpcode-egress-router"
import { ClientTls } from "#client-tls"
import { WebSocketConstructor } from "./websocket-constructor.js"

// Bun's fetch ends a request after five quiet minutes, before provider routes' own header and chunk timeouts.
const withoutBunTimeout = Layer.effect(
  HttpClient.HttpClient,
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient
    return HttpClient.transformResponse(
      client,
      Effect.provideService(FetchHttpClient.RequestInit, { timeout: false } as BunFetchRequestInit),
    )
  }),
)

// Presents the model's client certificate (provider `settings.tls`) on its HTTPS requests, through this runtime's
// certificate-capable fetch. The TLS handshake only sends it to servers that request one.
const withClientCertificate = Layer.effect(
  HttpClient.HttpClient,
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient
    return HttpClient.transform(client, (effect, request) =>
      Effect.gen(function* () {
        const tls = yield* RequestExecutor.CurrentTls
        if (!tls || !request.url.startsWith("https:")) return yield* effect
        const sender = ClientTls.sender(tls)
        if (!sender)
          return yield* new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({
              request,
              description: "Client certificates aren't supported on this runtime",
            }),
          })
        const init: RequestInit = Option.getOrElse(yield* Effect.serviceOption(FetchHttpClient.RequestInit), () => ({}))
        const redirect = init.redirect === "manual" ? "manual" : "error"
        // Route the certified sender through the same egress decision as every
        // other request: tunnel modes carry the tunnel proxy (Bun) or fail
        // closed (Node/opaque transports) instead of leaking the certificate
        // request on the user's own IP.
        const routedSender = ((input: Parameters<typeof fetch>[0], reqInit?: RequestInit) =>
          routeCertifiedFetch(
            { fetch: sender.fetch as unknown as typeof fetch, init: { ...sender.init, redirect } },
            input,
            reqInit,
          )) as unknown as typeof globalThis.fetch
        return yield* HttpClient.execute(request).pipe(
          Effect.provide(FetchHttpClient.layer),
          Effect.provideService(FetchHttpClient.Fetch, routedSender),
          Effect.provideService(FetchHttpClient.RequestInit, {
            ...init,
            ...sender.init,
            // A followed redirect keeps the TLS options, so it would present the certificate to whatever host the
            // server names.
            redirect,
          }),
        )
      }),
    )
  }),
)

export const requestExecutor = makeGlobalNode({
  service: RequestExecutor.Service,
  layer: RequestExecutor.layer.pipe(Layer.provide(withoutBunTimeout), Layer.provide(withClientCertificate)),
  deps: [httpClient],
})

export const llmClient = makeGlobalNode({ service: LLMClient.Service, layer: LLMClient.layer, deps: [requestExecutor] })

export const webSocketConstructor = makeGlobalNode({
  service: Socket.WebSocketConstructor,
  layer: WebSocketConstructor.layer,
  deps: [],
})

export * as LayerNodePlatform from "./app-node-platform.js"
