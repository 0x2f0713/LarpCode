export * as LarpcodeGoRolloverPlugin from "./larpcode-go-rollover.js"

// OpenCode Go rollovers.
//
// A Go refusal is account-scoped: rotating the exit IP (auto-reset) cannot restore
// it, and the runner deliberately fails the step without retry. The free pool is
// keyless and independent, so when a Go model is refused the session switches to a
// free model and continues there. The original Go model is restored once the
// reported window resets, and the rollover survives restarts in a small state file.
//
// Auto-reset keeps skipping Go limits: this plugin is the second, model-level lane.

import { define, type Context as PluginContext } from "@opencode/plugin/effect/plugin"
import type { SessionHooks } from "@opencode/plugin/effect/session"
import { Model } from "@opencode/schema/model"
import { Provider } from "@opencode/schema/provider"
import * as LarpcodeSettings from "@opencode/util/larpcode-settings"
import { larpcodeDataDir, writeDiag } from "@opencode/util/larpcode-egress-state"
import { Effect } from "effect"
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { isFreeModel } from "../larpcode-abliterated.js"
import { SessionExecution } from "../session/execution.js"

export const GO_PROMPT_TEXT = "continue"
const STATE_FILE = "go-rollover.json"
const MAX_ENTRIES = 200
const MAX_ENTRY_AGE_MS = 30 * 24 * 60 * 60_000
const DEFAULT_SETTLE_WAIT_MS = 120_000
const DEFAULT_SETTLE_POLL_MS = 50
const ONE_HOUR_MS = 60 * 60_000
const ONE_DAY_MS = 24 * ONE_HOUR_MS

type ModelRef = {
  readonly providerID: string
  readonly id: string
  readonly variant?: string
}

type Entry = {
  readonly original: ModelRef
  readonly fallback: ModelRef
  readonly fallbackName?: string
  readonly resetAt: number
  readonly createdAt: number
  readonly limitName?: string
  readonly lastContinueAt?: number
}

type Store = {
  readonly version: 1
  readonly sessions: Record<string, Entry>
}

type Timing = {
  readonly settleWaitMs: number
  readonly settlePollMs: number
}

const DEFAULT_TIMING: Timing = {
  settleWaitMs: DEFAULT_SETTLE_WAIT_MS,
  settlePollMs: DEFAULT_SETTLE_POLL_MS,
}

let timing: Timing = { ...DEFAULT_TIMING }
const rolling = new Set<string>()

export type GoRolloverTestOverrides = {
  readonly timing?: Partial<Timing>
}

function filePath(): string {
  return join(larpcodeDataDir(), STATE_FILE)
}

function refKey(ref: ModelRef): string {
  return `${ref.providerID}/${ref.id}${ref.variant ? `#${ref.variant}` : ""}`
}

function sameRef(a: ModelRef | undefined, b: ModelRef | undefined): boolean {
  return !!a && !!b && refKey(a) === refKey(b)
}

function normalizeRef(ref: Model.Ref | ModelRef | undefined | null): ModelRef | undefined {
  if (!ref) return undefined
  const providerID = String(ref.providerID)
  const id = String((ref as { id?: string }).id ?? (ref as { modelID?: string }).modelID)
  if (!providerID || !id) return undefined
  const variant = (ref as { variant?: string }).variant
  return variant ? { providerID, id, variant } : { providerID, id }
}

function toRef(ref: ModelRef): Model.Ref {
  return Model.Ref.make({
    providerID: Provider.ID.make(ref.providerID),
    id: Model.ID.make(ref.id),
    ...(ref.variant ? { variant: Model.VariantID.make(ref.variant) } : {}),
  })
}

function sanitizeRef(value: unknown): ModelRef | undefined {
  if (!value || typeof value !== "object") return undefined
  const record = value as Record<string, unknown>
  const providerID = typeof record.providerID === "string" ? record.providerID : undefined
  const id = typeof record.id === "string" ? record.id : undefined
  const variant = typeof record.variant === "string" ? record.variant : undefined
  if (!providerID || !id) return undefined
  return variant ? { providerID, id, variant } : { providerID, id }
}

