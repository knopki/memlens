/**
 * #region moduleContract
 * @purpose Route one console action of the tab to the shared backend, so a user curates the store
 *   from the harness GUI.
 * @scope
 *  - The delete permission of the plugin host, granted through the harness Remote service.
 *  - NOT: the edit rules, the action dispatch, the reads, the transport, and the compaction job
 *    code.
 * @invariants A delete still needs confirmation.
 * @dependencies USES API: @memlens/core
 * @keywords console, action, route, delete, compact
 * #endregion moduleContract
 */

import { consoleActionRoute } from "@memlens/core";
import { type ConsoleRequest, hostOf } from "./scope.js";

// #region FUNC_actionRoute
/** @purpose Send one console action to the shared route, so the plugin holds no action rule. */
export function actionRoute(request: ConsoleRequest): unknown {
	const { memory, scope, fields } = request;
	return consoleActionRoute(hostOf(memory), fields, scope, {
		allowDelete: true,
	});
}
// #endregion FUNC_actionRoute
