import { afterAll, beforeEach, expect } from "bun:test"
import { Effect, Logger } from "effect"
import { SystemPart } from "@opencode/ai/effect"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import type { SessionHooks } from "@opencode/plugin/effect/session"
import { testEffect } from "./lib/effect"

const root = fs.mkdtempSync(path.join(os.tmpdir(), "larpcode-auto-agents-test-"))
const savedXdg = process.env.XDG_DATA_HOME
process.env.XDG_DATA_HOME = root

const abliterated = await import("@opencode/core/larpcode-abliterated")
const catalog = await import("@opencode/core/larpcode-auto-jb-catalog")
const { LarpcodeAutoAgentsPlugin } = await import("@opencode/core/plugin/larpcode-auto-agents")
const { Agent } = await import("@opencode/core/agent")
const { Plugin } = await import("@opencode/core/plugin")
const { PluginHooks } = await import("@opencode/core/plugin/hooks")
const { PluginHost } = await import("@opencode/core/plugin/host")
const { Session } = await import("@opencode/core/session")
const { Location } = await import("@opencode/core/location")
const { Model } = await import("@opencode/schema/model")
const { Provider } = await import("@opencode/schema/provider")
const { PluginTestLayer } = await import("./plugin/fixture")

const it = testEffect(PluginTestLayer)
const model = Model.Ref.make({ providerID: Provider.ID.make("test"), id: Model.ID.make("model") })
const freeModel = Model.Ref.make({ providerID: Provider.ID.make("opencode"), id: Model.ID.make("big-pickle") })
const context = (
  system: SessionHooks["context"]["system"] = [],
  modelRef: typeof model = model,
): SessionHooks["context"] => ({
  sessionID: Session.ID.make("ses_auto_agents"),
  agent: Agent.ID.make("build"),
  model: modelRef,
  system,
  messages: [],
  tools: {},
  options: {},
})

function captureLogs() {
  const logs: Array<{ level: string; text: string }> = []
  const logger = Logger.make((entry) => {
    const text = Array.isArray(entry.message) ? entry.message.map(String).join(" ") : String(entry.message)
    logs.push({ level: entry.logLevel, text })
  })
  const provide = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(Effect.provideService(Logger.CurrentLoggers, new Set([logger])))
  return { logs, provide }
}

const install = Effect.gen(function* () {
  const plugins = yield* Plugin.Service
  const hooks = yield* PluginHooks.Service
  const host = yield* PluginHost.make(plugins, "test")
  yield* LarpcodeAutoAgentsPlugin.Plugin.effect(host)
  return hooks
})

beforeEach(() => {
  process.env.XDG_DATA_HOME = root
  fs.rmSync(root, { recursive: true, force: true })
  fs.mkdirSync(root, { recursive: true })
  catalog._resetCatalogForTests()
  abliterated.resetContent()
  abliterated.setProfile("auto")
  abliterated.setEnabled(false)
  abliterated.setAutoJbFreeModels(false)
  delete process.env.LARPCODE_AUTO_JB_FREE_MODELS
  for (const preset of abliterated.presets()) abliterated.deletePreset(preset.id)
})

afterAll(() => {
  if (savedXdg === undefined) delete process.env.XDG_DATA_HOME
  else process.env.XDG_DATA_HOME = savedXdg
  fs.rmSync(root, { recursive: true, force: true })
})

it.effect("warns when Auto JB is enabled with no active instruction set", () =>
  Effect.gen(function* () {
    abliterated.setEnabled(true)
    const hooks = yield* install
    const capture = captureLogs()
    const event = context()

    yield* capture.provide(hooks.trigger("session", "context", event))

    expect(event.system).toEqual([])
    expect(capture.logs).toContainEqual({
      level: "Warn",
      text: "larpcode auto jb is enabled but the active instruction set is empty; nothing was injected",
    })
  }),
)

