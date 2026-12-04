/**
 * #region moduleContract
 * @modulecontract
 * @purpose Read and change the stored note row, so each note write keeps the row and the index in step.
 * @scope The note row: its shape, the values of a new row, its read by id, and its slot.
 *  The search index row of one note. The checks of one write: the duplicate, the scope key, the
 *  reason, and the body.
 *  NOT: the operations, the transactions, the journal, and the nodes.
 * @invariants The slot of a note is the count of the rows of its scope with a smaller id.
 * @keywords note, row, slot, fts, index, refs, duplicate, body
 * #endregion moduleContract
 */

import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { debuglog } from "node:util";
import { normalizeBody, splitBody } from "../domain/note-body.js";
import { normalizeScopeKey, validateScopeKey } from "../domain/scope.js";
import { MemlensError } from "../types/errors.js";
import type { NoteKind, ScopeKey, Uuid } from "../types/primitives.js";
import {
	NOTE_COLUMN_LIST,
	NOTE_COLUMNS,
	type NoteColumn,
	noteFromRow,
} from "./rows.js";
import type { Note, NoteState } from "./types.js";

const debug = debuglog("memlens:notes");

/**
 * The columns of one note row, in the shape of the table.
 * A type alias and not an interface, so that a row also reads as Record<string, unknown>.
 */
export type RawNote = {
	readonly n: number;
	readonly id: string;
	readonly scope: ScopeKey;
	readonly state: NoteState;
	readonly cleared: number;
	readonly kind: NoteKind;
	readonly body: string;
	readonly longform: string | null;
	readonly refs: string;
	readonly superseded_by: string | null;
	readonly ts: string;
	readonly created_at: string;
	readonly modified_at: string;
	readonly review_at: string | null;
	readonly reviewed_at: string | null;
	readonly session: string;
	readonly turn: string;
	readonly preset: string;
	readonly v: string;
	readonly v_content: string;
	readonly v_review: string | null;
};

/** The fields of the index row, with the lifecycle flags that guard a delete. */
export interface FtsRow {
	readonly body: string;
	readonly longform: string | null;
	readonly state: NoteState;
	readonly cleared: number;
}

const COLUMNS = `n, ${NOTE_COLUMNS}`;

const SELECT_ROW = `SELECT ${COLUMNS} FROM notes WHERE id = ?`;

const SELECT_DUPLICATE = `SELECT ${COLUMNS} FROM notes WHERE scope = ? AND body = ? AND state = 'live' AND kind = ? AND longform IS ? AND review_at IS ? LIMIT 1`;

/** The field values of one new note row, in the names of the note domain. */
export interface NewRowCells {
	readonly id: Uuid;
	readonly scope: ScopeKey;
	readonly kind: NoteKind;
	readonly body: string;
	readonly longform: string | null;
	readonly refs: readonly string[];
	readonly ts: string;
	readonly createdAt: string;
	readonly modifiedAt: string;
	readonly reviewAt: string | null;
	readonly session: string;
	readonly turn: string;
	readonly preset: string;
	readonly v: string;
	readonly vContent: string;
}

/**
 * The bind value of each note column of one new note row.
 * A column that joins the note list without a rule here fails the build.
 */
const NEW_CELL_OF: Record<NoteColumn, (row: NewRowCells) => SQLInputValue> = {
	id: (row) => row.id,
	scope: (row) => row.scope,
	state: () => "live",
	cleared: () => 0,
	kind: (row) => row.kind,
	body: (row) => row.body,
	longform: (row) => row.longform,
	refs: (row) => JSON.stringify(row.refs),
	superseded_by: () => null,
	ts: (row) => row.ts,
	created_at: (row) => row.createdAt,
	modified_at: (row) => row.modifiedAt,
	review_at: (row) => row.reviewAt,
	reviewed_at: () => null,
	session: (row) => row.session,
	turn: (row) => row.turn,
	preset: (row) => row.preset,
	v: (row) => row.v,
	v_content: (row) => row.vContent,
	v_review: () => null,
};

/** Give the bind values of one new note row, in the order of the note column list. */
export function newRowValues(row: NewRowCells): SQLInputValue[] {
	return NOTE_COLUMN_LIST.map((column) => NEW_CELL_OF[column](row));
}

// #region FUNC_ftsSet
/**
 * @purpose Keep the external-content index in step with the old and the new values of one row.
 * @invariants The delete uses the old values, because the index cannot read a changed content row.
 * @invariants The guard takes the old lifecycle flags, because a never-indexed row cannot lose an index row.
 */
