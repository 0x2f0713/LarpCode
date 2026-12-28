import { afterAll, beforeEach, describe, expect, test } from "bun:test"
import { spawn, type ChildProcess } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  _masqueConfigForTests,
  masqueConfigPath,
  parseMasqueEndpoint,
  rewriteMasqueConfig,
  rotateMasque,
  setupMasque,
  stopMasque,
  usqueListenerReady,
  usqueProxyArgs,
  usqueRegisterArgs,
  usqueRegisterFailureMessage,
} from "../src/larpcode-masque.js"
import { writePidRecord, readPidRecord } from "../src/larpcode-egress-supervisor.js"
import { warpStateDir } from "../src/larpcode-warp.js"

const root = fs.mkdtempSync(path.join(os.tmpdir(), "larpcode-masque-test-"))
const envKeys = ["XDG_DATA_HOME", "LARPCODE_USQUE_BIN", "LARPCODE_EGRESS_OWNER"] as const
const saved = Object.fromEntries(envKeys.map((key) => [key, process.env[key]])) as Record<
  (typeof envKeys)[number],
  string | undefined
>
process.env.XDG_DATA_HOME = root

afterAll(() => {
  for (const key of envKeys) {
    if (saved[key] === undefined) delete process.env[key]
    else process.env[key] = saved[key]
  }
  fs.rmSync(root, { recursive: true, force: true })
})

beforeEach(() => {
  delete process.env.LARPCODE_USQUE_BIN
  delete process.env.LARPCODE_EGRESS_OWNER
})

