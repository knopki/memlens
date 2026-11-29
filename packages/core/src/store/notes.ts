/**
 * #region moduleContract
 * @modulecontract
 * @purpose Give each note write one transaction, so the row, the index, the nodes, and the journal change together.
 * @scope The note, amend, move, hide, restore, redact, and review operations of the SQLite store.
 *  NOT: the row helpers, the reads, the imports, the proposals, and the compaction.
 * @invariants One publish call owns one transaction.
 * @invariants The index changes before the content row, because the external-content table needs the old values.
 * @invariants A write that changes a covered slot deletes each node over that slot and over the moved tail.
 * @dependencies USES API: node:sqlite
 * @keywords note, amend, hide, restore, redact, review, fts, journal, slot, supersede
 * #endregion moduleContract
 */

import type { DatabaseSync } from "node:sqlite";
import { debuglog } from "node:util";
import { ulid } from "../domain/ulid.js";
import { MemlensError } from "../types/errors.js";
import type { NoteKind, ScopeKey, Ulid } from "../types/primitives.js";
import { deleteCovering, deleteRange } from "./nodes.js";
import {
	checkedReason,
	checkedScope,
	deleteShifted,
	findDuplicate,
	ftsRowOf,
	ftsSet,
	INSERT_ROW,
	type RawNote,
	requireNote,
	requireRow,
	rowById,
	splitForWrite,
} from "./note-rows.js";
import { noteFromRow } from "./rows.js";
import { ScopeSlots } from "./slot-model.js";
import { insertSlot } from "./slots.js";
import type { Store, Tx } from "./store.js";
import type { Note, WriteResult } from "./types.js";

const debug = debuglog("memlens:notes");

// #region INTERFACE_NoteInput
/**
 * @purpose Name the fields of one new note, so the caller supplies one complete write.
 * @invariants The ts field defaults to the write time. The supersedes field skips the duplicate check.
 */
export interface NoteInput {
	readonly id?: Ulid;
	readonly scope: ScopeKey;
	readonly kind: NoteKind;
	readonly body: string;
	readonly longform?: string | null;
	readonly refs?: readonly string[];
	readonly review_at?: string | null;
	readonly session: string;
	readonly turn: string;
	readonly preset: string;
	readonly ts?: string;
	readonly supersedes?: readonly Ulid[];
}
// #endregion INTERFACE_NoteInput

// #region INTERFACE_AmendInput
/** @purpose Let a caller change selected fields of one note. */
export interface AmendInput {
	readonly id: Ulid;
	readonly body?: string;
	readonly longform?: string | null;
	readonly kind?: NoteKind;
	readonly scope?: ScopeKey;
	readonly ts?: string;
	readonly refs?: readonly string[];
}
// #endregion INTERFACE_AmendInput

// #region FUNC_note
/**
 * @purpose Add one note at its key rank, or name an existing live note as the duplicate.
 * @invariants A duplicate writes no note row and does not tick the clock.
 * @invariants The duplicate check and the insert share one write transaction, so two writers cannot
 *   both pass the check.
 * @invariants Each supersede target exists in the same scope, and each target becomes hidden.
 * @returns The new note, or the duplicate reason.
 */
export function note(store: Store, input: NoteInput): WriteResult<Note> {
	const scope = checkedScope(input.scope);
	const split = splitForWrite(input.body, input.longform ?? null);
	const reviewAt = input.review_at ?? null;
	const supersedes = input.supersedes ?? [];
	return store.publish((tx): WriteResult<Note> => {
		if (supersedes.length > 0) return { ok: true, value: noteTx(tx, input) };
		const duplicate = findDuplicate(
			tx.db,
			scope,
			split.body,
			input.kind,
			split.longform,
			reviewAt,
		);
		if (duplicate === undefined) return { ok: true, value: noteTx(tx, input) };
		debug("Note duplicate", { event: "duplicate", scope, kind: input.kind });
		return { ok: false, reason: "duplicate", value: noteFromRow(duplicate) };
	}).value;
}
// #endregion FUNC_note

// #region FUNC_noteTx
/**
 * @purpose Add a note within the caller transaction.
 * @invariants The caller checks for duplicates before this call.
 */
