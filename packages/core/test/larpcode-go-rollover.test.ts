import { afterAll, beforeEach, describe, expect, test } from "bun:test"
import { Effect } from "effect"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

const root = fs.mkdtempSync(path.join(os.tmpdir(), "larpcode-go-rollover-test-"))
const envKeys = ["XDG_DATA_HOME", "LARPCODE_GO_FALLBACK"] as const
const saved = Object.fromEntries(envKeys.map((key) => [key, process.env[key]])) as Record<
  (typeof envKeys)[number],
  string | undefined
>
process.env.XDG_DATA_HOME = root
for (const key of envKeys.slice(1)) delete process.env[key]

const plugin = await import("@opencode/core/plugin/larpcode-go-rollover")
const { SessionExecution } = await import("@opencode/core/session/execution")

const settingsPath = path.join(root, "opencode", "larpcode-settings.json")
const statePath = path.join(root, "opencode", "larpcode", "go-rollover.json")

type FakeRef = { providerID: string; id: string; variant?: string }
type FakeModel = FakeRef & { name: string; cost: { input: number; output: number } }

const models: FakeModel[] = []
const sessions = new Map<string, { model?: FakeRef }>()
const switches: Array<{ sessionID: string; model: FakeRef }> = []
const prompts: Array<{ sessionID: string; text: string }> = []
const synthetics: Array<{ sessionID: string; text: string }> = []
let active = new Set<string>()
const handlers = new Map<string, (event: any) => Effect.Effect<void, never, never>>()

const goModel: FakeModel = {
  providerID: "opencode-go",
  id: "glm-5-go",
  name: "GLM-5 Go",
  cost: { input: 1, output: 1 },
}
const opencodeFree: FakeModel = {
  providerID: "opencode",
  id: "big-pickle",
  name: "Big Pickle",
  cost: { input: 0, output: 0 },
}
const larpcodeFree: FakeModel = { providerID: "larpcode", id: "free", name: "Free", cost: { input: 0, output: 0 } }

const fakeContext = {
  session: {
    hook: (name: string, fn: (event: any) => Effect.Effect<void, never, never>) => {
      handlers.set(name, fn)
      return Effect.void
    },
    get: (input: { sessionID: string }) => {
      const session = sessions.get(String(input.sessionID))
      if (!session) return Effect.fail(new Error(`session not found: ${input.sessionID}`))
      return Effect.succeed({ id: input.sessionID, model: session.model })
    },
    switchModel: (input: { sessionID: string; model: FakeRef }) => {
      switches.push({ sessionID: input.sessionID, model: input.model })
      const session = sessions.get(input.sessionID)
      if (session) session.model = { ...input.model }
      return Effect.succeed(undefined)
    },
    prompt: (input: { sessionID: string; text: string }) => {
      prompts.push({ sessionID: input.sessionID, text: input.text })
      return Effect.succeed({})
    },
    synthetic: (input: { sessionID: string; text: string }) => {
      synthetics.push({ sessionID: input.sessionID, text: input.text })
      return Effect.succeed({})
    },
  },
  model: {
    list: () => Effect.succeed({ data: models.map((model) => ({ ...model })) }),
  },
}

const execution = {
  active: Effect.sync(() => active),
}

async function register() {
  await Effect.runPromise(
    Effect.scoped(plugin.Plugin.effect(fakeContext as never)).pipe(
      Effect.provideService(SessionExecution.Service, execution as never),
    ),
  )
}

function goResponse(
  sessionID: string,
  model: FakeRef = { providerID: "opencode-go", id: "glm-5-go" },
  body = goBody(),
) {
  return {
    sessionID,
    kind: "primary",
    model,
    request: new Request("https://opencode.ai/inference/go/openai/v1/chat/completions", { method: "POST" }),
    response: new Response(body, { status: 429, headers: { "retry-after": "3600" } }),
  }
}

function goBody(limitName = "5 hour") {
  return JSON.stringify({
    type: "error",
    error: { type: "GoUsageLimitError", message: "Go usage limit exceeded" },
    metadata: { workspace: "wrk_go_limit", limitName },
  })
}

