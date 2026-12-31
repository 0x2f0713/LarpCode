// Compact-body retry for size/quota refusals from opencode.ai's free tier.
//
// Port of the fix first proposed in Tazmyan/LarpCode#38. That version
// rerouted refusals to a Pollinations fallback whose free Classic API rejects
// prompts over 16,000 characters counting messages and tools, and capped the
// fallback body at 14,000 serialized characters so it could not die with the
// "Prompt too long" it was meant to recover from. The fallback provider is
// gone in the current architecture, but the refusal cluster behind #12, #18,
// #20, #28, #29, #32, #33, #35 and #37 is not: a 413 means the gateway
// rejected the request size outright, and a 400 whose body names a quota or
// size limit is the same bucket wearing another code. For those, retry once
// against the same endpoint with a compact body under the same 14,000
// character budget. A bare 400 with no such signature is a genuinely invalid
// request and must surface unchanged. 403/429 quota refusals are already
// handled by auto-rotate and the tool-list trim, so they are not retried
// here.

export const COMPACT_RETRY_BUDGET = 14_000

// Size-shaped refusals only. Quota signatures (FreeUsageLimit, usage limit,
// GoUsageLimit, ...) are deliberately excluded: compacting cannot restore a
// drained pool, it only burns retries and delays auto-rotate / Go rollover.
const REFUSAL_BODY =
  /payload too large|request too large|prompt too long|too many tokens|input too (?:large|long)|context (?:length|limit|window) (?:exceeded|too large|too long)|maximum context length(?: exceeded| is)|exceeds? (?:the )?max(?:imum)?(?: context)?(?: length| tokens)|n_max_tokens|too (?:many|long).*?(?:tokens|context)/i

const QUOTA_BODY =
  /FreeUsageLimit|free usage limit|BudgetLimit|GoUsageLimit|usage limit|limit reached|quota/i

export function isQuotaRefusal(bodyText: string): boolean {
  return QUOTA_BODY.test(bodyText)
}

export function isCompactRetryEligible(status: number, bodyText: string): boolean {
  // A 413 whose body names a quota is a quota refusal wearing a size code:
  // compacting cannot restore a drained pool, so it must not be retried here.
  if (status === 413) return !isQuotaRefusal(bodyText)
  if (status !== 400) return false
  return REFUSAL_BODY.test(bodyText) && !isQuotaRefusal(bodyText)
}

export function isPromptTooLong(bodyText: string): boolean {
  return /prompt too long/i.test(bodyText)
}

type ChatBody = Record<string, unknown>

function truncateText(text: string, max: number): string {
  if (text.length <= max) return text
  if (max <= 0) return ""
  return text.slice(0, max)
}

function shrinkMessage(message: unknown, max: number): unknown {
  if (!message || typeof message !== "object") return message
  const value = message as Record<string, unknown>
  if (typeof value.content === "string") return { ...value, content: truncateText(value.content, Math.max(0, max)) }
  if (!Array.isArray(value.content)) return value
  let remaining = Math.max(0, max)
  return {
    ...value,
    content: value.content.map((part) => {
      if (!part || typeof part !== "object" || (part as { type?: unknown }).type !== "text") return part
      const text = String((part as { text?: unknown }).text ?? "")
      const kept = truncateText(text, remaining)
      remaining = Math.max(0, remaining - kept.length)
      return { ...part, text: kept }
    }),
  }
}

function stripDescriptions(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripDescriptions)
  if (!value || typeof value !== "object") return value
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([key]) => key !== "description")
      .map(([key, entry]) => [key, stripDescriptions(entry)]),
  )
}

function toolCallIDs(message: unknown): string[] {
  const m = message as {
    tool_calls?: Array<{ id?: unknown }>
    tool_call_id?: unknown
    call_id?: unknown
    type?: unknown
  } | null
  const ids: string[] = []
  if (Array.isArray(m?.tool_calls)) for (const c of m.tool_calls) if (typeof c?.id === "string") ids.push(c.id)
  // Responses API shape: {type:"function_call", call_id} / {type:"function_call_output", call_id}
  if (m?.type === "function_call" && typeof m.call_id === "string") ids.push(m.call_id)
  return ids
}

function toolResultID(message: unknown): string | undefined {
  const m = message as { tool_call_id?: unknown; call_id?: unknown; type?: unknown } | null
  if (typeof m?.tool_call_id === "string") return m.tool_call_id
  if (m?.type === "function_call_output" && typeof m.call_id === "string") return m.call_id
  return undefined
}

function isToolResultMessage(message: unknown): boolean {
  const role = String((message as { role?: unknown })?.role ?? "")
  const type = String((message as { type?: unknown })?.type ?? "")
  return role === "tool" || role === "function" || type === "function_call_output"
}

function isToolCallMessage(message: unknown): boolean {
  return String((message as { type?: unknown })?.type ?? "") === "function_call"
}

