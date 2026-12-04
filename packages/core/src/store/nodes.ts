/**
 * #region moduleContract
 * @modulecontract
 * @purpose Keep the summary tree consistent with the notes, by the node deletes that a write owes.
 * @scope The covering delete of the write path and the tail delete of a change of the note order.
 *        NOT: the validity rules. The view module owns them.
 * @invariants A node covers the slot range `[start, start + 2^level)` of one scope.
 * @invariants A write that changes a covered slot deletes the node in the same transaction, so the read keys guard against a missed path.
 * @keywords node, summary, cover, delete, rank
 * #endregion moduleContract
 */

import type { DatabaseSync } from "node:sqlite";
import { debuglog } from "node:util";
import type { ScopeKey } from "../types/primitives.js";

const debug = debuglog("memlens:nodes");

// #region FUNC_deleteCovering
/** @purpose Delete each node of a scope that covers one slot, at every level. */
export function deleteCovering(
	db: DatabaseSync,
	scope: ScopeKey,
	pos: number,
): number {
	const result = db
		.prepare(
			"DELETE FROM nodes WHERE scope = ? AND start <= ? AND ? < start + (1 << level)",
		)
		.run(scope, pos, pos);
	debug("Nodes cover delete", {
		event: "cover_delete",
		slot: pos,
		deleted: result.changes,
	});
	return Number(result.changes);
}
// #endregion FUNC_deleteCovering

// #region FUNC_deleteRange
/** @purpose Delete each node of a scope that intersects one slot range. */
export function deleteRange(
	db: DatabaseSync,
	scope: ScopeKey,
	from: number,
	to: number,
): number {
	const result = db
		.prepare(
			"DELETE FROM nodes WHERE scope = ? AND start < ? AND start + (1 << level) > ?",
		)
		.run(scope, to, from);
	debug("Nodes range delete", {
		event: "range_delete",
		from,
		to,
		deleted: result.changes,
	});
	return Number(result.changes);
}
// #endregion FUNC_deleteRange

// #region FUNC_deleteFromRank
/**
 * @purpose Delete each node of a scope that covers a slot at or above one slot.
 * @invariants A row that enters or leaves a scope moves each slot above it, so each node over that
 *   part of the scope is invalid.
 */
export function deleteFromRank(
	db: DatabaseSync,
	scope: ScopeKey,
	from: number,
): number {
	const result = db
		.prepare("DELETE FROM nodes WHERE scope = ? AND start + (1 << level) > ?")
		.run(scope, from);
	debug("Nodes tail delete", {
		event: "tail_delete",
		from,
		deleted: result.changes,
	});
	return Number(result.changes);
}
// #endregion FUNC_deleteFromRank