export function noteTx(tx: Tx, input: NoteInput): Note {
	const scope = checkedScope(input.scope);
	const split = splitForWrite(input.body, input.longform ?? null);
	const reviewAt = input.review_at ?? null;
	const supersedes = input.supersedes ?? [];
	const ts = input.ts ?? new Date().toISOString();
	const id = input.id ?? ulid(Date.now());
	const now = new Date().toISOString();
	if (rowById(tx.db, id) !== undefined)
		throw new MemlensError("Data", "A note id already exists.");
	const pos = insertSlot(tx.db, scope, ts, id);
	const row = insertNoteRow(tx, {
		id,
		scope,
		pos,
		input,
		body: split.body,
		longform: split.longform,
		reviewAt,
		ts,
		now,
	});
	ftsSet(tx.db, row.n, null, ftsRowOf(row));
	deleteShifted(tx.db, scope, pos);
	if (supersedes.length > 0) linkSupersedesTx(tx, id, supersedes);
	tx.journal("note", id, scope);
	debug("Note write", {
		event: "note",
		id,
		scope,
		slot: pos,
		supersedes: supersedes.length,
	});
	return noteFromRow(row);
}
// #endregion FUNC_noteTx

// #region FUNC_insertNoteRow
/** @purpose Write one note row at its slot, and give its stored shape. */
function insertNoteRow(
	tx: Tx,
	data: {
		readonly id: Ulid;
		readonly scope: ScopeKey;
		readonly pos: number;
		readonly input: NoteInput;
		readonly body: string;
		readonly longform: string | null;
		readonly reviewAt: string | null;
		readonly ts: string;
		readonly now: string;
	},
): RawNote {
	const { input } = data;
	tx.db
		.prepare(INSERT_ROW)
		.run(
			data.id,
			data.scope,
			data.pos,
			input.kind,
			data.body,
			data.longform,
			JSON.stringify(input.refs ?? []),
			data.ts,
			data.now,
			data.now,
			data.reviewAt,
			input.session,
			input.turn,
			input.preset,
			tx.version,
			tx.version,
		);
	return requireRow(tx.db, data.id);
}
// #endregion FUNC_insertNoteRow

// #region FUNC_noteCheckedTx
/**
 * @purpose Apply one note write with ordinary duplicate rules inside a caller transaction.
 * @invariants A duplicate writes no note row, so a proposal approval that repeats a live note closes with no record.
 */
export function noteCheckedTx(tx: Tx, input: NoteInput): WriteResult<Note> {
	const scope = checkedScope(input.scope);
	const split = splitForWrite(input.body, input.longform ?? null);
	const duplicate = findDuplicate(
		tx.db,
		scope,
		split.body,
		input.kind,
		split.longform,
		input.review_at ?? null,
	);
	if (duplicate)
		return { ok: false, reason: "duplicate", value: noteFromRow(duplicate) };
	return { ok: true, value: noteTx(tx, input) };
}
// #endregion FUNC_noteCheckedTx

// #region FUNC_linkSupersedesTx
/**
 * @purpose Link the supersede targets of one source within the caller transaction.
 * @invariants A refused target rolls back with the whole caller transaction, so no target hides alone.
 */
export function linkSupersedesTx(
	tx: Tx,
	id: string,
	targets: readonly string[],
): void {
	const source = requireRow(tx.db, id);
	const now = new Date().toISOString();
	for (const target of targets) {
		const row = requireRow(tx.db, target);
		if (row.scope !== source.scope)
			throw new MemlensError(
				"CrossScopeSupersede",
				"A supersede target belongs to another scope.",
			);
		if (row.cleared === 1)
			throw new MemlensError("Data", "A cleared note cannot change.");
		if (row.superseded_by !== null) continue;
		ftsSet(tx.db, row.n, ftsRowOf(row), null);
		tx.db
			.prepare(
				"UPDATE notes SET state = 'hidden', superseded_by = ?, v = ?, modified_at = ? WHERE id = ?",
			)
			.run(id, tx.version, now, target);
		deleteCovering(tx.db, row.scope, row.pos);
		tx.journal("supersede", target, row.scope);
	}
	tx.journal("supersede", id, source.scope);
}
// #endregion FUNC_linkSupersedesTx

// #region FUNC_amend
/** @purpose Let a caller correct one note. */
export function amend(store: Store, input: AmendInput): Note {
	return store.publish((tx) => amendTx(tx, input)).value;
}
// #endregion FUNC_amend