export function ftsSet(
	db: DatabaseSync,
	n: number,
	oldRow: FtsRow | null,
	newRow: FtsRow | null,
): void {
	if (oldRow !== null && oldRow.state === "live" && oldRow.cleared === 0) {
		db.prepare(
			"INSERT INTO fts(fts, rowid, body, longform) VALUES ('delete', ?, ?, ?)",
		).run(n, oldRow.body, oldRow.longform ?? "");
		debug("Index delete", { event: "fts_delete", row: n });
	}
	if (newRow !== null && newRow.state === "live" && newRow.cleared === 0) {
		db.prepare("INSERT INTO fts(rowid, body, longform) VALUES (?, ?, ?)").run(
			n,
			newRow.body,
			newRow.longform,
		);
		debug("Index insert", { event: "fts_insert", row: n });
	}
}
// #endregion FUNC_ftsSet

// #region FUNC_rankOf
/**
 * @purpose Give the slot of one note row: the count of the rows of its scope with a smaller id.
 * @invariants A hidden or deleted row counts, so the slot of a live note never falls below it.
 */
export function rankOf(db: DatabaseSync, scope: ScopeKey, id: string): number {
	const row = db
		.prepare("SELECT COUNT(*) AS rank FROM notes WHERE scope = ? AND id < ?")
		.get(scope, id);
	return Number(row?.rank ?? 0);
}
// #endregion FUNC_rankOf

// #region FUNC_rowById
/** @purpose Read one row by its id, or undefined when the store holds no such row. */
export function rowById(db: DatabaseSync, id: string): RawNote | undefined {
	const row = db.prepare(SELECT_ROW).get(id);
	return row === undefined ? undefined : (row as unknown as RawNote);
}
// #endregion FUNC_rowById

// #region FUNC_requireRow
/** @purpose Read one row by its id, or refuse the write when the row is absent. */
export function requireRow(db: DatabaseSync, id: string): RawNote {
	const row = rowById(db, id);
	if (row === undefined)
		throw new MemlensError("Data", "A local target does not exist.");
	return row;
}
// #endregion FUNC_requireRow

// #region FUNC_requireNote
/** @purpose Read one note by its id, or refuse the call when the row is absent. */
export function requireNote(db: DatabaseSync, id: string): Note {
	const row = requireRow(db, id);
	return noteFromRow(row, rankOf(db, row.scope, row.id));
}
// #endregion FUNC_requireNote

// #region FUNC_ftsRowOf
/** @purpose Name the index values of one stored note row. */
export function ftsRowOf(row: RawNote): FtsRow {
	return {
		body: row.body,
		longform: row.longform,
		state: row.state,
		cleared: row.cleared,
	};
}
// #endregion FUNC_ftsRowOf

// #region FUNC_findDuplicate
/** @purpose Give the live note with the same comparison fields, so a caller can answer with it. */
export function findDuplicate(
	db: DatabaseSync,
	scope: ScopeKey,
	body: string,
	kind: NoteKind,
	longform: string | null,
	reviewAt: string | null,
): RawNote | undefined {
	return db
		.prepare(SELECT_DUPLICATE)
		.get(scope, body, kind, longform, reviewAt) as RawNote | undefined;
}
// #endregion FUNC_findDuplicate

// #region FUNC_checkedScope
/** @purpose Normalize one scope key, or refuse the write when the key is not valid. */
export function checkedScope(raw: string): ScopeKey {
	const scope = normalizeScopeKey(raw);
	if (!validateScopeKey(scope))
		throw new MemlensError("Data", "The scope key is not valid.");
	return scope;
}
// #endregion FUNC_checkedScope

// #region FUNC_splitForWrite
/** @purpose Reject an empty body, normalize its text, and move its overflow into the longform. */
export function splitForWrite(
	raw: string,
	existing: string | null,
): {
	body: string;
	longform: string | null;
} {
	const body = normalizeBody(raw);
	if (!body) throw new MemlensError("Usage", "The note body is empty.");
	return splitBody(body, existing);
}
// #endregion FUNC_splitForWrite

// #region FUNC_checkedReason
/** @purpose Keep a journal reason within its limit, or refuse the write. */
export function checkedReason(reason: string | undefined): string | undefined {
	if (reason === undefined) return undefined;
	if (reason.length > 200)
		throw new MemlensError("Data", "The reason exceeds 200 characters.");
	return reason;
}
// #endregion FUNC_checkedReason
