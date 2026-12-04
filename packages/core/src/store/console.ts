/**
 * #region moduleContract
 * @modulecontract
 * @purpose Read the scope counts and the review rows of the console without note documents.
 * @scope The note counts of each scope by state, the due rows, and the next review rows.
 * NOT: the frontier lines, the children of a range, and the maintenance counts. A screen reads those
 * through store/view.ts.
 * @invariants The due list keeps at most CONSOLE_LIST_LIMIT rows. Its total counts every due row.
 * @keywords console, counts, review, due, scope
 * #endregion moduleContract
 */

import { debuglog } from "node:util";
import type { NoteKind, ScopeKey } from "../types/primitives.js";
import { reviewClause, scopeNarrow } from "./reads.js";
import type { Store } from "./store.js";
import type { Note } from "./types.js";

const debug = debuglog("memlens:console");

// #region INTERFACE_ScopeCount
/** @purpose Give the note counts of one scope without its content. */
export interface ScopeCount {
	readonly key: ScopeKey;
	readonly total: number;
	readonly live: number;
	readonly hidden: number;
	readonly deleted: number;
}
// #endregion INTERFACE_ScopeCount

// #region FUNC_scopeCounts
/** @purpose Count each note state per scope without note content. */
export function scopeCounts(store: Store): readonly ScopeCount[] {
	const rows = store
		.handle()
		.prepare(`SELECT scope AS key, COUNT(*) AS total,
		SUM(state = 'live') AS live, SUM(state = 'hidden') AS hidden,
		SUM(state = 'deleted') AS deleted FROM notes GROUP BY scope ORDER BY scope`)
		.all() as unknown as ScopeCount[];
	debug("Scope counts read", { scopes: rows.length });
	return rows;
}
// #endregion FUNC_scopeCounts

/** The greatest count of rows of one list of the console. */
export const CONSOLE_LIST_LIMIT = 50;

/** The note fields that a review list needs. */
type ReviewRow = Pick<
	Note,
	"scope" | "pos" | "ts" | "kind" | "body" | "review_at"
>;

// #region FUNC_reviewRows
/** @purpose Read due notes and the next review dates without documents or summary rows. */
export function reviewRows(
	store: Store,
	scope: ScopeKey,
	now: string,
	kind: NoteKind | null,
): {
	readonly due: readonly ReviewRow[];
	readonly dueTotal: number;
	readonly next: readonly ReviewRow[];
	readonly nextTotal: number;
} {
	const args = [now, ...(kind === null ? [] : [kind]), scope];
	const list = (operator: "<=" | ">", limit: number) => {
		const rows = store
			.handle()
			.prepare(
				`WITH ranked AS (
					SELECT id, scope, state, ts, kind, body, review_at,
						ROW_NUMBER() OVER (PARTITION BY scope ORDER BY id) - 1 AS pos
					FROM notes
				)
				SELECT scope, pos, ts, kind, body, review_at, COUNT(*) OVER () AS total
				FROM ranked WHERE ${reviewClause(operator)}${kind === null ? "" : " AND kind = ?"}${scopeNarrow([scope])}
				ORDER BY review_at, id LIMIT ?`,
			)
			.all(...args, limit) as unknown as (ReviewRow & { total: number })[];
		return {
			rows: rows.map(({ total: _total, ...row }) => row),
			total: Number(rows[0]?.total ?? 0),
		};
	};
	const due = list("<=", CONSOLE_LIST_LIMIT);
	const next = list(">", 10);
	const result = {
		due: due.rows,
		dueTotal: due.total,
		next: next.rows,
		nextTotal: next.total,
	};
	debug("Review rows read", {
		scope,
		kind,
		due: result.due.length,
		dueTotal: result.dueTotal,
		next: result.next.length,
		total: result.nextTotal,
	});
	return result;
}
// #endregion FUNC_reviewRows
