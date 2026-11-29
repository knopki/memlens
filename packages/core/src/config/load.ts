/**
 * #region moduleContract
 * @modulecontract
 * @purpose Read the three configuration layers into one complete shape each, so the merge works
 *   on plain values and no caller sees a raw file value.
 * @scope
 *  - The public load of the base TOML text, the harness patch row, and the agent preset row.
 *  - NOT: the merge of the layers, the platform paths, and the pure rules over typed values.
 * @invariants
 *  - A later layer wins over an earlier layer: the base, then the patch, then the preset.
 *    A table merges with a table, and a scalar or a list replaces.
 *  - The preset holds no compaction key. The base and the patch select the compaction route.
 *  - An absent base file is the default layer, and no parser runs for it.
 *  - Each layer leaves the reader complete, so the merge works on plain spreads.
 * @dependencies USES API: smol-toml
 * @keywords config, toml, layer, patch, preset, load
 * #endregion moduleContract
 */

import { debuglog } from "node:util";
import { parse as parseToml } from "smol-toml";
import type {
	BaseConfig,
	PatchConfig,
	Path,
	PresetConfig,
} from "../domain/config-types.js";
import {
	defaultProfile,
	expectKeys,
	expectRecord,
	expectString,
	readBudget,
	readCompaction,
	readNudge,
	readPartialCompaction,
	readPartialNudge,
	readPatchStore,
	readProfiles,
	readReview,
	readScopeDefault,
	readStore,
} from "./read.js";

const debug = debuglog("memlens:config");

// #region FUNC_loadBaseConfig
/**
 * @purpose Read the base TOML file into a complete layer, so the rest of the code sees one shape.
 *   An absent file is the default layer, and no parser runs.
 * @param text - The content of `config.toml`, or null when the file is absent.
 * @param defaultStorePath - The store path when the file gives none.
 * @returns The validated base layer with the defaults filled.
 */
export function loadBaseConfig(
	text: string | null,
	defaultStorePath: Path,
): BaseConfig {
	if (text === null) {
		const layer: BaseConfig = {
			language: "en",
			defaultProfile: "default",
			store: readStore(undefined, defaultStorePath),
			profile: readProfiles(undefined),
			scope_default: readScopeDefault(undefined),
			nudge: readNudge(undefined),
			compaction: readCompaction(undefined),
			review: readReview(undefined),
		};
		debug("Base config loaded", { event: "base", absent: true });
		return layer;
	}
	const value = parseToml(text) as unknown;
	const root = expectRecord(value, "config");
	expectKeys(
		root,
		[
			"language",
			"defaultProfile",
			"store",
			"profile",
			"scope_default",
			"nudge",
			"compaction",
			"review",
		],
		"config",
	);

	const store = readStore(root.store, defaultStorePath);
	const profile = readProfiles(root.profile);

	const result: BaseConfig = {
		language:
			root.language === undefined
				? "en"
				: expectString(root.language, "language"),
		defaultProfile:
			root.defaultProfile === undefined
				? "default"
				: expectString(root.defaultProfile, "defaultProfile"),
		store,
		profile,
		scope_default: readScopeDefault(root.scope_default),
		nudge: readNudge(root.nudge),
		compaction: readCompaction(root.compaction),
		review: readReview(root.review),
	};
	debug("Base config loaded", {
		event: "base",
		profiles: Object.keys(profile).length,
		defaultProfile: result.defaultProfile,
	});
	return result;
}
// #endregion FUNC_loadBaseConfig

// #region FUNC_loadPatchConfig
/**
 * @purpose Read the patch row of the harness into a layer, so the harness profile can override values.
 * @param value - The parsed row `memlens` of `cordis.patch.yml`.
 * @returns The validated patch layer. Each key is optional.
 */
export function loadPatchConfig(value: unknown): PatchConfig {
	if (value === undefined) return {};
	const row = expectRecord(value, "patch");
	expectKeys(
		row,
		[
			"store",
			"defaultProfile",
			"budget",
			"compaction",
			"nudge",
			"customPrompt",
			"customPromptAppend",
		],
		"patch",
	);
	const patch: PatchConfig = readOverrides(row, "patch");
	if (row.store !== undefined) patch.store = readPatchStore(row.store);
	if (row.defaultProfile !== undefined)
		patch.defaultProfile = expectString(
			row.defaultProfile,
			"patch.defaultProfile",
		);
	if (row.compaction !== undefined)
		patch.compaction = readPartialCompaction(
			row.compaction,
			"patch.compaction",
		);
	debug("Patch config loaded", { event: "patch", keys: Object.keys(patch) });
	return patch;
}
// #endregion FUNC_loadPatchConfig

// #region FUNC_loadPresetConfig
/**
 * @purpose Read an agent preset into a layer, so one agent can override values of its profile.
 * @invariants An absent `profile` gives no key, so the merge selects the default profile.
 * @invariants A preset cannot override the compaction route.
 * @param value - The parsed preset object. An absent value gives the empty layer.
 * @returns The validated preset layer.
 */
export function loadPresetConfig(value: unknown): PresetConfig {
	if (value === undefined) return {};
	const row = expectRecord(value, "preset");
	expectKeys(
		row,
		["profile", "budget", "nudge", "customPrompt", "customPromptAppend"],
		"preset",
	);
	const preset: PresetConfig = readOverrides(row, "preset");
	if (row.profile !== undefined) {
		preset.profile = expectString(row.profile, "preset.profile");
	}
	debug("Preset config loaded", { event: "preset", profile: preset.profile });
	return preset;
}
// #endregion FUNC_loadPresetConfig

/** The four override keys that the patch and the preset share, read from one row. */
function readOverrides(
	row: Record<string, unknown>,
	where: string,
): PresetConfig {
	const layer: PresetConfig = {};
	if (row.budget !== undefined)
		layer.budget = readBudget(row.budget, `${where}.budget`);
	if (row.nudge !== undefined)
		layer.nudge = readPartialNudge(row.nudge, `${where}.nudge`);
	if (row.customPrompt !== undefined)
		layer.customPrompt = expectString(
			row.customPrompt,
			`${where}.customPrompt`,
		);
	if (row.customPromptAppend !== undefined) {
		layer.customPromptAppend = expectString(
			row.customPromptAppend,
			`${where}.customPromptAppend`,
		);
	}
	return layer;
}