/**
 * Remove orphan tool messages left by slicing/dropping: a `tool`/`function`
 * result whose call was dropped, and a trailing assistant `tool_calls`
 * message whose results were dropped. Providers reject both directions
 * ("No tool call found for function call output ..." and dangling calls).
 * Mutates in place; preserves at least the newest message.
 */
function pairSafeWindow(messages: unknown[]): void {
  const callIDs = new Set<string>()
  for (const m of messages) for (const id of toolCallIDs(m)) callIDs.add(id)
  const resultIDs = new Set<string>()
  for (const m of messages) {
    const id = toolResultID(m)
    if (id !== undefined) resultIDs.add(id)
  }
  // Tool results without their call are orphans: drop them (including a
  // trailing newest result whose call was compacted away).
  for (let i = messages.length - 1; i >= 0; i--) {
    const id = toolResultID(messages[i])
    if (isToolResultMessage(messages[i]) && id !== undefined && !callIDs.has(id)) messages.splice(i, 1)
  }
  // Calls (chat tool_calls or Responses function_call) whose results were
  // dropped would dangle — including a trailing newest assistant call.
  for (let i = messages.length - 1; i >= 0; i--) {
    const ids = toolCallIDs(messages[i])
    if (ids.length && ids.some((id) => !resultIDs.has(id))) messages.splice(i, 1)
  }
  void isToolCallMessage
}

/**
 * The request body compacted until its serialized size fits the budget:
 * tool-schema descriptions are stripped first (ten kept tools with full
 * descriptions can exceed the whole budget on their own), then tools are
 * dropped if they still dominate, then the oldest tail messages go, then the
 * longest remaining message is truncated. The system message and the newest
 * message survive as long as possible, so the actual last question stays
 * intact. Returns undefined when the body cannot be made smaller.
 */
export function compactChatBody(body: unknown, budget = COMPACT_RETRY_BUDGET): string | undefined {
  if (!body || typeof body !== "object" || Array.isArray(body)) return undefined
  const original = JSON.stringify(body)
  const out: ChatBody = { ...(body as ChatBody) }
  const key = Array.isArray(out.messages) ? "messages" : Array.isArray(out.input) ? "input" : undefined
  if (!key) return undefined
  // Keep the system message plus the newest tail; older history is what made
  // the second message in a session fail while the first one worked.
  const all = out[key] as unknown[]
  const system = all.filter((message) => (message as { role?: unknown } | null)?.role === "system")
  const rest = all.filter((message) => (message as { role?: unknown } | null)?.role !== "system")
  const tail = rest.slice(-6).map((message) => shrinkMessage(message, 2500))
  out[key] = [...system.slice(0, 1), ...tail]
  pairSafeWindow(out[key] as unknown[])
  const messages = out[key] as unknown[]
  if (system.length && messages.length) messages[0] = shrinkMessage(messages[0], 3200)

  const size = () => JSON.stringify(out).length
  let guard = 0
  while (size() > budget && guard++ < 64) {
    const excess = size() - budget
    if (out.tools !== undefined) {
      const toolsSize = JSON.stringify(out.tools).length
      if (toolsSize > 4000) {
        const stripped = stripDescriptions(out.tools)
        if (JSON.stringify(stripped).length < toolsSize) {
          out.tools = stripped
          continue
        }
      }
      if (toolsSize > budget * 0.6) {
        delete out.tools
        delete out.tool_choice
        continue
      }
    }
    const droppable = messages.findIndex(
      (message, index) => index < messages.length - 1 && (message as { role?: unknown })?.role !== "system",
    )
    if (droppable !== -1 && messages.length > 2) {
      messages.splice(droppable, 1)
      pairSafeWindow(messages)
      continue
    }
    // Measure by serialized length so non-text payload (image_url parts,
    // tool arguments, Responses items) counts toward the budget too.
    let longest = -1
    let longestLen = 0
    messages.forEach((message, index) => {
      const len = JSON.stringify(message)?.length ?? 0
      if (len > longestLen) {
        longest = index
        longestLen = len
      }
    })
    if (longest !== -1 && longestLen > 200) {
      const target = Math.max(200, longestLen - excess - 16)
      const shrunk = shrinkMessage(messages[longest], target)
      if (JSON.stringify(shrunk).length >= longestLen) {
        // Text-only shrinking cannot reduce this message (non-text payload):
        // drop it unless it is the newest message, then truncate hard.
        if (longest !== messages.length - 1) {
          messages.splice(longest, 1)
          pairSafeWindow(messages)
          continue
        }
        break
      }
      messages[longest] = shrunk
      continue
    }
    if (out.tools !== undefined) {
      delete out.tools
      delete out.tool_choice
      continue
    }
    break
  }
  const compact = JSON.stringify(out)
  // Only retry with a body that actually fits the budget (or is at least
  // smaller than the refused original when the budget is unreachable because
  // the newest message alone exceeds it is still useless): require fit.
  if (compact.length <= budget) return compact.length < original.length ? compact : undefined
  return undefined
}
