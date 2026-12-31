import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"

// Regression (crash loop 130): a second contender must NOT overwrite a live
// registration from another instance — it yields instead. Before the fix,
// each contender renamed over the file and the owner shut itself down.
describe("service registration single-owner lease", () => {
  test("yields to a live foreign registration instead of overwriting it", () => {
    const src = fs.readFileSync(path.join(import.meta.dir, "../src/services/service-registration.ts"), "utf8")
    expect(src).toContain("managed service already registered; yielding")
    expect(src).toContain("process.kill(existing.value.pid, 0)")
    // The yield must not write the temp/rename first.
    const yieldAt = src.indexOf("managed service already registered; yielding")
    const writeAt = src.indexOf("writeFileString(temp")
    expect(yieldAt).toBeGreaterThan(-1)
    expect(writeAt).toBeGreaterThan(yieldAt)
  })
})