describe("usque sidecar arguments and readiness marker", () => {
  test("registers into the app-scoped config and binds the proxy to loopback with credentials", () => {
    const configPath = masqueConfigPath("owner-a")
    expect(configPath).toBe(path.join(warpStateDir("owner-a"), "usque-config.json"))
    expect(usqueRegisterArgs(configPath)).toEqual(["register", "--accept-tos", "--config", configPath])

    const proxy = usqueProxyArgs({
      configPath,
      port: 43111,
      username: "proxy-user",
      password: "proxy-pass",
    })
    expect(proxy).toEqual([
      "l4-http-proxy",
      "--config",
      configPath,
      "--bind",
      "127.0.0.1",
      "--port",
      "43111",
      "--username",
      "proxy-user",
      "--password",
      "proxy-pass",
    ])
    expect(proxy).not.toContain("0.0.0.0")
  })

  test("passes a custom connect port to usque when given", () => {
    const proxy = usqueProxyArgs({
      configPath: "/state/usque-config.json",
      port: 43111,
      username: "u",
      password: "p",
      connectPort: 8443,
    })
    expect(proxy.slice(-2)).toEqual(["--connect-port", "8443"])
    expect(usqueProxyArgs({ configPath: "/c", port: 1, username: "u", password: "p" })).not.toContain(
      "--connect-port",
    )
  })

  test("parses custom endpoints and rewrites only the endpoint fields of a usque config", () => {
    expect(parseMasqueEndpoint("162.159.192.1:2408")).toEqual({
      host: "162.159.192.1",
      port: 2408,
      family: "v4",
    })
    expect(parseMasqueEndpoint("[2606:4700:103::2]:8443")).toEqual({
      host: "2606:4700:103::2",
      port: 8443,
      family: "v6",
    })
    expect(parseMasqueEndpoint("engage.cloudflareclient.com:2408")).toEqual({
      host: "engage.cloudflareclient.com",
      port: 2408,
      family: "host",
    })
    expect(parseMasqueEndpoint("162.159.192.1")).toBeUndefined()
    expect(parseMasqueEndpoint("999.1.1.1:2408")).toBeUndefined()
    expect(parseMasqueEndpoint("host:99999")).toBeUndefined()

    const original = {
      private_key: "secret-key",
      endpoint_v4: "162.159.198.2",
      endpoint_v6: "2606:4700:103::2",
      endpoint_h2_v4: "162.159.198.2",
      endpoint_h2_v6: "",
      id: "identity",
    }
    const v4 = rewriteMasqueConfig(JSON.stringify(original), "162.159.192.1:2408")
    expect(JSON.parse(v4!)).toEqual({
      ...original,
      endpoint_v4: "162.159.192.1",
      endpoint_h2_v4: "162.159.192.1",
      endpoint_v6: "",
      endpoint_h2_v6: "",
    })
    const v6 = rewriteMasqueConfig(JSON.stringify(original), "[2606:4700:103::3]:443")
    expect(JSON.parse(v6!)).toEqual({
      ...original,
      endpoint_v6: "2606:4700:103::3",
      endpoint_h2_v6: "2606:4700:103::3",
      endpoint_v4: "",
      endpoint_h2_v4: "",
    })
    expect(rewriteMasqueConfig(JSON.stringify(original), "engage.cloudflareclient.com:2408")).toBeUndefined()
    expect(rewriteMasqueConfig("not json", "162.159.192.1:2408")).toBeUndefined()
  })

  test("only treats the usque listener log line as proxy readiness", () => {
    expect(usqueListenerReady("2026/12/22 10:00:00 L4 HTTP proxy listening on 127.0.0.1:43111\n")).toBe(true)
    expect(usqueListenerReady("starting registration")).toBe(false)
    expect(usqueListenerReady("")).toBe(false)
  })

  test("reports HTTPS interception without mislabeling it as a Cloudflare rate limit", () => {
    const detail =
      'Failed to register: failed to send request: Post "https://api.cloudflareclient.com/v0a4471/reg": http: server gave HTTP response to HTTPS client'
    const message = usqueRegisterFailureMessage(1, detail)
    expect(message).toContain("usque register failed (1)")
    expect(message).toContain("plain HTTP response")
    expect(message).toContain("intercepting api.cloudflareclient.com")
    expect(message).not.toMatch(/rate-limit/i)
    expect(usqueRegisterFailureMessage(1, "HTTP 429 Too Many Requests")).toContain(
      "Cloudflare is rate-limiting registrations",
    )
  })

  test("classifies Cloudflare 1015 plain-text registration errors as rate limiting and strips noise", () => {
    const noisy =
      "Config file not found: /tmp/usque-config.fresh.json\nYou may only use the register command to generate one.\n" +
      "Failed to register: failed to parse error response: invalid character 'e' looking for beginning of value (error code: 1015)"
    const message = usqueRegisterFailureMessage(1, noisy)
    expect(message).toContain("usque register failed (1)")
    expect(message).toContain("Cloudflare is rate-limiting registrations")
    expect(message).not.toContain("Config file not found")
    expect(message).toContain("invalid character 'e'")
  })
})

describe("MASQUE lifecycle without a live Cloudflare connection", () => {
  test("reports the missing usque dependency when installs are skipped", async () => {
    const result = await setupMasque({ owner: "missing", skipDependencies: true })
    expect(result).toEqual({
      ok: false,
      step: "dependency",
      error: "Missing WARP MASQUE dependency: usque=missing",
    })
  })

  test("honors cancellation before registering or starting the proxy", async () => {
    process.env.LARPCODE_USQUE_BIN = process.execPath
    const result = await setupMasque({
      owner: "cancelled",
      skipDependencies: true,
      cancelled: () => true,
    })
    expect(result).toEqual({
      ok: false,
      step: "cancelled",
      error: "WARP setup was cancelled",
    })
    expect(fs.existsSync(path.join(warpStateDir("cancelled"), "usque.pid"))).toBe(false)

    const rotation = await rotateMasque({
      owner: "cancelled",
      skipDependencies: true,
      ipBefore: "2a09:bac5:50a:36e6::578:6",
      cancelled: () => true,
    })
    expect(rotation).toMatchObject({
      status: "failed",
      step: "cancelled",
      error: "WARP rotation was cancelled",
      ip_before: "2a09:bac5:50a:36e6::578:6",
    })
  })

  test("surfaces persisted registration backoff without launching usque", async () => {
    process.env.LARPCODE_USQUE_BIN = process.execPath
    const dir = warpStateDir("backoff")
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(
      path.join(dir, "registration-backoff.json"),
      JSON.stringify({ at: Date.now(), until: Date.now() + 10 * 60_000, reason: "429" }),
      "utf8",
    )
    const result = await setupMasque({ owner: "backoff", skipDependencies: true })
    if (result.ok) throw new Error("expected setup failure during registration backoff")
    expect(result).toMatchObject({
      ok: false,
      step: "register",
      retryAfterMs: expect.any(Number),
    })
    expect(result.error).toContain("usque register is cooling down after Cloudflare rate limiting")
    expect(result.error).toContain("switch the WARP protocol to WireGuard")
    expect(fs.existsSync(path.join(dir, "usque.pid"))).toBe(false)
  })

  test("stopMasque removes a stale pid record for its owner", async () => {
    const pidFile = path.join(warpStateDir("stop"), "usque.pid")
    fs.mkdirSync(path.dirname(pidFile), { recursive: true })
    writePidRecord(pidFile, {
      childPid: 999_999_999,
      configPath: path.join(warpStateDir("stop"), "usque-config.json"),
      command: "usque",
      kind: "masque",
    })
    expect(readPidRecord(pidFile)?.kind).toBe("masque")

    await stopMasque("stop")
    expect(fs.existsSync(pidFile)).toBe(false)
  })
})

