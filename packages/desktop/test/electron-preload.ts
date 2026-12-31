import { mock } from "bun:test"
import { electronMock } from "./electron-mock"

// Install the Electron mock before any test file imports a source module that
// imports "electron". Otherwise one test can load the real module first, after
// which later mock.module("electron") registrations no longer expose the named
// exports those source modules expect.
mock.module("electron", () => electronMock)
