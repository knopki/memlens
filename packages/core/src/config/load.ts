/**
 * #region moduleContract
 * @modulecontract
 * @purpose Read the three configuration layers into one complete shape each, so the merge works
 *   on plain values and no caller sees a raw file value.
 * @scope The public load of the base TOML text, the harness patch row, and the agent preset row.
 *  NOT: the schemas, the merge, and the platform paths.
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
import { parseLayer } from "./errors.js";
import { baseSchema, patchSchema, presetSchema } from "./schema.js";

const debug = debuglog("memlens:config");

// #region FUNC_loadBaseConfig
/**
 * @purpose Read the base TOML file into a complete layer. An absent file is the default layer,
 *   and no parser runs.
 */
export function loadBaseConfig(
	text: string | null,
	defaultStorePath: Path,
): BaseConfig {
	if (text === null) {
		const layer = parseLayer<BaseConfig>(baseSchema(defaultStorePath), {});
		debug("Base config loaded", { event: "base", absent: true });
		return layer;
	}
	const value = parseToml(text) as unknown;
	const layer = parseLayer<BaseConfig>(baseSchema(defaultStorePath), value);
	debug("Base config loaded", {
		event: "base",
		profiles: Object.keys(layer.profile).length,
		defaultProfile: layer.defaultProfile,
	});
	return layer;
}
// #endregion FUNC_loadBaseConfig

// #region FUNC_loadPatchConfig
/** @purpose Read the patch row of the harness into a layer, so the harness profile can override values. */
export function loadPatchConfig(value: unknown): PatchConfig {
	if (value === undefined) return {};
	const patch = parseLayer<PatchConfig>(patchSchema, value);
	debug("Patch config loaded", { event: "patch", keys: Object.keys(patch) });
	return patch;
}
// #endregion FUNC_loadPatchConfig

// #region FUNC_loadPresetConfig
/** @purpose Read an agent preset into a layer, so one agent can override values of its profile. */
export function loadPresetConfig(value: unknown): PresetConfig {
	if (value === undefined) return {};
	const preset = parseLayer<PresetConfig>(presetSchema, value);
	debug("Preset config loaded", { event: "preset", profile: preset.profile });
	return preset;
}
// #endregion FUNC_loadPresetConfig
