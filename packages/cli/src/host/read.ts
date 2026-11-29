/**
 * Console read routes.
 *
 * #region moduleContract
 * @modulecontract
 * @purpose Answer each console read over HTTP through the shared backend, so the browser shows one
 *   view without a store handle of its own.
 * @scope
 *  - The routes view, search, open, and catalog, and the host facts of the view answer.
 *  - NOT: the action route, the transport, and the read rules.
 * @usecases
 *  - View: client => asks for one scope => gets the console model
 * @dependencies USES API: @memlens/core
 * @keywords ui, view, search, open, catalog, read
 * #endregion moduleContract
 */

import {
	type ConsoleChildren,
	type ConsoleEntry,
	consoleCatalog,
	consoleOpen,
	consoleSearch,
	consoleViewAnswer,
	type Fields,
	type IndexHit,
	profileNames,
	type ScopeKey,
	type SliceLine,
} from "@memlens/core";
import type { Runtime } from "../runtime.js";
import { type Handler, type HostOptions, hostOf } from "./http.js";

// #region FUNC_viewAnswer
/** @purpose Give the console model of one scope with the host facts of the CLI. */
function viewAnswer(
	runtime: Runtime,
	fields: Fields,
	scope: ScopeKey,
	options: HostOptions,
): ReturnType<typeof consoleViewAnswer> {
	return consoleViewAnswer(hostOf(runtime), fields, scope, {
		profiles: profileNames(runtime.base, runtime.base.defaultProfile),
		path: runtime.path,
		allowDelete: options.allowDelete === true,
	});
}
// #endregion FUNC_viewAnswer

/** Each read route of the console. */
export const READ_ROUTES: Readonly<Record<string, Handler>> = {
	"/api/view": viewAnswer,
	"/api/search": (runtime, fields): readonly IndexHit[] =>
		consoleSearch(hostOf(runtime), fields),
	"/api/open": (runtime, fields, scope): ConsoleEntry | ConsoleChildren =>
		consoleOpen(hostOf(runtime), fields, scope),
	"/api/catalog": (runtime, fields, scope): Promise<readonly SliceLine[]> =>
		consoleCatalog(hostOf(runtime), fields, scope),
};
