import { afterAll, afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

const root = fs.mkdtempSync(path.join(os.tmpdir(), "larpcode-identity-epoch-test-"))
const savedXdg = process.env.XDG_DATA_HOME
process.env.XDG_DATA_HOME = root

const { bumpEgressIdentityGeneration, egressIdentityEpoch, resetEgressIdentityGenerationsForTests } = await import(
  "../src/larpcode-identity-epoch.js"
)

afterEach(() => {
  resetEgressIdentityGenerationsForTests()
})

afterAll(() => {
  if (savedXdg === undefined) delete process.env.XDG_DATA_HOME
  else process.env.XDG_DATA_HOME = savedXdg
  fs.rmSync(root, { recursive: true, force: true })
})

describe("persisted egress identity generations", () => {
  test("bumps per canonical exit identity and changes the epoch", () => {
    expect(egressIdentityEpoch("203.0.113.5")).toBe("203.0.113.5")
    expect(bumpEgressIdentityGeneration("203.0.113.5", 100)).toBe(1)
    expect(egressIdentityEpoch("203.0.113.5")).toBe("203.0.113.5\u0000g1")
    expect(egressIdentityEpoch("203.0.113.6")).toBe("203.0.113.6")

    expect(bumpEgressIdentityGeneration("203.0.113.5", 200)).toBe(2)
    expect(egressIdentityEpoch("203.0.113.5")).toBe("203.0.113.5\u0000g2")
  })

  test("keys IPv6 exits by canonical /64 identity and ignores missing IPs", () => {
    expect(bumpEgressIdentityGeneration("2a09:bac5:509:2e6::4a:6f", 100)).toBe(1)
    expect(egressIdentityEpoch("2a09:bac5:509:2e6::9c:12")).toBe("2a09:bac5:509:2e6::\u0000g1")
    expect(bumpEgressIdentityGeneration("", 100)).toBe(0)
    expect(egressIdentityEpoch(undefined)).toBe("")
  })
})
