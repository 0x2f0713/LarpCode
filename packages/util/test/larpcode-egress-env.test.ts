import { describe, expect, test } from "bun:test"
import { withNoProxyCleared, withoutProxyEnv, withUpstreamProxyEnv } from "../src/larpcode-egress-env.js"

describe("tunnel child proxy-environment isolation", () => {
  test("strips uppercase, lowercase, and mixed-case proxy variables while preserving the rest", () => {
    const env = withoutProxyEnv({
      PATH: "C:/bin",
      LARPCODE_EGRESS_OWNER: "desktop",
      HTTPS_PROXY: "http://proxy.corp:3128",
      https_proxy: "http://proxy.corp:3128",
      HTTP_PROXY: "http://proxy.corp:3128",
      http_proxy: "http://proxy.corp:3128",
      ALL_PROXY: "socks5://127.0.0.1:1080",
      all_proxy: "socks5://127.0.0.1:1080",
      NO_PROXY: "api.cloudflareclient.com",
      no_proxy: "api.cloudflareclient.com",
      Https_Proxy: "http://mixed.corp:8080",
      No_Proxy: "localhost",
      EMPTY: undefined,
    })
    expect(env).toEqual({
      PATH: "C:/bin",
      LARPCODE_EGRESS_OWNER: "desktop",
    })
  })

  test("masks every NO_PROXY spelling synchronously and restores exact values on success or throw", () => {
    const env: Record<string, string | undefined> = {
      PATH: "C:/bin",
      NO_PROXY: "api.kilo.ai,localhost",
      no_proxy: "*.opencode.ai",
      No_Proxy: "203.0.113.0/24",
      HTTPS_PROXY: "http://proxy.corp:3128",
    }
    const expected = { ...env }
    let hidden: Record<string, string | undefined> | undefined
    const result = withNoProxyCleared(() => {
      hidden = { ...env }
      return "ok"
    }, env)
    expect(result).toBe("ok")
    expect(hidden).toEqual({ PATH: "C:/bin", HTTPS_PROXY: "http://proxy.corp:3128" })
    expect(env).toEqual(expected)

    expect(() =>
      withNoProxyCleared(() => {
        expect(env.NO_PROXY).toBeUndefined()
        expect(env.no_proxy).toBeUndefined()
        expect(env.No_Proxy).toBeUndefined()
        throw new Error("boom")
      }, env),
    ).toThrow("boom")
    expect(env).toEqual(expected)
  })

  test("masks process.env NO_PROXY variants without disturbing unrelated variables", () => {
    const beforeUpper = process.env.NO_PROXY
    const beforeLower = process.env.no_proxy
    try {
      process.env.NO_PROXY = "api.kilo.ai"
      const expectedUpper = process.env.NO_PROXY
      const expectedLower = process.env.no_proxy
      let inside: { upper?: string; lower?: string; path?: string } = {}
      withNoProxyCleared(() => {
        inside = { upper: process.env.NO_PROXY, lower: process.env.no_proxy, path: process.env.PATH }
      })
      expect(inside.upper).toBeUndefined()
      expect(inside.lower).toBeUndefined()
      expect(inside.path).toBe(process.env.PATH)
      expect(process.env.NO_PROXY).toBe(expectedUpper)
      expect(process.env.no_proxy).toBe(expectedLower)
    } finally {
      if (beforeUpper === undefined) delete process.env.NO_PROXY
      else process.env.NO_PROXY = beforeUpper
      if (beforeLower === undefined) delete process.env.no_proxy
      else process.env.no_proxy = beforeLower
    }
  })

  test("injects the explicit WARP upstream proxy for registration children only", () => {
    const source = {
      PATH: "C:/bin",
      HTTPS_PROXY: "http://ambient:3128",
      http_proxy: "http://ambient:3128",
      NO_PROXY: "localhost",
    }
    expect(withUpstreamProxyEnv("", source)).toEqual({ PATH: "C:/bin" })
    expect(withUpstreamProxyEnv(undefined, source)).toEqual({ PATH: "C:/bin" })
    expect(withUpstreamProxyEnv("http://127.0.0.1:8080", source)).toEqual({
      PATH: "C:/bin",
      HTTPS_PROXY: "http://127.0.0.1:8080",
      https_proxy: "http://127.0.0.1:8080",
    })
  })
})
