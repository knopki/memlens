/**
 * #region moduleContract
 * @modulecontract
 * @purpose Keep the summary tree consistent with the notes, by the node deletes that a write owes.
 * @scope The covering delete of the write path and the range delete of a shift.
 *        NOT: the validity rules. The view module owns them.
 * @invariants A node covers the slot range `[start, start + 2^level)` of one scope.
 * @invariants A write that changes a covered slot deletes the node in the same transaction, so the read keys guard against a missed path.
 * @dependencies USES API: node:sqlite
 * @keywords node, summary, cover, delete, shift
 * #endregion moduleContract
 */

import type { DatabaseSync } from "node:sqlite";
import { debuglog } from "node:util";
import type { ScopeKey } from "../types/primitives.js";

const debug = debuglog("memlens:nodes");

// #region FUNC_deleteCovering
/**
 * @purpose Delete each node of a scope that covers one slot, at every level.
 * @invariants The caller runs the statement inside the write transaction of the change.
 * @returns The count of deleted node rows.
 */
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
/**
 * @purpose Delete each node of a scope that intersects one slot range.
 * @invariants A tail shift calls this for the whole shifted range in the same transaction.
 * @returns The count of deleted node rows.
 */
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
