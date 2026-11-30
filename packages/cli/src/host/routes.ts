/**
 * #region moduleContract
 * @modulecontract
 * @purpose Bind each API route of the console to its shared backend operation, so the browser
 *   reaches one rule set through no route rule of its own.
 * @scope
 *  - The routes view, search, open, catalog, and action.
 *  - NOT: the read rules, the action rules, the transport, and the scope resolution.
 * @keywords ui, view, search, open, catalog, action, route
 * #endregion moduleContract
 */

import {
	consoleActionRoute,
	consoleCatalog,
	consoleOpen,
	consoleSearch,
	consoleViewAnswer,
} from "@memlens/core";
import type { Handler } from "./http.js";

/** Each API route of the console. A POST goes to the action route. */
export const ROUTES: Readonly<Record<string, Handler>> = {
	"/api/view": consoleViewAnswer,
	"/api/search": consoleSearch,
	"/api/open": consoleOpen,
	"/api/catalog": consoleCatalog,
	"/api/action": consoleActionRoute,
};