// #region FUNC_amendTx
/** @purpose Amend a note within the caller transaction. */
export function amendTx(tx: Tx, input: AmendInput): Note {
	const old = requireRow(tx.db, input.id);
	if (old.cleared === 1)
		throw new MemlensError("Data", "A cleared note cannot change.");
	const now = new Date().toISOString();
	const scope: ScopeKey =
		input.scope === undefined ? old.scope : checkedScope(input.scope);
	const parsedTs = input.ts === undefined ? undefined : Date.parse(input.ts);
	if (parsedTs !== undefined && Number.isNaN(parsedTs))
		throw new MemlensError("Data", "The time must be an ISO 8601 time.");
	const ts =
		parsedTs === undefined || parsedTs === Date.parse(old.ts)
			? old.ts
			: new Date(parsedTs).toISOString();
	const refs = input.refs === undefined ? old.refs : JSON.stringify(input.refs);
	const explicitLongform = Object.hasOwn(input, "longform")
		? (input.longform ?? null)
		: old.longform;
	const split =
		input.body === undefined
			? null
			: splitForWrite(input.body, explicitLongform);
	const body = split === null ? old.body : split.body;
	const longform = split === null ? explicitLongform : split.longform;
	const kind = input.kind ?? old.kind;
	const moved = scope !== old.scope;
	const retimed = ts !== old.ts;
	ftsSet(tx.db, old.n, ftsRowOf(old), {
		body,
		longform,
		state: old.state,
		cleared: old.cleared,
	});
	let pos = old.pos;
	if (
		moved ||
		(retimed && ScopeSlots.read(tx.db, scope).rekey(old.id, ts) !== null)
	) {
		pos = insertSlot(tx.db, scope, ts, old.id);
		deleteCovering(tx.db, old.scope, old.pos);
		deleteShifted(tx.db, scope, pos);
	} else {
		deleteCovering(tx.db, old.scope, old.pos);
	}
	tx.db
		.prepare(
			"UPDATE notes SET scope = ?, pos = ?, kind = ?, body = ?, longform = ?, refs = ?, ts = ?, v = ?, v_content = ?, modified_at = ? WHERE id = ?",
		)
		.run(
			scope,
			pos,
			kind,
			body,
			longform,
			refs,
			ts,
			tx.version,
			tx.version,
			now,
			old.id,
		);
	tx.journal("amend", old.id, scope);
	debug("Note amend", {
		event: "amend",
		id: old.id,
		scope,
		moved,
		retimed,
	});
	return requireNote(tx.db, old.id);
}
// #endregion FUNC_amendTx

// #region FUNC_amendWithSupersedes
/**
 * @purpose Amend one note and hide its supersede targets as one publication, so a refused target
 *   leaves the note unchanged.
 * @invariants The note changes before its targets link, so a note that moves takes targets of the
 *   destination scope.
 */
export function amendWithSupersedes(
	store: Store,
	input: AmendInput,
	targets: readonly string[],
): Note {
	return store.publish((tx) => {
		const changed = amendTx(tx, input);
		if (targets.length > 0) linkSupersedesTx(tx, input.id, targets);
		return changed;
	}).value;
}
// #endregion FUNC_amendWithSupersedes

// #region FUNC_move
/**
 * @purpose Move the notes of one scope together, so a bulk correction needs one transaction.
 * @invariants A cleared row stays at its source address. Every other state keeps its content and identity.
 * @invariants Each moved row takes the transaction version and one journal entry with op move.
 * @invariants Equal scopes and an empty source change no row. A dry run reads one snapshot only.
 * @invariants The destination slots equal the slots of one insert per row in key order. The write
 *   shifts the destination tail in one pass.
 * @returns The moved count and the original positions of the cleared rows.
 */
export function move(
	store: Store,
	source: ScopeKey,
	destination: ScopeKey,
	options: { readonly dryRun?: boolean } = {},
): { readonly moved: number; readonly skipped: readonly number[] } {
	const src = checkedScope(source);
	const dst = checkedScope(destination);
	if (src === dst) return { moved: 0, skipped: [] };
	const run = (db: DatabaseSync, tx?: Tx) => {
		const rows = db
			.prepare(
				"SELECT id, ts, pos, cleared FROM notes WHERE scope = ? ORDER BY ts, id",
			)
			.all(src);
		const skipped: number[] = [];
		const moving: { id: string; ts: string; from: number }[] = [];
		for (const row of rows) {
			if (Number(row.cleared) === 1) skipped.push(Number(row.pos));
			else
				moving.push({
					id: String(row.id),
					ts: String(row.ts),
					from: Number(row.pos),
				});
		}
		if (tx !== undefined && moving.length > 0)
			writeMove(db, tx, src, dst, moving);
		debug("Scope move", {
			event: "move",
			source: src,
			destination: dst,
			moved: moving.length,
			skipped: skipped.length,
			dryRun: tx === undefined,
		});
		return { moved: moving.length, skipped };
	};
	return options.dryRun === true
		? store.read((db) => run(db))
		: store.publish((tx) => run(tx.db, tx)).value;
}
// #endregion FUNC_move

