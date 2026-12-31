import { statModel } from "@opencode/stats-core/domain/model-normalization"

const glmFlashModel = "glm-5.3-flash"

<<<<<<< HEAD:packages/stats/app/src/lib/model-name.ts
||||||| parent of 449c128a5b (fix(data): guard alias and catalog lookups against Object.prototype keys (#66670)):packages/data/app/src/lib/model-name.ts
// The stealth name a model was served under before its release, shown on its page as "Formerly …".
const formerNames: Record<string, string> = {
  [glmFlashModel]: "ox-alpha",
  "muse-ember-1.0": "crouton-alpha",
}

=======
// The stealth name a model was served under before its release, shown on its page as "Formerly …".
const formerNames = new Map([
  [glmFlashModel, "ox-alpha"],
  ["muse-ember-1.0", "crouton-alpha"],
])

>>>>>>> 449c128a5b (fix(data): guard alias and catalog lookups against Object.prototype keys (#66670)):packages/data/app/src/lib/model-name.ts
// The public name of a model that has stats but no catalog entry, such as a stealth model.
export function publicModelName(model: string) {
  if (model === "unknown") return undefined
  if (model === glmFlashModel) return "GLM-5.3-Flash"
  return model
}

export function formerModelName(model: string) {
<<<<<<< HEAD:packages/stats/app/src/lib/model-name.ts
  return statModel(model, undefined) === glmFlashModel ? "ox-alpha" : undefined
||||||| parent of 449c128a5b (fix(data): guard alias and catalog lookups against Object.prototype keys (#66670)):packages/data/app/src/lib/model-name.ts
  return formerNames[statModel(model, undefined)]
=======
  return formerNames.get(statModel(model, undefined))
>>>>>>> 449c128a5b (fix(data): guard alias and catalog lookups against Object.prototype keys (#66670)):packages/data/app/src/lib/model-name.ts
}
