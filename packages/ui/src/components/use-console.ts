/**
 * #region moduleContract
 * @purpose Give each shell and each screen one read of the console state, so no caller holds the
 *   subscribe call of the store.
 * @scope The React hook over the console API. NOT: the store, the controller, and the screens.
 * @keywords hook, console, state, subscribe, react
 * #endregion moduleContract
 */

import { useSyncExternalStore } from "react";
import type { ConsoleApi, ConsoleState } from "../model/console.js";

// #region FUNC_useConsole
/** @purpose Subscribe a component to the console state, so each change rerenders the component. */
export function useConsole(api: ConsoleApi): ConsoleState {
	return useSyncExternalStore(
		api.subscribe,
		() => api.state,
		() => api.state,
	);
}
// #endregion FUNC_useConsole
