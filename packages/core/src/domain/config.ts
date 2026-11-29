/**
 * #region moduleContract
 * @modulecontract
 * @purpose Give the configuration rules over plain values, so each frontend picks the same store
 *   path, offers the same profile names, and applies the same glob match.
 * @scope
 *  - The pure rules over typed values: the store path pick, the profile names, the glob match, and
 *    the listing of one scope key.
 *  - NOT: reading a layer, parsing TOML, the platform paths, and the merge of the layers.
 * @invariants This module reads no file and imports no parse library.
 * @keywords config, rule, glob, profile, store path, scope list
 * #endregion moduleContract
 */

import { debuglog } from "node:util";
import type { ScopeKey } from "../types/primitives.js";
import type { BaseConfig, Glob, Path, StoreConfig } from "./config-types.js";
import { isCatalogKey } from "./scope.js";

const debug = debuglog("memlens:config");

// #region FUNC_storePath
/**
 * @purpose Pick the store path by the fixed order, so each frontend opens the same directory.
 * @param flag - The value of `--store`, or null.
 * @param env - The value of `MEMLENS_STORE`, or null.
 * @param base - The store section of the base layer.
 * @returns The store path: the flag first, then the environment, then the file.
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
/**
 * @purpose List the profile names that a console offers, so the switcher always holds one name.
 * @invariants The list follows the base file order. The list ends with the fallback name when the
 *   base file does not name it.
 * @param base - The base layer.
 * @param fallback - The effective profile name of the session.
 * @returns The offered profile names. The list holds at least the fallback name.
 */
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

const globPatterns = new Map<string, RegExp>();

// #region FUNC_globMatches
/**
 * @purpose Match one glob, so scope lists, rules, and model globs share one rule.
 * @param glob - The pattern. The part `*` matches any text, and the rest matches itself.
 * @param value - The key or name to test.
 * @returns True when the whole value matches the glob.
 * @invariant One glob text compiles at most once, because scope lists compare it with every scope.
 */
export function globMatches(glob: Glob, value: string): boolean {
	let re = globPatterns.get(glob);
	if (re === undefined) {
		re = new RegExp(`^${glob.split("*").map(escapeRegExp).join(".*")}$`);
		globPatterns.set(glob, re);
	}
	return re.test(value);
}
// #endregion FUNC_globMatches

// #region FUNC_listed
/** @purpose Tell whether the globs of one profile list one scope key, so one rule serves each caller. */
export function listed(globs: readonly Glob[], key: ScopeKey): boolean {
	return !isCatalogKey(key) && globs.some((glob) => globMatches(glob, key));
}
// #endregion FUNC_listed

function escapeRegExp(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
