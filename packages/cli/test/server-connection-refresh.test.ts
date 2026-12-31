import { describe, expect, test } from "bun:test"
import * as ServerConnection from "../src/services/server-connection"

describe("ServerConnection.refreshClientEgress (regression #80)", () => {
  test("is exported and callable (upgrade path must not crash)", async () => {
    expect(typeof (ServerConnection as Record<string, unknown>).refreshClientEgress).toBe("function")
    expect(typeof (ServerConnection as Record<string, unknown>).resolve).toBe("function")
  })
})
