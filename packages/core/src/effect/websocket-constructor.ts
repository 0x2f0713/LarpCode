// The platform barrel also exposes Redis and its optional native hash loader, which workerd cannot resolve.
import { WebSocket as NodeWebSocket } from "@effect/platform-node/NodeWS"
import { EgressNotReadyError, getEgressSnapshot, type EgressSnapshot } from "@opencode/util/larpcode-egress-state"
import { decideRoute } from "@opencode/util/larpcode-egress-router"
import { withNoProxyCleared } from "@opencode/util/larpcode-egress-env"
import { HttpProxyAgent } from "http-proxy-agent"
import { HttpsProxyAgent } from "https-proxy-agent"
import { Layer } from "effect"
import { Socket } from "effect/socket"

interface WebSocketOptions extends Socket.WebSocketClientOptions {
  readonly protocols?: string | Array<string>
}

type BunWebSocketConstructor = new (
  url: string,
  options: WebSocketOptions & { readonly proxy?: string | false },
) => globalThis.WebSocket

type Environment = Readonly<Record<string, string | undefined>>

const environmentValue = (environment: Environment, name: string) =>
  environment[name] ?? environment[name.toLowerCase()]

const bypassesProxy = (url: URL, value: string | undefined) => {
  if (!value) return false
  const port = url.port || (url.protocol === "wss:" ? "443" : "80")
  const hostname = url.hostname.toLowerCase()
  return value.split(/[\s,]+/).some((entry) => {
    if (!entry) return false
    if (entry === "*") return true
    const match = entry.match(/^(.+?):(\d+)$/)
    if (match?.[2] && match[2] !== port) return false
    const host = (match?.[1] ?? entry).toLowerCase().replace(/^\*/, "")
    return host.startsWith(".") ? hostname.endsWith(host) : hostname === host
  })
}

const proxy = (value: string | URL, environment: Environment = process.env) => {
  const url = value instanceof URL ? value : new URL(value)
  if (["127.0.0.1", "localhost", "::1"].includes(url.hostname)) return undefined
  if (bypassesProxy(url, environmentValue(environment, "NO_PROXY"))) return undefined
  const protocolProxy = url.protocol === "wss:" ? "WSS_PROXY" : "WS_PROXY"
  const standardProxy = url.protocol === "wss:" ? "HTTPS_PROXY" : "HTTP_PROXY"
  return (
    environmentValue(environment, protocolProxy) ??
    environmentValue(environment, standardProxy) ??
    environmentValue(environment, "ALL_PROXY")
  )
}

/**
 * Select the WebSocket proxy for the current egress snapshot.
 *
 * Direct mode keeps the historical ambient-proxy behavior. In WARP/Tor mode the
 * snapshot decides: tunnel routes use the app-owned loopback endpoint (never
 * ambient proxy variables or NO_PROXY), direct decisions such as loopback,
 * private hosts, or non-Tor hosts bypass ambient proxies, and a selected tunnel
 * that is not ready fails closed with EgressNotReadyError.
 */
const resolveProxy = (
  value: string | URL,
  options: { readonly environment?: Environment; readonly snapshot?: EgressSnapshot } = {},
): string | undefined => {
  const snapshot = options.snapshot ?? getEgressSnapshot()
  if (snapshot.mode === "direct") return proxy(value, options.environment ?? process.env)
  const decision = decideRoute(snapshot.mode, value, snapshot)
  if (decision.reason === "not-ready") throw new EgressNotReadyError(snapshot)
  if (decision.route === "direct") return undefined
  if (decision.route === "warp") {
    const endpoint = snapshot.warp?.httpUrl
    if (!endpoint) throw new EgressNotReadyError(snapshot, "WARP proxy endpoint is missing")
    return endpoint
  }
  const endpoint = snapshot.tor?.httpUrl
  if (!endpoint) throw new EgressNotReadyError(snapshot, "Tor HTTP bridge endpoint is missing")
  return endpoint
}

const constructorOptions = (input: Socket.WebSocketConstructorOptions | undefined): WebSocketOptions =>
  typeof input === "string" || Array.isArray(input) ? { protocols: input } : { headers: input?.headers }

const proxyAgent = (url: string, selectedProxy: string | undefined) => {
  if (!selectedProxy) return undefined
  if (url.startsWith("wss:") || selectedProxy.startsWith("https:")) return new HttpsProxyAgent(selectedProxy)
  return new HttpProxyAgent(selectedProxy)
}

const layer = Layer.succeed(Socket.WebSocketConstructor, (url, input) => {
  const config = constructorOptions(input)
  const snapshot = getEgressSnapshot()
  const selectedProxy = resolveProxy(url, { snapshot })
  const explicitTunnelProxy = snapshot.mode !== "direct" && selectedProxy !== undefined
  const open = () => {
    // Keep trust on the runtime store so NODE_EXTRA_CA_CERTS remains additive.
    if (typeof Bun !== "undefined") {
      // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- Bun extends the browser constructor with handshake and network options.
      const WebSocket = globalThis.WebSocket as unknown as BunWebSocketConstructor
      return new WebSocket(url, {
        headers: config.headers,
        protocols: config.protocols,
        // Inside a tunnel mode, direct decisions (loopback, private hosts, or
        // non-Tor hosts) explicitly disable Bun's ambient proxy lookup.
        ...(snapshot.mode === "direct"
          ? selectedProxy
            ? { proxy: selectedProxy }
            : {}
          : { proxy: selectedProxy ?? false }),
      })
    }

    const native = {
      headers: config.headers,
      agent: proxyAgent(url, selectedProxy),
      // Reject redirects before headers can cross an origin boundary; the caller safely falls back to HTTP.
      followRedirects: false,
    }
    return config.protocols ? new NodeWebSocket(url, config.protocols, native) : new NodeWebSocket(url, native)
  }
  // Bun's WebSocket skips an explicit proxy when ambient NO_PROXY names the
  // host, even though the caller selected a verified tunnel endpoint. Mask every
  // NO_PROXY spelling for the synchronous constructor call only.
  return explicitTunnelProxy ? withNoProxyCleared(open) : open()
})

export const WebSocketConstructor = { layer, proxy, resolveProxy } as const