function sanitizeEntry(value: unknown): Entry | undefined {
  if (!value || typeof value !== "object") return undefined
  const record = value as Record<string, unknown>
  const original = sanitizeRef(record.original)
  const fallback = sanitizeRef(record.fallback)
  const resetAt = typeof record.resetAt === "number" && Number.isFinite(record.resetAt) ? record.resetAt : undefined
  const createdAt =
    typeof record.createdAt === "number" && Number.isFinite(record.createdAt) ? record.createdAt : undefined
  if (!original || !fallback || resetAt === undefined || createdAt === undefined) return undefined
  const limitName = typeof record.limitName === "string" ? record.limitName : undefined
  const fallbackName = typeof record.fallbackName === "string" ? record.fallbackName : undefined
  const lastContinueAt =
    typeof record.lastContinueAt === "number" && Number.isFinite(record.lastContinueAt)
      ? record.lastContinueAt
      : undefined
  return {
    original,
    fallback,
    ...(fallbackName ? { fallbackName } : {}),
    resetAt,
    createdAt,
    ...(limitName ? { limitName } : {}),
    ...(lastContinueAt !== undefined ? { lastContinueAt } : {}),
  }
}

function sanitizeStore(raw: unknown): Store {
  if (!raw || typeof raw !== "object") return { version: 1, sessions: {} }
  const record = raw as Record<string, unknown>
  const sessions: Record<string, Entry> = {}
  if (record.sessions && typeof record.sessions === "object") {
    for (const [sessionID, value] of Object.entries(record.sessions as Record<string, unknown>)) {
      if (!sessionID) continue
      const entry = sanitizeEntry(value)
      if (entry) sessions[sessionID] = entry
    }
  }
  return { version: 1, sessions }
}

function readStore(): Store {
  try {
    return sanitizeStore(JSON.parse(readFileSync(filePath(), "utf8")) as unknown)
  } catch {
    return { version: 1, sessions: {} }
  }
}

// Cross-process RMW guard: desktop service and `larpcode serve` share this
// state file under shared XDG roots. A best-effort spin lock (stale after
// 2 s) serializes read-modify-write so concurrent puts don't lose entries.
const LOCK_STALE_MS = 2_000

function withStoreLock<T>(fn: () => T): T {
  const lock = `${filePath()}.lock`
  const token = `${process.pid}-${Date.now()}`
  let acquired = false
  for (let attempt = 0; attempt < 50 && !acquired; attempt += 1) {
    try {
      writeFileSync(lock, token, { encoding: "utf8", mode: 0o600, flag: "wx" })
      acquired = true
    } catch {
      try {
        const { mtimeMs } = statSync(lock)
        if (Date.now() - mtimeMs > LOCK_STALE_MS) rmSync(lock, { force: true })
      } catch {
        /* holder just released */
      }
      // brief spin without timers (sync context)
      const until = Date.now() + 4
      while (Date.now() < until) {
        /* spin */
      }
    }
  }
  try {
    return fn()
  } finally {
    if (acquired) {
      try {
        if (readFileSync(lock, "utf8") === token) rmSync(lock, { force: true })
      } catch {
        /* already gone */
      }
    }
  }
}

function writeStore(store: Store): void {
  try {
    const target = filePath()
    mkdirSync(join(target, ".."), { recursive: true, mode: 0o700 })
    const temp = `${target}.${process.pid}.tmp`
    writeFileSync(temp, JSON.stringify(store, null, 2), { encoding: "utf8", mode: 0o600 })
    renameSync(temp, target)
  } catch (error) {
    writeDiag(`[go-rollover] could not persist state: ${String(error)}`)
  }
}

function entryFor(sessionID: string): Entry | undefined {
  return readStore().sessions[sessionID]
}

function putEntry(sessionID: string, entry: Entry): void {
  return withStoreLock(() => putEntryLocked(sessionID, entry))
}

