import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { egressDiagnosticsExtra } from "../src/larpcode-diagnostics.js"
import { noteRegistrationBackoff } from "../src/larpcode-warp-pool.js"
import { larpcodeDataDir } from "../src/larpcode-egress-state.js"

const envKeys = [
  "XDG_DATA_HOME",
  "PATH",
  "LARPCODE_EGRESS",
  "LARPCODE_WARP_PROTOCOL",
  "LARPCODE_AUTO_ROTATE",
  "LARPCODE_AUTO_RESET",
  "LARPCODE_EGRESS_IDENTITY",
  "LARPCODE_USQUE_BIN",
  "LARPCODE_WGCF_BIN",
  "LARPCODE_WIREPROXY_BIN",
  "LARPCODE_TOR_BIN",
  "LARPCODE_EGRESS_OWNER",
] as const
let root = ""
let saved = new Map<string, string | undefined>()

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "larpcode-diagnostics-test-"))
  saved = new Map(envKeys.map((key) => [key, process.env[key]]))
  process.env.XDG_DATA_HOME = path.join(root, "xdg")
  process.env.PATH = ""
  for (const key of envKeys.slice(2)) delete process.env[key]
})

afterEach(() => {
  for (const [key, value] of saved) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  fs.rmSync(root, { recursive: true, force: true })
})

function fakeBinary(name: string): string {
  const file = path.join(root, name)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, "binary")
  return file
}

describe("egress diagnostics extra", () => {
  test("reports auto-route, identity rewrite, MASQUE helper resolution, and cooldown seconds", () => {
    const usque = fakeBinary("usque")
    process.env.LARPCODE_EGRESS = "warp"
    process.env.LARPCODE_WARP_PROTOCOL = "masque"
    process.env.LARPCODE_USQUE_BIN = usque
    process.env.LARPCODE_AUTO_ROTATE = "0"
    process.env.LARPCODE_AUTO_RESET = "0"
    process.env.LARPCODE_EGRESS_IDENTITY = "0"
    const now = 1_800_000_000_000
    const dir = path.join(larpcodeDataDir(), "egress", "ses-owner", "warp")
    noteRegistrationBackoff(dir, now, 125_000, "HTTP 429")

    expect(egressDiagnosticsExtra({ owner: "ses-owner", now })).toEqual({
      autoRoute: false,
      sessionIdentityRewrite: false,
      cliRequired: true,
      cliFound: true,
      cliId: "usque",
      cliPath: usque,
      warpCooldownSecs: 125,
    })
  })

  test("reports a missing or explicitly invalid helper without falling through", () => {
    process.env.LARPCODE_EGRESS = "warp"
    process.env.LARPCODE_WARP_PROTOCOL = "masque"
    process.env.LARPCODE_USQUE_BIN = path.join(root, "missing-usque")
    expect(egressDiagnosticsExtra({ owner: "owner", now: 1 })).toEqual({
      autoRoute: true,
      sessionIdentityRewrite: true,
      cliRequired: true,
      cliFound: false,
      cliId: "usque",
      warpCooldownSecs: 0,
    })

    process.env.LARPCODE_EGRESS = "tor"
    process.env.LARPCODE_TOR_BIN = fakeBinary("tor")
    expect(egressDiagnosticsExtra({ owner: "owner", now: 1 })).toMatchObject({
      cliRequired: true,
      cliFound: true,
      cliId: "tor",
    })

    process.env.LARPCODE_EGRESS = "direct"
    expect(egressDiagnosticsExtra({ owner: "owner", now: 1 })).toEqual({
      autoRoute: true,
      sessionIdentityRewrite: true,
      cliRequired: false,
      cliFound: false,
      cliId: "none",
      warpCooldownSecs: 0,
    })
  })
})
