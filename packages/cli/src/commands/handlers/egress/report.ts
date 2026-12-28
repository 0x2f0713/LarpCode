import { inspect } from "@opencode/util/larpcode-dependencies"
import { burnedIps, ipUsage, rotationHistory } from "@opencode/util/larpcode-egress-history"
import {
  buildEgressDebugReport,
  diagLogPath,
  getEgressSnapshot,
  redactDiagnosticText,
} from "@opencode/util/larpcode-egress-state"
import * as LarpcodeSettings from "@opencode/util/larpcode-settings"
import { Effect, Option } from "effect"
import { EOL } from "node:os"
import fs from "node:fs"
import path from "node:path"
import { Commands } from "../../commands"
import { Runtime } from "../../../framework/runtime"
import { errorMessage } from "../../../util/error"
import { attempt, copyToClipboard, discover, fetchJson, write, type Target } from "./shared"

function localReport(includeBridges: boolean): { report: string; logPath: string; settingsPath: string } {
  const settings = LarpcodeSettings.resolved()
  const safeSettings = includeBridges
    ? settings
    : {
        ...settings,
        torBridges: settings.torBridges.map((line) => `${line.trim().split(/\s+/)[0] ?? "bridge"} [redacted]`),
      }
  const snapshot = getEgressSnapshot()
  const dependencies = inspect().dependencies
  const report = buildEgressDebugReport({
    app: {
      platform: process.platform,
      arch: process.arch,
      node: process.version,
      pid: process.pid,
      dataDir: diagLogPath(),
    },
    settings: { ...safeSettings },
    dependencies,
    snapshot,
    rotations: rotationHistory(50),
    burned: burnedIps(),
    requestLog: snapshot.requestLog ?? [],
    ipUsage: ipUsage(),
    extra: { logPath: diagLogPath(), settingsPath: LarpcodeSettings.filePath() },
  })
  return { report, logPath: diagLogPath(), settingsPath: LarpcodeSettings.filePath() }
}

async function remoteReport(
  target: Target,
  includeBridges: boolean,
): Promise<{ report: string; logPath?: string; settingsPath?: string } | undefined> {
  const query = includeBridges ? "?includeBridges=1" : ""
  const { status, body } = await fetchJson(target, `/_larpcode/egress/diagnostics${query}`)
  if (status !== 200 || body.ok !== true || typeof body.report !== "string") return undefined
  return {
    report: body.report,
    logPath: typeof body.logPath === "string" ? body.logPath : undefined,
    settingsPath: typeof body.settingsPath === "string" ? body.settingsPath : undefined,
  }
}

const handler = Effect.fn("cli.egress.report")(function* (
  input: Runtime.Input<typeof Commands.commands.egress.commands.report>,
) {
  const includeBridges = input.includeBridges === true
  const out = Option.getOrUndefined(input.out)
  const target = yield* discover()
  const remote = target
    ? yield* attempt(() => remoteReport(target, includeBridges).catch(() => undefined))
    : undefined
  const result = remote ?? localReport(includeBridges)
  const report = redactDiagnosticText(result.report)

  if (out) {
    const file = path.resolve(out)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, report + EOL, "utf8")
    write(`Wrote debug report to ${file}`)
  } else {
    write(report)
  }
  if (input.copy) {
    if (copyToClipboard(report + EOL)) {
      process.stderr.write("Copied debug report to the clipboard." + EOL)
    } else {
      process.stderr.write("Could not copy the report to the clipboard on this system." + EOL)
      process.exitCode = 1
    }
  }
})

export default Runtime.handler(Commands.commands.egress.commands.report, (input) =>
  handler(input).pipe(
    Effect.catch((error) =>
      Effect.sync(() => {
        process.stderr.write(errorMessage(error) + EOL)
        process.exitCode = 1
      }),
    ),
  ),
)
