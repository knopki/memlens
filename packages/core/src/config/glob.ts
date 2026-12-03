/**
 * #region moduleContract
 * @purpose Apply one glob language to configuration rules and profile scope lists.
 * @scope Picomatch matching, scope visibility, and concrete scope keys for profile fallbacks.
 * @invariants Each pattern compiles once with `dot: true`.
 * @dependencies USES API: picomatch compiles glob patterns and scans pattern syntax.
 * @keywords config, glob, picomatch, scope, profile
 * #endregion moduleContract
 */

import picomatch from "picomatch";
import type { Glob } from "../domain/config-types.js";
import { isCatalogKey, validateScopeKey } from "../domain/scope.js";
import type { ScopeKey } from "../types/primitives.js";

const patterns = new Map<string, ReturnType<typeof picomatch>>();

// #region FUNC_globMatches
/** @purpose Match configuration patterns with hidden paths included. */
export function globMatches(glob: Glob, value: string): boolean {
	let match = patterns.get(glob);
	if (match === undefined) {
		match = picomatch(glob, { dot: true });
		patterns.set(glob, match);
	}
	return match(value);
}
// #endregion FUNC_globMatches

// #region FUNC_listed
/** @purpose Tell whether a profile lists one scope, with catalog keys excluded. */
export function listed(globs: readonly Glob[], key: ScopeKey): boolean {
	return !isCatalogKey(key) && globs.some((glob) => globMatches(glob, key));
}
// #endregion FUNC_listed

// #region FUNC_concreteScopeKey
/** @purpose Tell a concrete scope key from a profile pattern, so a fallback names one scope only. */
export function concreteScopeKey(key: string): key is ScopeKey {
	const pattern = picomatch.scan(key);
	return !pattern.isGlob && !pattern.negated && validateScopeKey(key);
}
// #endregion FUNC_concreteScopeKey
