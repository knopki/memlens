/**
 * Console action route.
 *
 * #region moduleContract
 * @modulecontract
 * @purpose Route one console action over HTTP to the shared backend, so a user curates the store
 *   from the browser.
 * @scope
 *  - The delete permission of the CLI, read from --allow-delete.
 *  - NOT: the edit rules, the action dispatch, the read routes, and the compaction job code.
 * @invariants A delete of one record or of one scope needs --allow-delete and confirmation.
 * @dependencies USES API: @memlens/core
 * @keywords ui, action, route, delete, compact
 * #endregion moduleContract
 */

import { consoleActionRoute, type Fields, type ScopeKey } from "@memlens/core";
import type { Runtime } from "../runtime.js";
import { type HostOptions, hostOf } from "./http.js";

// #region FUNC_actionRoute
/** @purpose Send one console action to the shared route, so the CLI holds no action rule. */
export function actionRoute(
	runtime: Runtime,
	fields: Fields,
	scope: ScopeKey,
	options: HostOptions,
): unknown {
	return consoleActionRoute(hostOf(runtime), fields, scope, {
		allowDelete: options.allowDelete === true,
	});
}
// #endregion FUNC_actionRoute