// #region FUNC_writeMove
/**
 * @purpose Give each moved row its destination slot from one replay of the slot model, so the
 *  write holds no tail shift per row.
 * @requires The list holds each moved row in key order, and at least one row.
 * @invariants The replay gives each slot that one insert per row gives.
 * @invariants The vacate statements free each shifted destination slot before the first write, so
 *  no pair of slots clashes.
 * @invariants One range delete covers each destination slot that the move changed.
 */
function writeMove(
	db: DatabaseSync,
	tx: Tx,
	src: ScopeKey,
	dst: ScopeKey,
	moving: readonly {
		readonly id: string;
		readonly ts: string;
		readonly from: number;
	}[],
): void {
	const model = ScopeSlots.read(db, dst);
	const placed = moving.map((row) => ({
		...row,
		pos: model.openSlot(row.ts, row.id),
	}));
	const shifted = model.shifted();
	const vacate = db.prepare("UPDATE notes SET pos = -pos - 1 WHERE id = ?");
	const movePos = db.prepare("UPDATE notes SET pos = ? WHERE id = ?");
	const write = db.prepare(
		"UPDATE notes SET scope = ?, pos = ?, modified_at = ?, v = ?, v_content = ? WHERE id = ?",
	);
	const now = new Date().toISOString();
	for (const shift of shifted) vacate.run(shift.id);
	for (const row of placed) {
		deleteCovering(db, src, row.from);
		write.run(dst, row.pos, now, tx.version, tx.version, row.id);
		tx.journal("move", row.id, dst);
	}
	for (const shift of shifted) movePos.run(shift.pos, shift.id);
	const from = placed.reduce((low, row) => Math.min(low, row.pos), Infinity);
	deleteRange(db, dst, from, model.maxPos() + 1);
}
// #endregion FUNC_writeMove

// #region FUNC_hide
/**
 * @purpose Remove the note from the view, and keep the row as a lifecycle record.
 * @invariants A deleted or cleared row refuses the hide. The index row leaves before the state changes.
 * @returns The hidden note.
 */
export function hide(store: Store, id: Ulid, reason?: string): Note {
	return store.publish((tx) => hideTx(tx, { id, reason })).value;
}
// #endregion FUNC_hide

// #region FUNC_hideTx
/** @purpose Hide a note within the caller transaction. */
export function hideTx(
	tx: Tx,
	input: { id: Ulid; reason?: string | undefined },
): Note {
	const { id, reason } = input;
	const checked = checkedReason(reason);
	const old = requireRow(tx.db, id);
	if (old.state === "deleted" || old.cleared === 1)
		throw new MemlensError("Data", "A deleted note cannot hide.");
	const now = new Date().toISOString();
	ftsSet(tx.db, old.n, ftsRowOf(old), null);
	tx.db
		.prepare(
			"UPDATE notes SET state = 'hidden', v = ?, modified_at = ? WHERE id = ?",
		)
		.run(tx.version, now, id);
	deleteCovering(tx.db, old.scope, old.pos);
	tx.journal("hide", id, old.scope, checked);
	debug("Note hide", {
		event: "hide",
		id,
		scope: old.scope,
		hasReason: checked !== undefined,
	});
	return requireNote(tx.db, id);
}
// #endregion FUNC_hideTx

// #region FUNC_restore
/**
 * @purpose Let an operator undo a hide without a new note.
 * @invariants Only a hidden row restores. The slot and the content stay fixed.
 */
export function restore(store: Store, id: Ulid, reason?: string): Note {
	return store.publish((tx) => {
		const checked = checkedReason(reason);
		const old = requireRow(tx.db, id);
		if (old.state !== "hidden" || old.cleared === 1)
			throw new MemlensError(
				"Data",
				"A note that is not hidden cannot restore.",
			);
		const now = new Date().toISOString();
		ftsSet(tx.db, old.n, null, { ...old, state: "live" });
		tx.db
			.prepare(
				"UPDATE notes SET state = 'live', v = ?, modified_at = ? WHERE id = ?",
			)
			.run(tx.version, now, id);
		deleteCovering(tx.db, old.scope, old.pos);
		tx.journal("restore", id, old.scope, checked);
		debug("Note restore", {
			event: "restore",
			id,
			scope: old.scope,
			slot: old.pos,
			hasReason: checked !== undefined,
		});
		return requireNote(tx.db, id);
	}).value;
}
// #endregion FUNC_restore

