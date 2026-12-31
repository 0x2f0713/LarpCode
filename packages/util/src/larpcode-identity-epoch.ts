// Persisted per-exit identity generations.
//
// A new exit IP already starts a new request-identity epoch. WARP can rotate
// and return the same address, though, and a confirmed free-limit response
// should still make the next attempt present fresh session/cache identifiers
// instead of retrying the same quota bucket forever. Each accepted limit bumps
// a small persisted counter for the canonical exit identity; the identity
// plugin folds it into its hash epoch. State lives under
// `<data>/larpcode/egress/identity-generations.json` so it survives restarts.

import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { canonicalEgressIdentity } from "./larpcode-egress-identity.js"
import { larpcodeDataDir } from "./larpcode-egress-state.js"

const MAX_IDENTITIES = 64

type Entry = {
  readonly generation: number
  readonly at: number
}

let cachedPath: string | undefined
let cache = new Map<string, Entry>()

function storePath(): string {
  return join(larpcodeDataDir(), "egress", "identity-generations.json")
}

function identityOf(ip: string | undefined | null): string {
  if (typeof ip !== "string") return ""
  return canonicalEgressIdentity(ip) || ip.trim()
}

function load(): Map<string, Entry> {
  const file = storePath()
  if (cachedPath === file) return cache
  cachedPath = file
  cache = new Map()
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as unknown
    if (!parsed || typeof parsed !== "object") return cache
    const entries: Array<[string, Entry]> = []
    for (const [identity, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!value || typeof value !== "object") continue
      const record = value as Partial<Entry>
      if (typeof record.generation !== "number" || !Number.isFinite(record.generation)) continue
      const generation = Math.max(0, Math.floor(record.generation))
      if (generation === 0) continue
      const at = typeof record.at === "number" && Number.isFinite(record.at) ? record.at : 0
      const canonical = identityOf(identity)
      if (!canonical) continue
      entries.push([canonical, { generation, at }])
    }
    entries.sort((a, b) => a[1].at - b[1].at)
    for (const [identity, entry] of entries.slice(-MAX_IDENTITIES)) cache.set(identity, entry)
  } catch {
    /* missing/corrupt state starts at generation zero */
  }
  return cache
}

function persist(map: Map<string, Entry>): void {
  const file = storePath()
  try {
    mkdirSync(dirname(file), { recursive: true })
    const temp = `${file}.${process.pid}.tmp`
    writeFileSync(temp, JSON.stringify(Object.fromEntries(map)), { encoding: "utf8" })
    renameSync(temp, file)
  } catch {
    /* persistence is best effort; the in-memory generation still rotates */
  }
}

/** Canonical exit identity plus its persisted generation suffix (if any). */
export function egressIdentityEpoch(ip: string | undefined | null): string {
  const identity = identityOf(ip)
  if (!identity) return ""
  const generation = load().get(identity)?.generation ?? 0
  return generation > 0 ? `${identity}\u0000g${generation}` : identity
}

/** Advance the identity generation for an exit and persist it. Returns 0 without an identity. */
export function bumpEgressIdentityGeneration(ip: string | undefined | null, now = Date.now()): number {
  const identity = identityOf(ip)
  if (!identity) return 0
  const map = load()
  const next = (map.get(identity)?.generation ?? 0) + 1
  map.delete(identity)
  map.set(identity, { generation: next, at: now })
  while (map.size > MAX_IDENTITIES) {
    const oldest = map.keys().next().value
    if (oldest === undefined) break
    map.delete(oldest)
  }
  persist(map)
  return next
}

export function resetEgressIdentityGenerationsForTests(): void {
  const file = storePath()
  cachedPath = file
  cache = new Map()
  try {
    rmSync(file, { force: true })
  } catch {
    /* ignore test cleanup failures */
  }
}
