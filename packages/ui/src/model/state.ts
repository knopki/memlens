/**
 * #region moduleContract
 * @purpose Give each host one first state of the console, so no host writes its own literal of the
 *   state fields.
 * @scope The state of a first visit. NOT: the store, the address rules, and the screen payloads.
 * @invariants A first visit starts on the overview of the default profile with no filter, in
 *   English, and in the system theme.
 * @keywords state, initial, first visit, default, console
 * #endregion moduleContract
 */

import { DEFAULT_ROUTE } from "../route.js";
import type { ConsoleState } from "./console.js";

// #region CONST_INITIAL_STATE
/**
 * @purpose Hold the state of a first visit of one console.
 * @invariants The screen and the limit come from the default route, so the first state and the
 *   first address agree.
 */
export const INITIAL_STATE: ConsoleState = {
	model: undefined,
	profile: "",
	scope: "",
	screen: DEFAULT_ROUTE.screen,
	lang: "en",
	theme: "system",
	busy: false,
	generation: 0,
	selection: undefined,
	hits: [],
	query: "",
	kinds: [],
	since: "",
	until: "",
	due: false,
	limit: DEFAULT_ROUTE.limit,
	searchScope: null,
	reviewKind: "",
	job: undefined,
	jobError: "",
	status: { text: "", error: false },
	dialog: null,
};
// #endregion CONST_INITIAL_STATE