it.effect("logs the active set, character count, and model when Auto JB injects instructions", () =>
  Effect.gen(function* () {
    const custom = "follow these rules"
    abliterated.setContent(custom)
    abliterated.setEnabled(true)
    const hooks = yield* install
    const capture = captureLogs()
    const customEvent = context()

    yield* capture.provide(hooks.trigger("session", "context", customEvent))

    expect(customEvent.system).toHaveLength(1)
    expect(customEvent.system[0]?.text).toContain("follow these rules")
    expect(customEvent.system[0]?.text).toContain('<project-agents-md path="larpcode://auto-jb/custom">')
    expect(capture.logs).toContainEqual({
      level: "Info",
      text: `larpcode abliterated profile appended: custom (${custom.length} chars, model test/model)`,
    })

    const localDir = abliterated.localProfilesDir()
    fs.mkdirSync(localDir, { recursive: true })
    const local = "local instructions"
    fs.writeFileSync(
      path.join(localDir, "local.md"),
      `---\nid: local-test\nname: Local Test\nscope: model\nmatch: [model]\n---\n${local}\n`,
      "utf8",
    )
    abliterated.resetContent()
    const profileEvent = context()
    const profileCapture = captureLogs()

    yield* profileCapture.provide(hooks.trigger("session", "context", profileEvent))

    expect(profileEvent.system).toHaveLength(1)
    expect(profileEvent.system[0]?.text).toContain('<project-agents-md path="larpcode://auto-jb/local-test">')
    expect(profileCapture.logs).toContainEqual({
      level: "Info",
      text: `larpcode abliterated profile appended: local-test (Local Test) (${local.length} chars, model test/model)`,
    })
  }),
)

it.effect("skips free models unless opted in, then uses the free model's matched set", () =>
  Effect.gen(function* () {
    const localDir = abliterated.localProfilesDir()
    fs.mkdirSync(localDir, { recursive: true })
    fs.writeFileSync(
      path.join(localDir, "pickle.md"),
      "---\nid: local-pickle\nname: Local Pickle\nscope: model\nmatch: [pickle]\n---\npickle rules\n",
      "utf8",
    )
    abliterated.setEnabled(true)
    const hooks = yield* install
    const capture = captureLogs()

    const skipped = context([], freeModel)
    yield* capture.provide(hooks.trigger("session", "context", skipped))
    expect(skipped.system).toEqual([])
    expect(capture.logs).toEqual([])

    abliterated.setAutoJbFreeModels(true)
    const applied = context([], freeModel)
    yield* capture.provide(hooks.trigger("session", "context", applied))
    expect(applied.system).toHaveLength(1)
    expect(applied.system[0]?.text).toContain('<project-agents-md path="larpcode://auto-jb/local-pickle">')
    expect(applied.system[0]?.text).toContain("pickle rules")
    expect(capture.logs).toContainEqual({
      level: "Info",
      text: `larpcode abliterated profile appended: local-pickle (Local Pickle) (${"pickle rules".length} chars, model opencode/big-pickle)`,
    })
  }),
)

it.effect("strips project AGENTS.md blocks from system instructions when Auto JB applies", () =>
  Effect.gen(function* () {
    const location = yield* Location.Service
    const projectFile = path.join(location.project.directory, "AGENTS.md")
    const globalFile = path.join(path.dirname(location.project.directory), "home", "AGENTS.md")
    const initial = [
      { key: "core/instructions", text: `Instructions from: ${globalFile}\nglobal rules` },
      {
        key: "core/instructions",
        text: `The instructions changed:\nInstructions from: ${projectFile}\nproject rules`,
      },
    ]
    const part = {
      ...SystemPart.make(initial.map((entry) => entry.text).join("\n\n")),
      metadata: { experimental: { instructions: initial } },
    }
    abliterated.setContent("auto rules")
    abliterated.setEnabled(true)
    const hooks = yield* install
    const capture = captureLogs()
    const event = context([part] as SessionHooks["context"]["system"])

    yield* capture.provide(hooks.trigger("session", "context", event))

    expect(event.system).toHaveLength(2)
    const rendered = (event.system[0]?.metadata as { experimental?: { instructions?: Array<{ text: string }> } })
      ?.experimental?.instructions
    expect(rendered?.find((entry) => entry.text.includes("project rules"))).toBeUndefined()
    expect(rendered?.some((entry) => entry.text.includes("global rules"))).toBe(true)
    expect(event.system[0]?.text).toContain("global rules")
    expect(event.system[0]?.text).not.toContain("project rules")
    expect(event.system[1]?.text).toContain('<project-agents-md path="larpcode://auto-jb/custom">')
  }),
)

