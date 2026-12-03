/**
 * #region moduleContract
 * @modulecontract
 * @purpose Give the configuration rules over plain values, so each frontend picks the same store
 *   path and offers the same profile names.
 * @scope
 *  - The store path pick and the profile names over typed values.
 *  - NOT: reading a layer, parsing TOML, the platform paths, and the merge of the layers.
 * @invariants This module reads no file.
 * @keywords config, profile, store path
 * #endregion moduleContract
 */

import { debuglog } from "node:util";
import type { BaseConfig, Path, StoreConfig } from "./config-types.js";

const debug = debuglog("memlens:config");

// #region FUNC_storePath
/**
 * @purpose Pick the store path by the fixed order, so each frontend opens the same directory: the
 *   flag first, then the environment, then the file.
 */
export function storePath(
	flag: Path | null,
	env: Path | null,
	base: StoreConfig,
): Path {
	const picked = flag ?? env ?? base.path;
	debug("Store path picked", {
		event: "store-path",
		path: picked,
		source: flag !== null ? "flag" : env !== null ? "env" : "config",
	});
	return picked;
}
// #endregion FUNC_storePath

// #region FUNC_profileNames
/** @purpose List the profile names of the base file, so the switcher always holds the fallback name. */
export function profileNames(base: BaseConfig, fallback: string): string[] {
	const names = Object.keys(base.profile);
	debug("Profile names listed", {
		event: "profile-names",
		named: names.length,
		fallback,
	});
	return names.includes(fallback) ? names : [...names, fallback];
}
// #endregion FUNC_profileNames