async function runResponse(event: unknown) {
  await Effect.runPromise(handlers.get("http.response")!(event as never))
}

async function runPrompt(sessionID: string) {
  await Effect.runPromise(handlers.get("prompt")!({ sessionID } as never))
}

async function waitFor(check: () => boolean, label = "condition", timeoutMs = 3_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (check()) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  if (check()) return
  throw new Error(`timed out waiting for ${label}`)
}

function seedState(entry: unknown) {
  fs.mkdirSync(path.dirname(statePath), { recursive: true })
  fs.writeFileSync(statePath, JSON.stringify({ version: 1, sessions: { ses_chat: entry } }), "utf8")
}

function readState(): any {
  return JSON.parse(fs.readFileSync(statePath, "utf8"))
}

afterAll(() => {
  for (const key of envKeys) {
    if (saved[key] === undefined) delete process.env[key]
    else process.env[key] = saved[key]
  }
  fs.rmSync(root, { recursive: true, force: true })
})

beforeEach(async () => {
  handlers.clear()
  sessions.clear()
  switches.length = 0
  prompts.length = 0
  synthetics.length = 0
  active = new Set(["ses_chat"])
  models.length = 0
  models.push(goModel, opencodeFree, larpcodeFree)
  sessions.set("ses_chat", { model: { providerID: "opencode-go", id: "glm-5-go" } })
  fs.rmSync(settingsPath, { force: true })
  fs.rmSync(statePath, { force: true })
  for (const key of envKeys.slice(1)) delete process.env[key]
  process.env.XDG_DATA_HOME = root
  plugin._resetGoRolloverForTests({ timing: { settlePollMs: 5, settleWaitMs: 3_000 } })
  await register()
})