const helpers = _masqueConfigForTests

function makeTestDir(name: string): string {
  const dir = path.join(root, name)
  fs.rmSync(dir, { recursive: true, force: true })
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

function spawnSleeper(): ChildProcess {
  return spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
    stdio: "ignore",
    windowsHide: true,
  })
}

async function waitForSpawn(child: ChildProcess): Promise<void> {
  if (child.pid) return
  await new Promise<void>((resolve, reject) => {
    child.once("spawn", () => resolve())
    child.once("error", reject)
  })
}

describe("MASQUE stable config lifecycle", () => {
  test("writeConfigAtomic replaces content without leaving temp files", () => {
    const dir = makeTestDir("atomic")
    const target = path.join(dir, helpers.CONFIG_FILE)
    helpers.writeConfigAtomic(target, "first")
    helpers.writeConfigAtomic(target, "second")
    expect(fs.readFileSync(target, "utf8")).toBe("second")
    expect(fs.readdirSync(dir)).toEqual([helpers.CONFIG_FILE])
  })

  test("writeConfigAtomic cleans up its temp file when the rename fails", () => {
    const dir = makeTestDir("atomic-fail")
    const target = path.join(dir, "blocked.json")
    fs.mkdirSync(target)
    fs.writeFileSync(path.join(target, "keep.txt"), "keep")
    expect(() => helpers.writeConfigAtomic(target, "payload")).toThrow()
    expect(fs.readdirSync(dir)).toEqual(["blocked.json"])
    expect(fs.statSync(target).isDirectory()).toBe(true)
    expect(fs.readFileSync(path.join(target, "keep.txt"), "utf8")).toBe("keep")
  })

  test("stageTrialConfig writes only the cached stable slot and reports write failures", () => {
    const dir = makeTestDir("stage")
    const saved = path.join(dir, helpers.CONFIG_FILE)
    fs.writeFileSync(saved, "saved")
    const staged = helpers.stageTrialConfig(dir, "fresh", "trial-config")
    expect(staged).toEqual({ ok: true, configPath: path.join(dir, helpers.CACHED_CONFIG_FILE) })
    expect(fs.readFileSync(path.join(dir, helpers.CACHED_CONFIG_FILE), "utf8")).toBe("trial-config")
    expect(fs.readFileSync(saved, "utf8")).toBe("saved")
    expect(fs.readdirSync(dir).sort()).toEqual([helpers.CONFIG_FILE, helpers.CACHED_CONFIG_FILE])

    const blockedDir = makeTestDir("stage-fail")
    fs.mkdirSync(path.join(blockedDir, helpers.CACHED_CONFIG_FILE))
    const failed = helpers.stageTrialConfig(blockedDir, "backup", "trial-config")
    expect(failed.ok).toBe(false)
    if (failed.ok) throw new Error("expected stageTrialConfig failure")
    expect(failed.error).toContain("could not prepare MASQUE backup config")
    expect(fs.readdirSync(blockedDir)).toEqual([helpers.CACHED_CONFIG_FILE])
  })

  test("rollbackConfig restores the cached slot text or removes a newly created trial slot", () => {
    const dir = makeTestDir("rollback")
    const cached = path.join(dir, helpers.CACHED_CONFIG_FILE)
    fs.writeFileSync(cached, "trial")
    helpers.rollbackConfig(cached, "previous")
    expect(fs.readFileSync(cached, "utf8")).toBe("previous")
    helpers.rollbackConfig(cached, undefined)
    expect(fs.existsSync(cached)).toBe(false)
    expect(() => helpers.rollbackConfig(cached, undefined)).not.toThrow()
  })

  test("promoteConfig writes both stable files and ignores empty text", () => {
    const dir = makeTestDir("promote")
    helpers.promoteConfig(dir, "")
    expect(fs.readdirSync(dir)).toEqual([])
    helpers.promoteConfig(dir, "verified-config")
    expect(fs.readFileSync(path.join(dir, helpers.CONFIG_FILE), "utf8")).toBe("verified-config")
    expect(fs.readFileSync(path.join(dir, helpers.CACHED_CONFIG_FILE), "utf8")).toBe("verified-config")
    expect(fs.readdirSync(dir).sort()).toEqual([helpers.CONFIG_FILE, helpers.CACHED_CONFIG_FILE])
  })
})