function putEntryLocked(sessionID: string, entry: Entry): void {
  const store = readStore()
  const sessions: Record<string, Entry> = { ...store.sessions, [sessionID]: entry }
  const now = Date.now()
  const pruned = Object.entries(sessions)
    .filter(([, value]) => now - value.createdAt <= MAX_ENTRY_AGE_MS || value.resetAt > now)
    .sort((a, b) => b[1].createdAt - a[1].createdAt)
    .slice(0, MAX_ENTRIES)
  writeStore({ version: 1, sessions: Object.fromEntries(pruned) })
}

function removeEntry(sessionID: string): void {
  return withStoreLock(() => removeEntryLocked(sessionID))
}

function removeEntryLocked(sessionID: string): void {
  const store = readStore()
  if (!store.sessions[sessionID]) return
  const sessions = { ...store.sessions }
  delete sessions[sessionID]
  if (Object.keys(sessions).length === 0) {
    try {
      rmSync(filePath(), { force: true })
      return
    } catch (error) {
      writeDiag(`[go-rollover] could not remove rollover state: ${String(error)}`)
    }
  }
  writeStore({ version: 1, sessions })
}

function parseLimitName(body: string): string | undefined {
  return /"limitName"\s*:\s*"([^"]+)"/.exec(body)?.[1]
}

/** The window the Console reports, in milliseconds. `retry-after` is authoritative; this is the fallback. */
function resetWindowMs(limitName: string | undefined): number {
  const value = limitName?.toLowerCase() ?? ""
  if (/(^|[^a-z])5\s*(hour|hours|hr|hrs)([^a-z]|$)/.test(value)) return 5 * ONE_HOUR_MS
  if (/(^|[^a-z])week/.test(value)) return 7 * ONE_DAY_MS
  if (/(^|[^a-z])month/.test(value)) return 30 * ONE_DAY_MS
  if (/(^|[^a-z])hour/.test(value)) return ONE_HOUR_MS
  return ONE_HOUR_MS
}

function parseRetryAfter(response: Response, limitName: string | undefined): number {
  const headers = response.headers
  const millis = headers.get("retry-after-ms")
  if (millis !== undefined) {
    const value = Number(millis)
    if (Number.isFinite(value) && value > 0) return value
  }
  const value = headers.get("retry-after")
  if (value) {
    const seconds = Number(value)
    if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000)
    const date = Date.parse(value)
    if (!Number.isNaN(date)) return Math.max(0, date - Date.now())
  }
  return resetWindowMs(limitName)
}

function isGoRefusal(body: string, model: ModelRef | undefined, url: string): boolean {
  if (!/GoUsageLimitError/.test(body)) return false
  if (!model) return false
  if (model.providerID === "opencode-go") return true
  try {
    const parsed = new URL(url)
    return parsed.hostname === "opencode.ai" && parsed.pathname.includes("/inference/go/")
  } catch {
    return false
  }
}

function pickFree(models: readonly Model.Info[]): Model.Info | undefined {
  // The anonymous opencode pool first, then the keyless LarpCode pool.
  for (const providerID of ["opencode", "larpcode"] as const) {
    const found = models.find((model) => model.providerID === providerID && isFreeModel(model))
    if (found) return found
  }
  return undefined
}

function rolloverNote(entry: Entry): string {
  const when = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(
    new Date(entry.resetAt),
  )
  const limit = entry.limitName ? ` (${entry.limitName})` : ""
  return (
    `OpenCode Go${limit} usage limit reached. Switched to ${entry.fallbackName ?? entry.fallback.id}` +
    ` (free) until it resets at ${when}.`
  )
}

type RolloverServices = {
  readonly ctx: PluginContext
  readonly execution: SessionExecution.Interface
}

async function readActive(sessionID: string, execution: SessionExecution.Interface): Promise<boolean> {
  try {
    const active = await Effect.runPromise(execution.active)
    return active.has(sessionID as never)
  } catch {
    return true
  }
}

