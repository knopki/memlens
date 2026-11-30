/**
 * #region moduleContract
 * @purpose Resolve the fields and the scope of one console request, so every handler works on one
 *   scope that the profile of the request lists.
 * @scope
 *  - The request type, the request scope, and the backend context of one request.
 *  - NOT: the transport, the reads, the actions, the status, and the listed scope check.
 * @invariants The session supplies the active scope and the profile of a session request. A profile
 *   request names its profile, and the host file gives its fallback scope.
 * @invariants The plugin host permits the delete action through the harness Remote service.
 * @keywords console, scope, profile, request, field, host
 * #endregion moduleContract
 */

import { debuglog } from "node:util";
import type { Agent } from "@deepseek-ai/dsh-agent";
import {
	allowedScope,
	type ConsoleHost,
	concreteScopeKey,
	type Fields,
	newestScope,
	type ScopeKey,
} from "@memlens/core";
import type { AgentMemory } from "../service.js";
import { listedInProfile, visibleScopeList } from "../tools/shared.js";

const debug = debuglog("memlens:plugin:console");

// #region INTERFACE_ConsoleRequest
/**
 * @purpose Give each console handler the memory inputs, the scope, the fields, and the profiles.
 * @invariants The transport resolves the surface. The handler reads no other profile or store.
 */
export interface ConsoleRequest {
	readonly memory: AgentMemory;
	readonly scope: ScopeKey;
	readonly fields: Fields;

	/** The live agent of a session request. A profile request holds none. */
	readonly agent?: Agent;

	/** The profile names of the base file, so the console offers each profile. */
	readonly profiles: readonly string[];
}
// #endregion INTERFACE_ConsoleRequest

// #region FUNC_hostOf
/**
 * @purpose Give the backend context of one console request, so each operation holds no host rule.
 * @invariants The context states the store path of the memory, the profile names of the base file,
 *   and the delete permission of the plugin host.
 */
export function hostOf(request: ConsoleRequest): ConsoleHost {
	const { memory } = request;
	return {
		store: memory.store,
		config: memory.config,
		scopes: visibleScopeList(memory),
		profiles: request.profiles,
		path: memory.config.store.path,
		allowDelete: true,
	};
}
// #endregion FUNC_hostOf

// #region FUNC_requestScope
/**
 * @purpose Give each console request one listed scope, so each handler shares the default rule.
 * @invariants A requested scope wins. With no request, the newest listed scope applies when the
 *   caller asks for it, else the active scope of the session applies when the profile lists it, and
 *   the first visible scope applies otherwise.
 * @invariants A store that is not open reads no row, so the profile scopes and the active scope
 *   give the answer. That answer needs no listed scope, because the store serves no read. The
 *   fallback takes no scope pattern, so the answer names one concrete scope.
 *   A surface then reports the store state and no failed scope.
 */
export function requestScope(
	memory: AgentMemory,
	requested: string,
	newest = false,
): ScopeKey {
	// The scope check reads the profile of the configuration only.
	const check: Pick<ConsoleHost, "config"> = { config: memory.config };
	if (requested) return allowedScope(check, requested);
	const visible = memory.storeState.ready ? visibleScopeList(memory) : [];
	const active = memory.scope;
	const fresh =
		newest && visible.length > 0 ? newestScope(memory.store, visible) : null;
	const first =
		visible[0] ?? memory.config.profile.scopes.find(concreteScopeKey) ?? active;
	const scope = fresh ?? (listedInProfile(memory, active) ? active : first);
	debug("Scope resolved", {
		event: "scope",
		scope,
		active,
		requested: requested !== "",
	});
	// A store that is not open serves no read, so the answer states the fallback without the profile
	// check. A requested scope still passes the check, because the request names it.
	return requested === "" && !memory.storeState.ready
		? scope
		: allowedScope(check, scope);
}
// #endregion FUNC_requestScope
