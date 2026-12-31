import { expect, test } from "bun:test"
import fs from "node:fs"
import {
  FIXTURE_PATH,
  IDENTITY_HEADER_NAMES,
  PARITY_AUTO_JB_CONTENT,
  PARITY_MODEL,
  PARITY_PROMPT,
  PARITY_SESSION_ID,
  PARITY_SYSTEM,
  runRequestParity,
  type StockFixture,
} from "./request-parity"

test("stock OpenCode and LarpCode Direct send one identical request shape", async () => {
  const fixture = JSON.parse(fs.readFileSync(FIXTURE_PATH, "utf8")) as StockFixture
  const report = await runRequestParity()

  expect(report.fixtureMatches).toBe(true)
  expect(report.stockNormalized).toEqual(fixture.request)
  expect(report.expectedFixture).toEqual(fixture)
  expect(fixture.allowlistedIdentityHeaders).toEqual([...IDENTITY_HEADER_NAMES])

  expect(report.stock.violations).toEqual([])
  expect(report.larpcode.violations).toEqual([])
  expect(report.stock.requestCount).toBe(1)
  expect(report.larpcode.requestCount).toBe(1)
  expect(report.stock.backgroundRequestCount).toBe(0)
  expect(report.larpcode.backgroundRequestCount).toBe(0)
  expect(report.stock.responseText).toBe("parity")
  expect(report.larpcode.responseText).toBe("parity")

  expect(report.headerDiffs).toEqual([])
  expect(report.parity).toEqual({
    ok: true,
    requestCountsEqual: true,
    noBackgroundRequests: true,
    methodEqual: true,
    pathEqual: true,
    queryEqual: true,
    bodyEqual: true,
    semanticHeadersEqual: true,
    identityHeadersValid: true,
  })

  // Documented identity/version headers are the only allowed divergence, and
  // here both clients resolve to the same wire identity. After the upstream
  // sync the provider sends only the runtime user-agent (Bun/<version>); the
  // version follows the repo-pinned Bun, so assert shape, not a literal.
  expect(Object.keys(report.stockNormalized.identityHeaders)).toEqual(["user-agent"])
  expect(report.stockNormalized.identityHeaders["user-agent"]).toMatch(/^Bun\/\d+\.\d+\.\d+$/)
  expect(report.larpcodeNormalized.identityHeaders).toEqual(report.stockNormalized.identityHeaders)

  const stockBody = report.stockNormalized.body as {
    model: string
    stream: boolean
    stream_options: { include_usage: boolean }
    messages: Array<{ role: string; content: string }>
  }
  expect(report.larpcodeNormalized.body).toEqual(stockBody)
  expect(stockBody.model).toBe(PARITY_MODEL.id)
  expect(stockBody.stream).toBe(true)
  expect(stockBody.stream_options).toEqual({ include_usage: true })
  expect(stockBody.messages).toEqual([
    { role: "system", content: PARITY_SYSTEM },
    { role: "user", content: PARITY_PROMPT },
  ])
  expect(report.stock.system).toEqual([PARITY_SYSTEM])
  expect(report.larpcode.system).toEqual([PARITY_SYSTEM])
  expect(JSON.stringify(stockBody)).not.toContain(PARITY_AUTO_JB_CONTENT)

  expect(report.stock.autoJb).toBeNull()
  expect(report.larpcode.autoJb).toEqual({
    enabled: true,
    applied: false,
    custom: true,
    content: "",
    freeModel: true,
    autoJbFreeModels: false,
    skipped: "free-model",
    estimatedTokens: Math.ceil(PARITY_AUTO_JB_CONTENT.length / 4),
  })

  // Fixed ids and allowlisted headers stay visible in the report for audit.
  expect(report.stockNormalized.path).toBe("/v1/chat/completions")
  expect(report.stockNormalized.query).toBe("")
  expect(report.stock.requests[0]?.headers["user-agent"]).toMatch(/^Bun\/\d+\.\d+\.\d+$/)
  expect(report.stock.requests[0]?.headers["user-agent"]).toBe(report.stockNormalized.identityHeaders["user-agent"])
})