// #region FUNC_redact
/**
 * @purpose Clear the content of one note.
 * @invariants The transaction clears the row, the index row, the covering nodes, and the proposals of the target.
 * @invariants The call truncates the write-ahead log after the commit.
 * @returns The cleared note.
 */
export function redact(store: Store, id: Ulid, reason: string): Note {
	const cleared = store.publish((tx) => redactTx(tx, { id, reason }));
	store.truncate();
	return cleared.value;
}
// #endregion FUNC_redact

// #region FUNC_redactTx
/**
 * @purpose Redact one note within the caller transaction.
 * @invariants The caller owns the transaction, so the row, the index, the nodes, and the
 *   proposals change together with the work of the caller.
 */
function redactTx(tx: Tx, input: { id: Ulid; reason: string }): Note {
	const { id, reason } = input;
	const checked = checkedReason(reason);
	const old = requireRow(tx.db, id);
	const now = new Date().toISOString();
	ftsSet(tx.db, old.n, ftsRowOf(old), null);
	tx.db
		.prepare(
			"UPDATE notes SET state = 'deleted', cleared = 1, body = '', longform = NULL, v = ?, modified_at = ? WHERE id = ?",
		)
		.run(tx.version, now, id);
	deleteCovering(tx.db, old.scope, old.pos);
	tx.db.prepare("DELETE FROM proposals WHERE target = ?").run(id);
	tx.journal("redact", id, old.scope, checked);
	debug("Note redact", { event: "redact", id, scope: old.scope });
	return requireNote(tx.db, id);
}
// #endregion FUNC_redactTx

// #region FUNC_scopeAction
/**
 * @purpose Redact or hide each note of one scope in one transaction, so a scope-wide delete
 *   never stops halfway and never answers a partial change.
 * @invariants One publish applies the whole set, so a failure changes no row of the scope.
 * @invariants A redact skips each deleted row. A hide touches live rows only, so a hidden or
 *   cleared row keeps its state.
 * @invariants A redact runs one truncating checkpoint after the publish. A hide runs none, and
 *   a busy or failed checkpoint is a state.
 * @returns The count of the changed rows.
 */
export function scopeAction(
	store: Store,
	scope: ScopeKey,
	action: "redact" | "hide",
	reason: string,
): number {
	const key = checkedScope(scope);
	const changed = store.publish((tx) => {
		const ids = tx.db
			.prepare(
				action === "redact"
					? "SELECT id FROM notes WHERE scope = ? AND state != 'deleted' ORDER BY pos"
					: "SELECT id FROM notes WHERE scope = ? AND state = 'live' ORDER BY pos",
			)
			.all(key)
			.map((item) => String(item.id));
		for (const id of ids) {
			if (action === "redact") redactTx(tx, { id, reason });
			else hideTx(tx, { id, reason });
		}
		return ids.length;
	}).value;
	if (action === "redact") store.truncate();
	debug("Scope action", { event: "scope-action", action, scope: key, changed });
	return changed;
}
// #endregion FUNC_scopeAction

// #region FUNC_review
/**
 * @purpose Record one review of a note, and set the next review time.
 * @invariants The write changes no content, no modified_at, and no node row.
 * @returns The reviewed note.
 */
export function review(store: Store, id: Ulid, reviewAt: string | null): Note {
	return store.publish((tx) => reviewTx(tx, { id, reviewAt })).value;
}
// #endregion FUNC_review

// #region FUNC_reviewTx
/** @purpose Review a note within the caller transaction. */
export function reviewTx(
	tx: Tx,
	input: { id: Ulid; reviewAt: string | null },
): Note {
	const { id, reviewAt } = input;
	const old = requireRow(tx.db, id);
	const now = new Date().toISOString();
	tx.db
		.prepare(
			"UPDATE notes SET review_at = ?, reviewed_at = ?, v = ?, v_review = ? WHERE id = ?",
		)
		.run(reviewAt, now, tx.version, tx.version, id);
	tx.journal("review", id, old.scope);
	debug("Note review", { event: "review", id, scope: old.scope });
	return requireNote(tx.db, id);
}
// #endregion FUNC_reviewTx