describe("MASQUE cancellation and registration failure preservation", () => {
  test("setupMasque early cancellation leaves the saved and cached stable configs untouched", async () => {
    process.env.LARPCODE_USQUE_BIN = process.execPath
    const dir = warpStateDir("cancel-stable")
    fs.mkdirSync(dir, { recursive: true })
    const savedPath = path.join(dir, helpers.CONFIG_FILE)
    const cachedPath = path.join(dir, helpers.CACHED_CONFIG_FILE)
    fs.writeFileSync(savedPath, "saved-config")
    fs.writeFileSync(cachedPath, "cached-config")

    const result = await setupMasque({
      owner: "cancel-stable",
      skipDependencies: true,
      cancelled: () => true,
    })
    expect(result).toEqual({ ok: false, step: "cancelled", error: "WARP setup was cancelled" })
    expect(fs.readFileSync(savedPath, "utf8")).toBe("saved-config")
    expect(fs.readFileSync(cachedPath, "utf8")).toBe("cached-config")
    expect(fs.existsSync(path.join(dir, "usque.pid"))).toBe(false)
  })

  test("setupMasque cancels during registration, removes the fresh temp config, and never spawns usque", async () => {
    const dir = warpStateDir("cancel-register")
    fs.mkdirSync(dir, { recursive: true })
    const usque = path.join(dir, "usque.exe")
    fs.writeFileSync(usque, "not an executable")
    process.env.LARPCODE_USQUE_BIN = usque
    const freshTemp = path.join(dir, "usque-config.fresh.json")
    fs.writeFileSync(freshTemp, "stale-temp")
    const logs: string[] = []
    let calls = 0

    const result = await setupMasque({
      owner: "cancel-register",
      skipDependencies: true,
      cancelled: () => ++calls >= 2,
      log: (line) => logs.push(line),
    })
    expect(calls).toBeGreaterThanOrEqual(2)
    expect(result).toEqual({ ok: false, step: "cancelled", error: "WARP setup was cancelled" })
    expect(fs.existsSync(freshTemp)).toBe(false)
    expect(logs.some((line) => line.includes("usque register"))).toBe(false)
    expect(fs.existsSync(path.join(dir, "usque.pid"))).toBe(false)
    expect(fs.existsSync(path.join(dir, helpers.CONFIG_FILE))).toBe(false)
  }, 15_000)

  test("rotateMasque early cancellation keeps the live pid record and saved config", async () => {
    const owner = "rotate-cancel"
    const dir = warpStateDir(owner)
    fs.mkdirSync(dir, { recursive: true })
    const usque = path.join(dir, "usque.exe")
    fs.writeFileSync(usque, "not an executable")
    process.env.LARPCODE_USQUE_BIN = usque
    const savedPath = path.join(dir, helpers.CONFIG_FILE)
    fs.writeFileSync(savedPath, "saved-config")
    const child = spawnSleeper()
    await waitForSpawn(child)
    const pidFile = path.join(dir, "usque.pid")
    try {
      writePidRecord(pidFile, {
        childPid: child.pid!,
        configPath: savedPath,
        command: "usque",
        kind: "masque",
      })
      const outcome = await rotateMasque({
        owner,
        skipDependencies: true,
        ipBefore: "203.0.113.5",
        cancelled: () => true,
      })
      expect(outcome).toMatchObject({
        status: "failed",
        step: "cancelled",
        error: "WARP rotation was cancelled",
        ip_before: "203.0.113.5",
        keptPrevious: true,
      })
      expect(outcome.steps).toEqual(["ip_before=203.0.113.5"])
      expect(readPidRecord(pidFile)).toMatchObject({ childPid: child.pid })
      expect(() => process.kill(child.pid!, 0)).not.toThrow()
      expect(fs.readFileSync(savedPath, "utf8")).toBe("saved-config")
    } finally {
      try {
        child.kill()
      } catch {
        /* already exited */
      }
    }
  }, 15_000)

  test("rotateMasque keeps the live tunnel, pid record, and stable configs when fresh registration fails", async () => {
    const owner = "rotate-register-fail"
    const dir = warpStateDir(owner)
    fs.mkdirSync(dir, { recursive: true })
    const usque = path.join(dir, "usque.exe")
    fs.writeFileSync(usque, "not an executable")
    process.env.LARPCODE_USQUE_BIN = usque
    const savedPath = path.join(dir, helpers.CONFIG_FILE)
    const cachedPath = path.join(dir, helpers.CACHED_CONFIG_FILE)
    fs.writeFileSync(savedPath, "saved-config")
    fs.writeFileSync(cachedPath, "cached-config")
    const freshTemp = path.join(dir, "usque-config.fresh.json")
    fs.writeFileSync(freshTemp, "stale-temp")
    const child = spawnSleeper()
    await waitForSpawn(child)
    const pidFile = path.join(dir, "usque.pid")
    const logs: string[] = []
    try {
      writePidRecord(pidFile, {
        childPid: child.pid!,
        configPath: savedPath,
        command: "usque",
        kind: "masque",
      })
      const outcome = await rotateMasque({
        owner,
        skipDependencies: true,
        ipBefore: "203.0.113.5",
        log: (line) => logs.push(line),
      })
      expect(outcome.status).toBe("failed")
      if (outcome.status !== "failed") throw new Error("expected failed outcome")
      expect(outcome.step).toBe("register")
      expect(outcome.ip_before).toBe("203.0.113.5")
      expect(outcome.keptPrevious).toBe(true)
      expect(outcome.error).toContain("usque register failed (")
      expect(outcome.steps).toContain("register fresh usque identity")
      expect(outcome.steps.some((line) => line.includes("register failed step=register"))).toBe(true)
      expect(outcome.steps).not.toContain("stop current tunnel")
      expect(logs.some((line) => line.includes("stop current tunnel"))).toBe(false)
      expect(readPidRecord(pidFile)).toMatchObject({ childPid: child.pid })
      expect(() => process.kill(child.pid!, 0)).not.toThrow()
      expect(fs.existsSync(freshTemp)).toBe(false)
      expect(fs.readFileSync(savedPath, "utf8")).toBe("saved-config")
      expect(fs.readFileSync(cachedPath, "utf8")).toBe("cached-config")
    } finally {
      try {
        child.kill()
      } catch {
        /* already exited */
      }
    }
  }, 15_000)
})
