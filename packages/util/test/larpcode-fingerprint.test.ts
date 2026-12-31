import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  _resetImpersonateProfileForTests,
  currentImpersonateProfile,
} from "../src/larpcode-impersonate-fetch.js"
import { fingerprintPath, readFingerprint, rotateFingerprint } from "../src/larpcode-fingerprint.js"

let root = ""
let savedXdg: string | undefined

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "larpcode-fingerprint-test-"))
  savedXdg = process.env.XDG_DATA_HOME
  process.env.XDG_DATA_HOME = root
  _resetImpersonateProfileForTests()
})

afterEach(() => {
  if (savedXdg === undefined) delete process.env.XDG_DATA_HOME
  else process.env.XDG_DATA_HOME = savedXdg
  _resetImpersonateProfileForTests()
  fs.rmSync(root, { recursive: true, force: true })
})

describe("device fingerprint rotation", () => {
  test("writes a complete fresh fingerprint and changes the nonce each rotation", () => {
    const first = rotateFingerprint()
    expect("error" in first).toBe(false)
    if ("error" in first) return
    expect(first.nonce).toHaveLength(64)
    expect(first.clientLabel).toMatch(/^oc-[0-9a-f]{12}$/)
    expect(fs.existsSync(fingerprintPath())).toBe(true)
    expect(readFingerprint()).toMatchObject({
      nonce: first.nonce,
      ua: first.ua,
      clientLabel: first.clientLabel,
    })

    const second = rotateFingerprint()
    expect("error" in second).toBe(false)
    if ("error" in second) return
    expect(second.nonce).not.toBe(first.nonce)
    expect(second.file).toBe(fingerprintPath())
  })

  test("live profile selection follows nonce changes instead of staying cached", () => {
    const file = fingerprintPath()
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const firstNonce = "a".repeat(32)
    fs.writeFileSync(file, JSON.stringify({ nonce: firstNonce }), "utf8")
    const first = currentImpersonateProfile()

    let changed = false
    for (let i = 0; i < 40; i++) {
      const nonce = String.fromCharCode(98 + (i % 20)).repeat(31) + String(i % 10)
      fs.writeFileSync(file, JSON.stringify({ nonce }), "utf8")
      if (currentImpersonateProfile() !== first) {
        changed = true
        break
      }
    }
    expect(changed).toBe(true)
  })
})