describe("Go usage limit rollover", () => {
  test("rolls over to the free pool, notes it, and continues after the step settles", async () => {
    await runResponse(goResponse("ses_chat"))

    await waitFor(() => switches.length === 1, "model switch")
    expect(switches[0]?.sessionID).toBe("ses_chat")
    expect(switches[0]?.model).toEqual({ providerID: "opencode", id: "big-pickle" })
    expect(sessions.get("ses_chat")?.model).toEqual({ providerID: "opencode", id: "big-pickle" })

    const entry = readState().sessions.ses_chat
    expect(entry.original).toEqual({ providerID: "opencode-go", id: "glm-5-go" })
    expect(entry.fallback).toEqual({ providerID: "opencode", id: "big-pickle" })
    expect(entry.limitName).toBe("5 hour")
    expect(entry.resetAt).toBeGreaterThan(Date.now() + 3_500_000)
    expect(entry.resetAt).toBeLessThanOrEqual(Date.now() + 3_600_000)
    // The step has not settled yet: no continue prompt.
    expect(prompts).toHaveLength(0)

    active.delete("ses_chat")
    await waitFor(() => prompts.length === 1, "continue prompt")
    expect(prompts[0]).toEqual({ sessionID: "ses_chat", text: "continue" })
    expect(
      synthetics.some((note) => note.text.includes("Switched to Big Pickle") && note.text.includes("5 hour")),
    ).toBe(true)
    expect(readState().sessions.ses_chat.lastContinueAt).toBeGreaterThan(0)
  })

  test("prefers an opencode free model and falls back to the larpcode pool", async () => {
    models.length = 0
    models.push(goModel, larpcodeFree)
    await runResponse(goResponse("ses_chat"))
    await waitFor(() => switches.length === 1, "model switch to larpcode free")
    expect(switches[0]?.model).toEqual({ providerID: "larpcode", id: "free" })

    active.delete("ses_chat")
    await waitFor(() => prompts.length === 1, "continue prompt")
    switches.length = 0
    // The larpcode lane is already active; a second refusal on it is not a new rollover.
    await runResponse(goResponse("ses_chat", { providerID: "larpcode", id: "free" }))
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(switches).toHaveLength(0)
  })

  test("does nothing when the free fallback is disabled", async () => {
    process.env.LARPCODE_GO_FALLBACK = "0"
    await runResponse(goResponse("ses_chat"))
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(switches).toHaveLength(0)
    expect(prompts).toHaveLength(0)
    expect(fs.existsSync(statePath)).toBe(false)
  })

  test("does nothing when no free model is available", async () => {
    models.length = 0
    models.push(goModel)
    await runResponse(goResponse("ses_chat"))
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(switches).toHaveLength(0)
    expect(prompts).toHaveLength(0)
    expect(fs.existsSync(statePath)).toBe(false)
  })

  test("ignores free-pool and non-primary refusals", async () => {
    const freeBody = JSON.stringify({ error: { type: "FreeUsageLimitError" } })
    await runResponse(goResponse("ses_chat", { providerID: "opencode", id: "big-pickle" }, freeBody))
    await runResponse({ ...goResponse("ses_chat"), kind: "title" })
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(switches).toHaveLength(0)
    expect(prompts).toHaveLength(0)
  })

  test("rolls over once per window even if another refusal arrives", async () => {
    await runResponse(goResponse("ses_chat"))
    await waitFor(() => switches.length === 1, "first rollover")
    // The session is now on the free model; a second refusal must not re-roll or re-prompt.
    await runResponse(goResponse("ses_chat", { providerID: "opencode", id: "big-pickle" }))
    active.delete("ses_chat")
    await waitFor(() => prompts.length === 1, "continue prompt")
    expect(switches).toHaveLength(1)
    expect(prompts).toHaveLength(1)
  })

  test("restores Go on the next prompt once the window reset and clears the state", async () => {
    seedState({
      original: { providerID: "opencode-go", id: "glm-5-go" },
      fallback: { providerID: "opencode", id: "big-pickle" },
      fallbackName: "Big Pickle",
      resetAt: Date.now() - 1_000,
      createdAt: Date.now() - 2_000,
      limitName: "5 hour",
    })
    sessions.get("ses_chat")!.model = { providerID: "opencode", id: "big-pickle" }

    await runPrompt("ses_chat")
    await waitFor(() => switches.length === 1, "restore switch")
    expect(switches[0]).toEqual({ sessionID: "ses_chat", model: { providerID: "opencode-go", id: "glm-5-go" } })
    expect(fs.existsSync(statePath)).toBe(false)
  })

  test("clears the rollover when the user picks another model", async () => {
    seedState({
      original: { providerID: "opencode-go", id: "glm-5-go" },
      fallback: { providerID: "opencode", id: "big-pickle" },
      fallbackName: "Big Pickle",
      resetAt: Date.now() + 60_000,
      createdAt: Date.now(),
    })
    sessions.get("ses_chat")!.model = { providerID: "anthropic", id: "claude-sonnet" }

    await runPrompt("ses_chat")
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(switches).toHaveLength(0)
    expect(fs.existsSync(statePath)).toBe(false)
  })

  test("keeps the persisted lane across a restart and restores after it", async () => {
    await runResponse(goResponse("ses_chat"))
    await waitFor(() => switches.length === 1, "first rollover")
    active.delete("ses_chat")
    await waitFor(() => prompts.length === 1, "continue prompt")

    // Restart: reset module state and register the plugin again on the same data root.
    plugin._resetGoRolloverForTests({ timing: { settlePollMs: 5, settleWaitMs: 3_000 } })
    await register()

    const entry = readState().sessions.ses_chat
    entry.resetAt = Date.now() - 1_000
    fs.writeFileSync(statePath, JSON.stringify({ version: 1, sessions: { ses_chat: entry } }), "utf8")

    await runPrompt("ses_chat")
    await waitFor(() => switches.length === 2, "restore after restart")
    expect(switches[1]?.model).toEqual({ providerID: "opencode-go", id: "glm-5-go" })
    expect(fs.existsSync(statePath)).toBe(false)
  })
})