async function continueWhenIdle(services: RolloverServices, sessionID: string, entry: Entry): Promise<void> {
  const { ctx, execution } = services
  const deadline = Date.now() + timing.settleWaitMs
  while (Date.now() < deadline) {
    if (await readActive(sessionID, execution)) {
      await new Promise((resolve) => setTimeout(resolve, Math.max(1, timing.settlePollMs)))
      continue
    }
    const current = await Effect.runPromise(ctx.session.get({ sessionID: sessionID as never })).catch(() => undefined)
    if (!current) {
      removeEntry(sessionID)
      return
    }
    const model = normalizeRef(current.model)
    const fresh = entryFor(sessionID)
    if (!fresh) return
    if (!sameRef(model, fresh.fallback)) {
      // The session left the free lane on its own (or the user switched away).
      removeEntry(sessionID)
      return
    }
    if (Date.now() >= fresh.resetAt) {
      await Effect.runPromise(restore(services, sessionID, fresh)).catch(() => undefined)
      return
    }
    await Effect.runPromise(
      ctx.session.synthetic({
        sessionID: sessionID as never,
        text: rolloverNote(fresh),
        metadata: { source: "larpcode-go-rollover", kind: "rollover" },
      }),
    ).catch(() => undefined)
    await Effect.runPromise(ctx.session.prompt({ sessionID: sessionID as never, text: GO_PROMPT_TEXT })).catch(
      (error: unknown) => {
        writeDiag(`[go-rollover] continue prompt failed for ${sessionID}: ${String(error)}`)
      },
    )
    putEntry(sessionID, { ...fresh, lastContinueAt: Date.now() })
    return
  }
  writeDiag(`[go-rollover] continue timed out for ${sessionID} while the step was still active`)
}

const restore = (services: RolloverServices, sessionID: string, entry: Entry): Effect.Effect<void> =>
  Effect.gen(function* () {
    const { ctx } = services
    const current = yield* ctx.session
      .get({ sessionID: sessionID as never })
      .pipe(Effect.catch(() => Effect.succeed(undefined)))
    if (!current) {
      removeEntry(sessionID)
      return
    }
    const model = normalizeRef(current.model)
    if (!sameRef(model, entry.fallback)) {
      // Already on another lane (or back on Go): the rollover is no longer relevant.
      removeEntry(sessionID)
      return
    }
    const switched = yield* ctx.session
      .switchModel({ sessionID: sessionID as never, model: toRef(entry.original) })
      .pipe(Effect.match({ onFailure: () => false, onSuccess: () => true }))
    if (!switched) {
      // Keep the entry so the next prompt retries the restore instead of
      // stranding the session on the free lane forever.
      writeDiag(`[go-rollover] restore failed for ${sessionID}; will retry on next prompt`)
      return
    }
    removeEntry(sessionID)
    writeDiag(`[go-rollover] restored ${sessionID} to ${refKey(entry.original)} after ${entry.resetAt}`)
  })

const asyncRestore = (services: RolloverServices, sessionID: string, entry: Entry): void => {
  Effect.runPromise(restore(services, sessionID, entry)).catch(() => undefined)
}

const restoreTimers = new Map<string, ReturnType<typeof setTimeout>>()

/** Restore at `resetAt` even while the session is idle; prompt hooks remain
 * a backstop. Re-armed on every rollover for the same session. */
export function scheduleRestore(services: RolloverServices, sessionID: string, entry: Entry): void {
  const existing = restoreTimers.get(sessionID)
  if (existing) clearTimeout(existing)
  const delay = Math.max(0, entry.resetAt - Date.now())
  if (delay > 2_147_483_647) return
  const timer = setTimeout(() => {
    restoreTimers.delete(sessionID)
    const fresh = entryFor(sessionID)
    if (fresh && fresh.resetAt === entry.resetAt) asyncRestore(services, sessionID, fresh)
  }, delay)
  timer.unref?.()
  restoreTimers.set(sessionID, timer)
}