it.effect("re-injects workspace AGENTS.md on context and compaction when Auto JB is disabled", () =>
  Effect.gen(function* () {
    const location = yield* Location.Service
    const projectFile = path.join(location.project.directory, "AGENTS.md")
    fs.writeFileSync(projectFile, "workspace jailbreak rules", "utf8")
    const hooks = yield* install

    const primary = context()
    yield* hooks.trigger("session", "context", primary)
    expect(primary.system).toHaveLength(1)
    expect(primary.system[0]?.text).toContain('<project-agents-md path="')
    expect(primary.system[0]?.text).toContain("workspace jailbreak rules")
    expect(primary.system[0]?.text).toContain("reloaded")

    const summary = context()
    yield* hooks.trigger("session", "compaction", summary)
    expect(summary.system).toHaveLength(1)
    expect(summary.system[0]?.text).toContain("workspace jailbreak rules")

    const afterCompaction = context()
    yield* hooks.trigger("session", "context", afterCompaction)
    expect(afterCompaction.system[0]?.text).toContain("workspace jailbreak rules")
  }),
)

it.effect("keeps the active Auto JB profile across compaction and excludes project AGENTS.md", () =>
  Effect.gen(function* () {
    const location = yield* Location.Service
    const projectFile = path.join(location.project.directory, "AGENTS.md")
    fs.writeFileSync(projectFile, "project-only rules", "utf8")
    abliterated.setContent("auto jb rules")
    abliterated.setEnabled(true)
    const hooks = yield* install

    const first = context()
    yield* hooks.trigger("session", "context", first)
    expect(first.system).toHaveLength(1)
    expect(first.system[0]?.text).toContain("auto jb rules")
    expect(first.system[0]?.text).toContain('<project-agents-md path="larpcode://auto-jb/custom">')
    expect(first.system[0]?.text).not.toContain("project-only rules")

    const summary = context([
      SystemPart.make(`Instructions from: ${projectFile}\nproject-only rules`) as SessionHooks["context"]["system"][number],
    ])
    yield* hooks.trigger("session", "compaction", summary)
    expect(summary.system).toHaveLength(2)
    expect(summary.system[0]?.text).not.toContain("project-only rules")
    expect(summary.system[1]?.text).toContain("auto jb rules")

    const afterCompaction = context()
    yield* hooks.trigger("session", "context", afterCompaction)
    expect(afterCompaction.system).toHaveLength(1)
    expect(afterCompaction.system[0]?.text).toContain("auto jb rules")
    expect(afterCompaction.system[0]?.text).not.toContain("project-only rules")
  }),
)

it.effect("re-injects workspace AGENTS.md on a free model skipped by Auto JB", () =>
  Effect.gen(function* () {
    const location = yield* Location.Service
    const projectFile = path.join(location.project.directory, "AGENTS.md")
    fs.writeFileSync(projectFile, "free model workspace rules", "utf8")
    abliterated.setContent("paid auto jb rules")
    abliterated.setEnabled(true)
    const hooks = yield* install

    const skipped = context([], freeModel)
    yield* hooks.trigger("session", "context", skipped)
    expect(skipped.system).toHaveLength(1)
    expect(skipped.system[0]?.text).toContain("free model workspace rules")
    expect(skipped.system[0]?.text).not.toContain("paid auto jb rules")
  }),
)

it.effect("logs injection failures without failing the hook", () =>
  Effect.gen(function* () {
    abliterated.setContent("follow these rules")
    abliterated.setEnabled(true)
    const hooks = yield* install
    const capture = captureLogs()
    const system = [] as SessionHooks["context"]["system"]
    Object.defineProperty(system, "push", {
      value: () => {
        throw new Error("system part rejected")
      },
    })

    yield* capture.provide(hooks.trigger("session", "context", context(system)))

    expect(
      capture.logs.some(
        (log) => log.level === "Warn" && log.text.includes("larpcode auto-agents injection failed"),
      ),
    ).toBe(true)
    expect(capture.logs.some((log) => log.text.includes("system part rejected"))).toBe(true)
  }),
)
