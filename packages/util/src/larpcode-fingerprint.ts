// Shared local device fingerprint state. Kept in one util module so the
// deep-reset handler, egress rotation, limit recovery, and curl-impersonate
// profile selection all read/write the same file with the same validation.
// Only the nonce currently drives a wire-visible effect (TLS profile choice);
// UA and clientLabel are retained as local metadata for diagnostics and are
// not injected into official request headers.

import { appendFileSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs"
import { randomBytes } from "node:crypto"
import { dirname, join } from "node:path"
import { diagLogPath, larpcodeGlobalDataDir } from "./larpcode-egress-state.js"

export type DeviceFingerprint = {
  readonly nonce: string
  readonly ua: string
  readonly clientLabel: string
  readonly stamped?: number
}

const UA_POOL = [
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:132.0) Gecko/20100101 Firefox/132.0",
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:132.0) Gecko/20100101 Firefox/132.0",
] as const

export function fingerprintPath(): string {
  return join(larpcodeGlobalDataDir(), "larpcode-fingerprint.json")
}

export function readFingerprint(): Partial<DeviceFingerprint> | undefined {
  try {
    const parsed = JSON.parse(readFileSync(fingerprintPath(), "utf8")) as unknown
    if (!parsed || typeof parsed !== "object") return undefined
    const value = parsed as Record<string, unknown>
    return {
      ...(typeof value.nonce === "string" ? { nonce: value.nonce } : {}),
      ...(typeof value.ua === "string" ? { ua: value.ua } : {}),
      ...(typeof value.clientLabel === "string" ? { clientLabel: value.clientLabel } : {}),
      ...(typeof value.stamped === "number" ? { stamped: value.stamped } : {}),
    }
  } catch {
    return undefined
  }
}

function diagWrite(line: string): void {
  try {
    appendFileSync(diagLogPath(), `${new Date().toISOString()} ${line}\n`, { encoding: "utf8" })
  } catch {
    /* diag write failures must not block rotation */
  }
}

/**
 * Write a fresh fingerprint atomically and verify it landed. Every attempt is
 * logged so a failed write surfaces through the reset response instead of
 * looking like a successful rotation.
 */
export function rotateFingerprint(): DeviceFingerprint & { readonly file: string } | { readonly error: string } {
  const file = fingerprintPath()
  try {
    const nonce = randomBytes(32).toString("hex")
    const uaIdx = randomBytes(1)[0]! % UA_POOL.length
    const ua = UA_POOL[uaIdx]!
    const clientLabel = "oc-" + randomBytes(6).toString("hex")
    const stamped = Date.now()
    mkdirSync(dirname(file), { recursive: true })
    const temp = `${file}.${process.pid}.tmp`
    writeFileSync(temp, JSON.stringify({ nonce, ua, clientLabel, stamped }), { encoding: "utf8" })
    renameSync(temp, file)
    // Verify the write landed - a successful write on Windows can still be
    // shadowed by an AV scanner holding/stalling the file.
    const st = statSync(file)
    diagWrite(
      `[reset-fingerprint] rotated ok nonce=${nonce.slice(0, 12)}. client=${clientLabel} ` +
        `ua="${ua.slice(0, 40)}." file=${file} size=${st.size}`,
    )
    return { nonce, ua, clientLabel, stamped, file }
  } catch (e) {
    const err = (e as Error)?.message ?? String(e)
    diagWrite(`[reset-fingerprint] FAILED file=${file} error=${err}`)
    return { error: err }
  }
}