export const Plugin = define({
  id: "larpcode.go-rollover",
  effect: Effect.fn("LarpcodeGoRolloverPlugin")(function* (ctx) {
    const execution = yield* SessionExecution.Service
    const services: RolloverServices = { ctx, execution }

    const httpResponse = (event: SessionHooks["http.response"]) =>
      Effect.gen(function* () {
        if (event.kind !== undefined && event.kind !== "primary") return
        const sessionID = String(event.sessionID)
        if (!sessionID) return
        const model = normalizeRef(event.model)
        if (!model) return

        const body = yield* Effect.promise(() => event.response.clone().text()).pipe(
          Effect.catch(() => Effect.succeed("")),
        )
        if (!isGoRefusal(body, model, event.request.url)) return

        if (!LarpcodeSettings.resolved().goFallback) {
          writeDiag(`[go-rollover] ignored Go limit for ${sessionID}: goFallback is off`)
          return
        }

        const entry = entryFor(sessionID)
        if (entry) {
          if (sameRef(model, entry.fallback)) {
            if (Date.now() >= entry.resetAt) {
              // The window is over: switch back before this refusal matters again.
              asyncRestore(services, sessionID, entry)
            }
            // Already rolled over: one rollover per window, even if another 429 arrives.
            return
          }
          // A different model was selected (or the session is back on Go): drop the stale lane.
          removeEntry(sessionID)
        }
        if (rolling.has(sessionID)) return
        rolling.add(sessionID)

        try {
          const models = yield* ctx.model.list({ types: ["chat"] })
          const free = pickFree(models.data)
          if (!free) {
            writeDiag(`[go-rollover] no free model available for ${sessionID}`)
            return
          }
          const fallback: ModelRef = {
            providerID: free.providerID,
            id: free.id,
          }
          const limitName = parseLimitName(body)
          const resetAt = Date.now() + parseRetryAfter(event.response, limitName)
          const next: Entry = {
            original: model,
            fallback,
            fallbackName: free.name,
            resetAt,
            createdAt: Date.now(),
            ...(limitName ? { limitName } : {}),
          }
          // Persist before switching so a crash mid-rollover still leaves the lane recorded.
          putEntry(sessionID, next)
          yield* ctx.session.switchModel({ sessionID: sessionID as never, model: toRef(fallback) }).pipe(
            Effect.catch((error: unknown) =>
              Effect.sync(() => {
                rolling.delete(sessionID)
                writeDiag(`[go-rollover] switch failed for ${sessionID}: ${String(error)}`)
              }),
            ),
          )
          if (rolling.has(sessionID)) rolling.delete(sessionID)
          scheduleRestore(services, sessionID, next)
          void continueWhenIdle(services, sessionID, next).catch((error: unknown) => {
            writeDiag(`[go-rollover] rollover runner failed for ${sessionID}: ${String(error)}`)
          })
        } finally {
          rolling.delete(sessionID)
        }
      }).pipe(
        Effect.catch((error: unknown) => Effect.sync(() => writeDiag(`[go-rollover] hook failed: ${String(error)}`))),
      )

    const prompt = (event: SessionHooks["prompt"]) =>
      Effect.gen(function* () {
        const sessionID = String(event.sessionID)
        if (!sessionID) return
        const entry = entryFor(sessionID)
        if (!entry) return
        const current = yield* ctx.session.get({ sessionID: sessionID as never }).pipe(
          Effect.map((info) => normalizeRef(info.model)),
          Effect.catch(() => Effect.succeed(undefined)),
        )
        if (!current) return
        if (sameRef(current, entry.fallback)) {
          if (Date.now() >= entry.resetAt) asyncRestore(services, sessionID, entry)
          return
        }
        // On Go again, or on an unrelated model the user picked: the lane is stale.
        removeEntry(sessionID)
        writeDiag(`[go-rollover] cleared ${sessionID}: now on ${refKey(current)}`)
      }).pipe(
        Effect.catch((error: unknown) =>
          Effect.sync(() => writeDiag(`[go-rollover] prompt hook failed: ${String(error)}`)),
        ),
      )

    yield* ctx.session.hook("http.response", httpResponse)
    yield* ctx.session.hook("prompt", prompt)
  }),
})

/** Test seam: clear module timers without touching processes or sessions. */
export function _resetGoRolloverForTests(overrides: GoRolloverTestOverrides = {}): void {
  timing = { ...DEFAULT_TIMING, ...overrides.timing }
  rolling.clear()
}
