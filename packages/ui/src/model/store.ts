/**
 * #region moduleContract
 * @purpose Hold the console state in one observable store, so a React shell reads it through
 * useSyncExternalStore.
 * @scope The snapshot, the patch, and the listener list. NOT: the behaviour, the DOM, the storage,
 * and the transport.
 * @invariants The snapshot keeps its reference until a change. A set gives a new state object.
 * @keywords store, state, snapshot, subscribe, patch
 * #endregion moduleContract
 */

import type { ConsoleState } from "./console.js";

// #region INTERFACE_ConsoleStore
/** @purpose Give one console state to the controller and to the shell. */
export interface ConsoleStore {
	getSnapshot(): ConsoleState;
	set(patch: Partial<ConsoleState>): void;
	subscribe(listener: () => void): () => void;
}
// #endregion INTERFACE_ConsoleStore

// #region FUNC_createConsoleStore
/** @purpose Build one store from the first state of a page. */
export function createConsoleStore(initial: ConsoleState): ConsoleStore {
	let state = initial;
	const listeners = new Set<() => void>();
	return {
		getSnapshot: () => state,
		set(patch) {
			state = { ...state, ...patch };
			for (const listener of listeners) listener();
		},
		subscribe(listener) {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
	};
}
// #endregion FUNC_createConsoleStore
