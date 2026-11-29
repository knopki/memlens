/**
 * #region moduleContract
 * @purpose Build one console from its port, its storage, and its route pair, so a host wires no
 *   store, no text function, and no controller of its own.
 * @scope The console factory and the facts that it takes. NOT: the transport, the address rules,
 *   and the markup.
 * @invariants A host that gives no first state gets the first state of the package.
 * @invariants A host that gives no text function gets the message table of the current language, so
 *   a language change reaches each later message.
 * @dependencies USES API: ../i18n.js, ./controller.js, ./state.js, ./store.js
 * @keywords console, factory, api, store, controller, text, first state
 * #endregion moduleContract
 */

import { fill, messages } from "../i18n.js";
import type { Route } from "../route.js";
import type { Step } from "../types.js";
import type {
	ConsoleApi,
	ConsoleState,
	ConsoleStorage,
	StorePort,
	Translate,
} from "./console.js";
import { createConsoleController } from "./controller.js";
import { INITIAL_STATE } from "./state.js";
import { createConsoleStore } from "./store.js";

// #region INTERFACE_ConsoleFacts
/**
 * @purpose Hold the parts that one host gives to its console.
 * @invariants The port holds the transport of the host. The route pair holds the address rules of
 *   the host.
 */
export interface ConsoleFacts {
	readonly port: StorePort;
	readonly storage: ConsoleStorage;

	/** The state of the first visit. The default is the first state of the package. */
	readonly initial?: ConsoleState;

	/** The text function of the host. The default reads the current language. */
	readonly t?: Translate;
	readonly readRoute: () => Route;
	readonly writeRoute: (route: Route, step: Step) => void;
}
// #endregion INTERFACE_ConsoleFacts

// #region FUNC_createConsole
/**
 * @purpose Build one console: its store, its text function, its controller, and its api.
 * @invariants The api state reads the current snapshot, so the screen store stays stable.
 * @param facts - The port, the storage, the first state, the text function, and the route pair of
 *   the host.
 */
export function createConsole(facts: ConsoleFacts): ConsoleApi {
	const store = createConsoleStore(facts.initial ?? INITIAL_STATE);
	const t: Translate =
		facts.t ??
		((key, values = {}) =>
			fill(messages(store.getSnapshot().lang)[key], values));
	const call = createConsoleController({
		port: facts.port,
		storage: facts.storage,
		store,
		t,
		readRoute: facts.readRoute,
		writeRoute: facts.writeRoute,
	});
	return {
		get state(): ConsoleState {
			return store.getSnapshot();
		},
		subscribe: store.subscribe,
		t,
		call,
	};
}
// #endregion FUNC_createConsole
