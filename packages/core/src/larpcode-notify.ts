// Telegram notification for Tailscale egress exhaustion. Sending is best
// effort: failures never throw, and the dedupe key is only persisted after a
// successful Telegram response so a later attempt can retry. Tokens are never
// logged and are redacted from returned errors.

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { larpcodeDataDir, rawFetch } from "@opencode/util/larpcode-egress-state"

export type TailscaleExhaustedInput = {
  readonly key: string
  readonly exitNodes: readonly string[]
  readonly ips: readonly string[]
}

export type TailscaleNotifyResult = {
  readonly ok: boolean
  readonly sent: boolean
  readonly skipped?: "dedupe" | "missing-config"
  readonly error?: string
}

export type TailscaleNotifyOptions = {
  readonly env?: Record<string, string | undefined>
  readonly fetch?: typeof fetch
  readonly statePath?: string
}

type NotifyState = {
  keys: string[]
}

const MAX_KEYS = 100

export function tailscaleExhaustedKey(exitNodes: readonly string[], ips: readonly string[]): string {
  const nodes = [...new Set(exitNodes.map((value) => value.trim()).filter(Boolean))].sort().join(",")
  const addresses = [...new Set(ips.map((value) => value.trim()).filter(Boolean))].sort().join(",")
  return `tailscale:v1:${nodes}|${addresses}`
}

export function tailscaleNotifyStatePath(): string {
  return join(larpcodeDataDir(), "egress", "tailscale-notify.json")
}

function readState(file: string): NotifyState {
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as { keys?: unknown }
    const keys = Array.isArray(raw.keys)
      ? raw.keys.filter((item): item is string => typeof item === "string" && item.length > 0).slice(0, MAX_KEYS)
      : []
    return { keys }
  } catch {
    return { keys: [] }
  }
}

function writeState(file: string, state: NotifyState): void {
  mkdirSync(dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`
  writeFileSync(temp, JSON.stringify(state, null, 2), { encoding: "utf8", mode: 0o600 })
  renameSync(temp, file)
}

function redact(value: string, token: string): string {
  if (!token) return value
  return value.split(token).join("<redacted>")
}

function messageText(input: TailscaleExhaustedInput): string {
  const nodes = input.exitNodes.length > 0 ? input.exitNodes.join(", ") : "unknown"
  const ips = input.ips.length > 0 ? input.ips.join(", ") : "unknown"
  return [
    "LarpCode Tailscale egress exhausted",
    "",
    "All online Tailscale exit nodes were tried, and their exit IPs are already burned by the free usage limit.",
    `Exit nodes: ${nodes}`,
    `Burned IPs: ${ips}`,
    "",
    "Reset/renew the IP on one of the Tailscale exit nodes manually, then run `larpcode egress rotate` to recover.",
  ].join("\n")
}

export async function notifyTailscaleExhausted(
  input: TailscaleExhaustedInput,
  options: TailscaleNotifyOptions = {},
): Promise<TailscaleNotifyResult> {
  const env = options.env ?? process.env
  const token = env.TELEGRAM_BOT_TOKEN?.trim() ?? ""
  const chatId = env.TELEGRAM_ALLOWED_USER_ID?.trim() || env.TELEGRAM_CHAT_ID?.trim() || ""
  if (!token || !chatId) {
    return { ok: false, sent: false, skipped: "missing-config" }
  }
  const file = options.statePath ?? tailscaleNotifyStatePath()
  const state = readState(file)
  if (state.keys.includes(input.key)) {
    return { ok: true, sent: false, skipped: "dedupe" }
  }
  const fetchImpl = options.fetch ?? rawFetch()
  const body = JSON.stringify({
    chat_id: chatId,
    text: messageText(input),
    disable_web_page_preview: true,
  })
  try {
    const init = {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
      proxy: false,
    } as RequestInit & { proxy: false }
    const response = await fetchImpl(`https://api.telegram.org/bot${token}/sendMessage`, init)
    if (!response.ok) {
      return { ok: false, sent: false, error: `Telegram send failed: HTTP ${response.status}` }
    }
    let accepted = true
    try {
      const parsed = (await response.json()) as { ok?: unknown }
      if (parsed && typeof parsed === "object" && parsed.ok === false) accepted = false
    } catch {
      /* a non-JSON 2xx response is treated as accepted */
    }
    if (!accepted) {
      return { ok: false, sent: false, error: "Telegram send failed: API returned ok=false" }
    }
    const keys = [input.key, ...state.keys.filter((key) => key !== input.key)].slice(0, MAX_KEYS)
    try {
      writeState(file, { keys })
    } catch {
      /* dedupe persistence is best effort */
    }
    return { ok: true, sent: true }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { ok: false, sent: false, error: redact(message, token) }
  }
}

/** Clear persisted notification dedupe keys (used when burned IPs are reset). */
export function resetTailscaleExhaustedNotifications(statePath = tailscaleNotifyStatePath()): void {
  try {
    writeState(statePath, { keys: [] })
  } catch {
    /* best effort */
  }
}
