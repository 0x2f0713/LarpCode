// Proxy environment isolation for app-scoped tunnel processes.
//
// The user's proxy environment is for Direct requests and dependency downloads
// only. Tunnel sidecars (`usque`, `wgcf`, `wireproxy`, `tor`) run inside the
// tunnel route and must not inherit it: Go's net/http otherwise sends
// Cloudflare registration through an ambient or stale HTTP proxy, which can
// answer the HTTPS request with plain HTTP ("http: server gave HTTP response to
// HTTPS client"). Strip every proxy/NO_PROXY spelling, case-insensitively for
// Windows environments.

const PROXY_ENV_KEYS = new Set(["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY"])

/** Copy an environment without HTTP(S)/ALL/NO proxy variables. */
export function withoutProxyEnv(env: Record<string, string | undefined> = process.env): Record<string, string> {
  const result: Record<string, string> = {}
  for (const [key, value] of Object.entries(env)) {
    if (typeof value !== "string" || PROXY_ENV_KEYS.has(key.toUpperCase())) continue
    result[key] = value
  }
  return result
}

function isNoProxyKey(key: string): boolean {
  return key.toUpperCase() === "NO_PROXY"
}

/**
 * Run a synchronous callback with every spelling of `NO_PROXY` / `no_proxy`
 * removed from the environment, then restore the original definitions
 * exactly in `finally`.
 *
 * Bun's fetch (and WebSocket) consult ambient `NO_PROXY` even when an explicit
 * `proxy` option is supplied: a matching entry makes the runtime skip the
 * explicit proxy and attempt a direct connection instead - a tunnel leak.
 * Tunnel dispatch masks the variable for the synchronous call only so
 * concurrent direct-mode requests still see the user's environment.
 */
export function withNoProxyCleared<T>(
  fn: () => T,
  env: Record<string, string | undefined> = process.env,
): T {
  const saved: Array<[string, string]> = []
  for (const key of Object.keys(env)) {
    if (!isNoProxyKey(key)) continue
    const value = env[key]
    if (typeof value === "string") saved.push([key, value])
    delete env[key]
  }
  try {
    return fn()
  } finally {
    for (const key of Object.keys(env)) {
      if (isNoProxyKey(key)) delete env[key]
    }
    for (const [key, value] of saved) env[key] = value
  }
}

/**
 * Registration-only environment for `wgcf register` / `usque register`. The
 * tunnel children stay on `withoutProxyEnv`; only the one-shot registration
 * child may use the user's explicit WARP upstream proxy so a blocked
 * registration endpoint can still be reached.
 */
export function withUpstreamProxyEnv(
  proxy: string | undefined,
  env: Record<string, string | undefined> = process.env,
): Record<string, string> {
  const result = withoutProxyEnv(env)
  const value = proxy?.trim()
  if (!value) return result
  result.HTTPS_PROXY = value
  result.https_proxy = value
  return result
}
