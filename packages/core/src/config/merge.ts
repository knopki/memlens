/**
 * #region moduleContract
 * @modulecontract
 * @purpose Merge the three configuration layers into one resolved configuration, so each caller
 *   reads one object and no frontend repeats the merge orders.
 * @scope
 *  - The merge of the base, the patch, and the preset over typed values.
 *  - NOT: reading a layer and the pure rules over typed values.
 * @invariants
 *  - A later layer wins over an earlier layer: the base, then the patch, then the preset.
 *    A table merges with a table, and a scalar or a list replaces.
 *  - A profile name that the base file does not list resolves to the default profile values.
 * @usecases
 *  - Resolve: caller => gives three layers => gets one resolved configuration
 * @keywords config, merge, resolve, layer, profile, budget
 * #endregion moduleContract
 */

import { debuglog } from "node:util";
import {
	type BaseConfig,
	type Budget,
	DEFAULT_BUDGET,
	type PatchConfig,
	type PresetConfig,
	type ProfileConfig,
	type ResolvedConfig,
} from "../domain/config-types.js";

const debug = debuglog("memlens:config");

/** The values of a profile that the base file does not list. */
const defaultProfile = (): ProfileConfig => ({
	scopes: ["*"],
	budget: { ...DEFAULT_BUDGET },
});

// #region FUNC_resolveConfig
/**
 * @purpose Merge the three layers into one resolved configuration, so each caller reads one object.
 * @ensures A profile name that the base file does not list resolves to the default profile values.
 * @param base - The base layer.
 * @param patch - The patch layer. Give an empty object when no patch exists.
 * @param preset - The preset layer, or null.
 * @returns The resolved configuration. `defaultProfile` holds the effective profile name.
 */
export function resolveConfig(
	base: BaseConfig,
	patch: PatchConfig,
	preset: PresetConfig | null,
): ResolvedConfig {
	const name =
		preset?.profile || patch.defaultProfile || base.defaultProfile || "default";
	const named = base.profile[name];
	if (named === undefined) {
		debug("Profile absent; the default profile values apply", {
			event: "resolve-profile-default",
			profile: name,
		});
	}
	const values = named ?? defaultProfile();
	const budget: Budget = {
		...values.budget,
		...(patch.budget ?? {}),
		...(preset?.budget ?? {}),
	};
	const profile: ProfileConfig = {
		scopes: values.scopes,
		budget,
		subagents: values.subagents ?? "propose",
	};
	const result: ResolvedConfig = {
		language: base.language,
		defaultProfile: name,
		store: { ...base.store, ...(patch.store ?? {}) },
		profile,
		budget,
		scope_default: base.scope_default,
		nudge: { ...base.nudge, ...(patch.nudge ?? {}), ...(preset?.nudge ?? {}) },
		compaction: { ...base.compaction, ...(patch.compaction ?? {}) },
		review: base.review,
		customPrompt: preset?.customPrompt ?? patch.customPrompt ?? null,
		customPromptAppend:
			preset?.customPromptAppend ?? patch.customPromptAppend ?? null,
	};
	debug("Config resolved", {
		event: "resolve",
		profile: name,
		here: budget.here,
		directions: budget.directions,
	});
	return result;
}
// #endregion FUNC_resolveConfig
