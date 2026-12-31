// Compatibility surface for @opencode/ai/route consumers that predate the
// providers refactor (core diagnostics + tests). Re-exports the executor and
// client primitives from their new locations; new code should import from
// @opencode/ai directly.
export { RequestExecutor } from "./route/executor.js"
export { classifyProviderFailure, providerErrorMessage } from "./provider-error.js"
