/**
 * #region moduleContract
 * @modulecontract
 * @purpose Build one row shape from one SQLite row, so each read of a note or a node agrees.
 * @scope The shape of one stored row: the note row with its columns, its slot expression, and its
 *  refs text, and the node row.
 *  NOT: the queries, the validity keys, or the store.
 * @invariants A cleared value of 0 gives false. A missing column gives null. The refs field is JSON text.
 * @invariants Each read computes the slot of a row, and the caller gives it.
 * @keywords row, note, node, map, refs, null
 * #endregion moduleContract
 */

import type { NoteKind, ScopeKey, Uuid } from "../types/primitives.js";
import type { Node, Note, NoteState } from "./types.js";

/**
 * The columns of one note row, in the order of the note shape.
 * Each list of note columns in the store SQL comes from this tuple.
 * The slot is no column of the table, so the tuple excludes it.
 */
export const NOTE_COLUMN_LIST = [
	"id",
	"scope",
	"state",
	"cleared",
	"kind",
	"body",
	"longform",
	"refs",
	"superseded_by",
	"ts",
	"created_at",
	"modified_at",
	"review_at",
	"reviewed_at",
	"session",
	"turn",
	"preset",
	"v",
	"v_content",
	"v_review",
] as const;

/** One column of the notes table. */
export type NoteColumn = (typeof NOTE_COLUMN_LIST)[number];

/** The note columns as one select list. */
export const NOTE_COLUMNS = NOTE_COLUMN_LIST.join(", ");

/** The insert statement of one note row: one parameter per column of the list. */
export const INSERT_NOTE = `INSERT INTO notes (${NOTE_COLUMN_LIST.join(", ")}) VALUES (${NOTE_COLUMN_LIST.map(() => "?").join(", ")})`;

// #region FUNC_slotOf
/**
 * @purpose Give the SQL text of the slot of one note row.
 * @invariants The slot is the count of the note rows of the scope that hold a smaller id.
 * @invariants The caller gives the alias of the row, so a point read and a point read in a scan agree.
 */
export function slotOf(alias: string): string {
	return `(SELECT COUNT(*) FROM notes m WHERE m.scope = ${alias}.scope AND m.id < ${alias}.id)`;
}
// #endregion FUNC_slotOf

/**
 * The note columns of one bulk read of a scope, with the rank of each row in the scope order.
 * A bulk read uses one window, so the read of a scope costs one scan.
 */
export const RANKED_NOTE_COLUMNS = `${NOTE_COLUMNS}, ROW_NUMBER() OVER (PARTITION BY scope ORDER BY id) - 1 AS pos`;

// #region FUNC_noteFieldsFromRow
/**
 * @purpose Build the fields of one note in one place, so each read gives the same note shape.
 */
export function noteFieldsFromRow(
	row: Record<string, unknown>,
): Omit<Note, "pos"> {
	return {
		id: String(row.id) as Uuid,
		scope: String(row.scope) as ScopeKey,
		state: String(row.state) as NoteState,
		cleared: Number(row.cleared) !== 0,
		kind: String(row.kind) as NoteKind,
		body: String(row.body),
		longform: nullable(row.longform),
		refs: parseRefs(row.refs),
		superseded_by: nullable(row.superseded_by) as Uuid | null,
		ts: String(row.ts),
		created_at: String(row.created_at),
		modified_at: String(row.modified_at),
		review_at: nullable(row.review_at),
		reviewed_at: nullable(row.reviewed_at),
		session: String(row.session),
		turn: String(row.turn),
		preset: String(row.preset),
		v: String(row.v),
		v_content: String(row.v_content),
		v_review: nullable(row.v_review),
	};
}
// #endregion FUNC_noteFieldsFromRow

// #region FUNC_noteFromRow
/**
 * @purpose Build one note with the slot that the caller computed.
 */
export function noteFromRow(row: Record<string, unknown>, pos: number): Note {
	return { ...noteFieldsFromRow(row), pos };
}
// #endregion FUNC_noteFromRow

// #region FUNC_nodeFromRow
/**
 * @purpose Build one node in one place, so the slice reads one node shape.
 */
export function nodeFromRow(row: Record<string, unknown>): Node {
	return {
		scope: String(row.scope) as ScopeKey,
		level: Number(row.level),
		start: Number(row.start),
		summary: String(row.summary),
		ts_from: String(row.ts_from),
		ts_to: String(row.ts_to),
		built_v: String(row.built_v),
		a_key: nullable(row.a_key),
		b_key: nullable(row.b_key),
	};
}
// #endregion FUNC_nodeFromRow

// #region FUNC_nullable
/** @purpose Read one nullable text column, so an absent cell gives null. */
export function nullable(value: unknown): string | null {
	return value === null || value === undefined ? null : String(value);
}
// #endregion FUNC_nullable

// #region FUNC_parseRefs
/** @purpose Read the JSON refs value of one row, so a damaged value never fails a read. */
export function parseRefs(text: unknown): readonly string[] {
	if (typeof text !== "string" || text === "") return [];
	try {
		const value: unknown = JSON.parse(text);
		if (!Array.isArray(value)) return [];
		return value.filter((item): item is string => typeof item === "string");
	} catch {
		return [];
	}
}
// #endregion FUNC_parseRefs
