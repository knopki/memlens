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
/**
 * @purpose Read due notes and the next review dates without documents or summary rows.
 * @invariants The due list keeps at most CONSOLE_LIST_LIMIT rows. Each total counts every row of
 * its list before the cap.
 */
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
	const where =
		"scope = ? AND state = 'live' AND review_at IS NOT NULL" +
		(kind ? " AND kind = ?" : "");
	const args = kind ? [scope, kind, now] : [scope, now];
	const list = (operator: string, limit: string): readonly ReviewRow[] =>
		store
			.handle()
			.prepare(
				`SELECT scope, pos, ts, kind, body, review_at FROM notes WHERE ${where} AND review_at ${operator} ? ORDER BY review_at, pos ${limit}`,
			)
			.all(...args) as unknown as ReviewRow[];
	const count = (operator: string): number =>
		Number(
			store
				.handle()
				.prepare(
					`SELECT COUNT(*) AS total FROM notes WHERE ${where} AND review_at ${operator} ?`,
				)
				.get(...args)?.total ?? 0,
		);
	const result = {
		due: list("<=", `LIMIT ${CONSOLE_LIST_LIMIT}`),
		dueTotal: count("<="),
		next: list(">", "LIMIT 10"),
		nextTotal: count(">"),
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
