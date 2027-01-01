import { afterAll, describe, expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { notifyTailscaleExhausted, tailscaleExhaustedKey } from "@opencode/core/larpcode-notify"

const root = fs.mkdtempSync(path.join(os.tmpdir(), "larpcode-notify-test-"))

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true })
})

function statePath(name: string): string {
  return path.join(root, `${name}.json`)
}

describe("Tailscale exhaustion Telegram notification", () => {
  test("keys identify the exhausted node and IP set deterministically", () => {
    expect(tailscaleExhaustedKey(["OPI5MAX", "FPT-S335"], ["203.0.113.20", "203.0.113.10"])).toBe(
      tailscaleExhaustedKey(["FPT-S335", "OPI5MAX"], ["203.0.113.10", "203.0.113.20"]),
    )
    expect(tailscaleExhaustedKey(["OPI5MAX"], ["203.0.113.20"])).not.toBe(
      tailscaleExhaustedKey(["OPI5MAX"], ["203.0.113.21"]),
    )
  })

  test("sends once per exhausted key, through raw fetch with proxy disabled", async () => {
    const calls: Array<{ url: string; init: Record<string, unknown> }> = []
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init: (init ?? {}) as Record<string, unknown> })
      return Response.json({ ok: true })
    }) as typeof fetch
    const env = { TELEGRAM_BOT_TOKEN: "test-token", TELEGRAM_ALLOWED_USER_ID: "12345" }
    const file = statePath("dedupe")
    const input = {
      key: tailscaleExhaustedKey(["FPT-S335", "OPI5MAX"], ["203.0.113.10", "203.0.113.20"]),
      exitNodes: ["FPT-S335", "OPI5MAX"],
      ips: ["203.0.113.10", "203.0.113.20"],
    }
    const first = await notifyTailscaleExhausted(input, { env, fetch: fetchImpl, statePath: file })
    expect(first).toEqual({ ok: true, sent: true })
    expect(calls).toHaveLength(1)
    expect(calls[0]!.url).toBe("https://api.telegram.org/bottest-token/sendMessage")
    expect(calls[0]!.init).toMatchObject({ method: "POST", proxy: false })
    expect(String(calls[0]!.init.body)).toContain('"chat_id":"12345"')
    expect(String(calls[0]!.init.body)).toContain("FPT-S335")
    expect(String(calls[0]!.init.body)).toContain("203.0.113.10")

    const second = await notifyTailscaleExhausted(input, { env, fetch: fetchImpl, statePath: file })
    expect(second).toEqual({ ok: true, sent: false, skipped: "dedupe" })
    expect(calls).toHaveLength(1)

    const changed = await notifyTailscaleExhausted(
      { ...input, key: tailscaleExhaustedKey(["FPT-S335", "OPI5MAX"], ["203.0.113.10", "203.0.113.21"]) },
      { env, fetch: fetchImpl, statePath: file },
    )
    expect(changed).toEqual({ ok: true, sent: true })
    expect(calls).toHaveLength(2)
  })

  test("falls back to TELEGRAM_CHAT_ID and skips cleanly when Telegram is not configured", async () => {
    let calls = 0
    const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
      calls += 1
      expect(String(init?.body)).toContain('"chat_id":"999"')
      return Response.json({ ok: true })
    }) as typeof fetch
    const sent = await notifyTailscaleExhausted(
      { key: "fallback", exitNodes: ["A"], ips: ["203.0.113.1"] },
      {
        env: { TELEGRAM_BOT_TOKEN: "token", TELEGRAM_CHAT_ID: "999" },
        fetch: fetchImpl,
        statePath: statePath("fallback"),
      },
    )
    expect(sent).toEqual({ ok: true, sent: true })
    expect(calls).toBe(1)

    const missing = await notifyTailscaleExhausted(
      { key: "missing", exitNodes: ["A"], ips: ["203.0.113.1"] },
      { env: {}, fetch: fetchImpl, statePath: statePath("missing") },
    )
    expect(missing).toMatchObject({ ok: false, sent: false, skipped: "missing-config" })
    expect(calls).toBe(1)
  })

  test("does not persist dedupe on a failed Telegram send and redacts the bot token", async () => {
    let calls = 0
    const fetchImpl = (async () => {
      calls += 1
      throw new Error("network failed for test-secret-token")
    }) as typeof fetch
    const file = statePath("failure")
    const options = {
      env: { TELEGRAM_BOT_TOKEN: "test-secret-token", TELEGRAM_ALLOWED_USER_ID: "1" },
      fetch: fetchImpl,
      statePath: file,
    }
    const first = await notifyTailscaleExhausted({ key: "failure", exitNodes: ["A"], ips: ["203.0.113.1"] }, options)
    expect(first.ok).toBe(false)
    expect(first.sent).toBe(false)
    expect(first.error).not.toContain("test-secret-token")
    expect(first.error).toContain("<redacted>")
    expect(fs.existsSync(file)).toBe(false)

    const second = await notifyTailscaleExhausted({ key: "failure", exitNodes: ["A"], ips: ["203.0.113.1"] }, options)
    expect(second.ok).toBe(false)
    expect(calls).toBe(2)
  })

  test("a non-OK Telegram response is retried on the next attempt", async () => {
    let calls = 0
    const fetchImpl = (async () => {
      calls += 1
      return new Response("bad gateway", { status: 502 })
    }) as typeof fetch
    const file = statePath("http-fail")
    const options = {
      env: { TELEGRAM_BOT_TOKEN: "token", TELEGRAM_ALLOWED_USER_ID: "1" },
      fetch: fetchImpl,
      statePath: file,
    }
    expect(await notifyTailscaleExhausted({ key: "http", exitNodes: ["A"], ips: ["203.0.113.1"] }, options)).toMatchObject({
      ok: false,
      sent: false,
    })
    expect(fs.existsSync(file)).toBe(false)
    expect(calls).toBe(1)
    expect(await notifyTailscaleExhausted({ key: "http", exitNodes: ["A"], ips: ["203.0.113.1"] }, options)).toMatchObject({
      ok: false,
      sent: false,
    })
    expect(calls).toBe(2)
  })
})
