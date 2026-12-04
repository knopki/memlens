/**
 * #region moduleContract
 * @modulecontract
 * @purpose Move the complete note state between two stores and join the copies without a lost update.
 * @scope The portable line list, the import plan, and the one-transaction write of the planned rows.
 *  NOT: the transfer text and the field parsers, and the merge channels.
 * @invariants A dry run replays the same plan phase in one read, and writes nothing.
 * @invariants The import writes one publish transaction, so a failure leaves no partial copy.
 * @invariants The plan phase reads each local row before the first note write, so no merge sees
 *  another write of this import.
 * @invariants A tombstone travels with no content. A cleared row holds no content after the merge,
 *  and no proposal payload targets it.
 * @invariants A new row is one plain insert. Each row stands by its `id`, and the import assigns no slot.
 * @keywords transfer, jsonl, export, import, merge, row, id, plan, index
 * #endregion moduleContract
 */

import type { DatabaseSync, SQLInputValue, StatementSync } from "node:sqlite";
import { debuglog } from "node:util";
import { validateScopeKey } from "../domain/scope.js";
import { MemlensError } from "../types/errors.js";
import type { ScopeKey } from "../types/primitives.js";
import { deleteCovering, deleteFromRank } from "./nodes.js";
import { rankOf } from "./note-rows.js";
import {
	INSERT_NOTE,
	NOTE_COLUMN_LIST,
	type NoteColumn,
	noteFieldsFromRow,
} from "./rows.js";
import { setMeta } from "./schema.js";
import type { Store } from "./store.js";
import {
	FORMAT,
	type LocalRow,
	type ParsedRow,
	parseTransfer,
	type Row,
	refsOfRow,
	rowLine,
} from "./transfer-format.js";
import { type Decision, foldClock, mergeRow } from "./transfer-merge.js";

const debug = debuglog("memlens:transfer");

/** The SQL value of one note column. */
type Cell = (row: Row) => SQLInputValue;

/**
 * The SQL value of each note column.
 * A column that joins the note list without a rule here fails the build.
 */
const CELL_OF: Record<NoteColumn, Cell> = {
	id: (row) => row.id,
	scope: (row) => row.scope,
	state: (row) => row.state,
	cleared: (row) => (row.cleared ? 1 : 0),
	kind: (row) => row.kind,
	body: (row) => row.body,
	longform: (row) => row.longform,
	refs: (row) => JSON.stringify(row.refs),
	superseded_by: (row) => row.superseded_by,
	ts: (row) => row.ts,
	created_at: (row) => row.created_at,
	modified_at: (row) => row.modified_at,
	review_at: (row) => row.review_at,
	reviewed_at: (row) => row.reviewed_at,
	session: (row) => row.session,
	turn: (row) => row.turn,
	preset: (row) => row.preset,
	v: (row) => row.v,
	v_content: (row) => row.v_content,
	v_review: (row) => row.v_review,
};

/** The columns of the update statement: each column except the id key. */
const SET_COLUMNS: readonly NoteColumn[] = NOTE_COLUMN_LIST.filter(
	(column) => column !== "id",
);

/** Give the bind values of one note row, in the order of one column list. */
function cellsOf(row: Row, columns: readonly NoteColumn[]): SQLInputValue[] {
	return columns.map((column) => CELL_OF[column](row));
}

/** The options of one import. */
export interface ImportOptions {
	/** Report each decision and write nothing. */
	readonly dryRun?: boolean;

	/** Replace each incoming non-catalog scope with this key. */
	readonly as?: ScopeKey;
}

/** The counts of one import. */
export interface ImportResult {
	/** The count of new note rows. */
	readonly applied: number;

	/** The count of local note rows that changed. */
	readonly merged: number;

	/** The count of content or review channels where the local value won. */
	readonly keptLocal: number;

	/** The count of content or review channels where the local value lost. */
	readonly lost: number;

	/** True when a cleared flag latched during this import. */
	readonly clearedApplied: boolean;
}

/** The reads and the journal writer of one plan phase. */
interface PlanPhase {
	readonly db: DatabaseSync;
	journal(
		op: string,
		target: string | null,
		scope: string | null,
		reason?: string,
	): void;
}

/** The statements of one import publish. */
interface Statements {
	select: StatementSync;
	insert: StatementSync;
	update: StatementSync;
	rowid: StatementSync;
	ftsDelete: StatementSync;
	ftsInsert: StatementSync;
	proposals: StatementSync;
}

/** The mutable counts of one import. */
type MutableResult = {
	applied: number;
	merged: number;
	keptLocal: number;
	lost: number;
	clearedApplied: boolean;
};

/** One changed note row. */
interface PlannedMerge {
	readonly local: LocalRow;
	readonly merged: Row;
}

/** The write plan of one import. */
interface Plan {
	/** Each absent note row. */
	readonly inserts: Row[];

	/** Each changed note row. */
	readonly merges: PlannedMerge[];

	/** Each note whose proposals must go with this publish. */
	readonly unproposed: Set<string>;

	/** The smallest id that one write changed, per scope. */
	readonly changed: Map<ScopeKey, string>;

	/** The counts of the import. */
	readonly result: MutableResult;
}

// #region FUNC_exportLines
/**
 * @purpose Give one portable text that carries the complete note state of a store or of one scope.
 * @invariants Line one is the header. Each later line holds one note.
 * @invariants The lines hold the note rows by `(scope, id)`.
 * @invariants A deleted or cleared note travels as a tombstone with no content.
 * @ensures An import reproduces each note field of a full row.
 */
export function exportLines(
	store: Store,
	scope: ScopeKey | null = null,
): string[] {
	const snapshot = store.read((db) => {
		const clock = db
			.prepare("SELECT value FROM meta WHERE key = 'clock'")
			.get();
		const identity = db
			.prepare("SELECT value FROM meta WHERE key = 'store_id'")
			.get();
		const rows =
			scope === null
				? db.prepare("SELECT * FROM notes ORDER BY scope, id").all()
				: db
						.prepare("SELECT * FROM notes WHERE scope = ? ORDER BY id")
						.all(scope);
		return {
			clock: clock === undefined ? "" : String(clock.value),
			store: identity === undefined ? "" : String(identity.value),
			rows,
		};
	});
	const header = JSON.stringify({
		format: FORMAT,
		store: snapshot.store,
		version: snapshot.clock,
	});
	const notes = snapshot.rows.map(rowLine);
	debug("Export complete", { event: "export", rows: notes.length });
	return [header, ...notes];
}
// #endregion FUNC_exportLines

// #region FUNC_importLines
/**
 * @purpose Join one transfer file into the note rows of a store with the five merge channels.
 * @invariants The call validates the complete file before the first write.
 * @invariants The option as must hold one valid scope key, or the call writes nothing.
 * @invariants The stored clock reaches one millisecond above the greatest time that the file ids embed.
 * @requires The store is open and trusts the file creator.
 * @ensures A repeated import of one file reports no applied and no merged row.
 */
export function importLines(
	store: Store,
	lines: string[],
	opts: ImportOptions = {},
): ImportResult {
	const file = parseTransfer(lines);
	if (opts.as !== undefined) {
		if (!validateScopeKey(opts.as))
			throw new MemlensError("Data", "The scope key is not valid.");
		for (const item of file.rows)
			if (!item.row.scope.startsWith("__catalog__:")) item.row.scope = opts.as;
	}
	const dryRun = opts.dryRun === true;
	const clock = foldClock(
		store.meta("clock") ?? "",
		file.versions,
		file.rows.map((item) => item.row.id),
		store.meta("store_id") ?? "",
	);
	debug("Import start", {
		event: "import",
		rows: file.rows.length,
		dryRun,
	});
	if (dryRun) {
		const counted = planImport(store, file.rows);
		debug("Import complete", { event: "import_done", dryRun: true });
		return counted;
	}
	const result = applyRows(store, file.rows, clock);
	debug("Import complete", {
		event: "import_done",
		applied: result.applied,
		merged: result.merged,
		keptLocal: result.keptLocal,
		lost: result.lost,
		cleared: result.clearedApplied,
	});
	return result;
}
// #endregion FUNC_importLines

// #region FUNC_planImport
/** @purpose Replay one import in one read, and report the counts of a real import with no write. */
function planImport(store: Store, rows: readonly ParsedRow[]): ImportResult {
	return store.read(
		(db) =>
			planRows({ db, journal: () => undefined }, statementsOf(db), rows).result,
	);
}
// #endregion FUNC_planImport

// #region FUNC_applyRows
/**
 * @purpose Write the merged note rows in one publish transaction.
 * @requires The plan reads each local row before the first write.
 */
function applyRows(
	store: Store,
	rows: readonly ParsedRow[],
	clock: string,
): ImportResult {
	return store.publish((tx) => {
		const sql = statementsOf(tx.db);
		if (clock !== "") setMeta(tx.db, "clock", clock);
		const plan = planRows(tx, sql, rows);
		applyPlan(tx.db, sql, plan);
		return plan.result;
	}).value;
}
// #endregion FUNC_applyRows

// #region FUNC_planRows
/**
 * @purpose Replay each row of one import against the local rows, and queue each note write.
 * @invariants An absent row takes no slot. A present row takes the value of the merge channels.
 * @invariants The plan notes the smallest changed id of each scope with a rank change, so one tail
 *   delete covers each insert and each scope change.
 */
function planRows(
	phase: PlanPhase,
	sql: Statements,
	ordered: readonly ParsedRow[],
): Plan {
	const plan: Plan = {
		inserts: [],
		merges: [],
		unproposed: new Set(),
		changed: new Map(),
		result: {
			applied: 0,
			merged: 0,
			keptLocal: 0,
			lost: 0,
			clearedApplied: false,
		},
	};
	for (const { row, tombstone } of ordered) {
		const local = localFrom(sql.select.get(row.id));
		if (local === null) {
			plan.result.applied += 1;
			plan.inserts.push(row);
			noteChange(plan, row.scope, row.id);
			if (row.cleared) plan.result.clearedApplied = true;
			if (tombstone) plan.unproposed.add(row.id);
			continue;
		}
		const decision = mergeRow(local, row);
		if (decision.merged.cleared) {
			if (!local.cleared) plan.result.clearedApplied = true;
			plan.unproposed.add(row.id);
		}
		if (!decision.changed) continue;
		plan.merges.push({ local, merged: decision.merged });
		if (decision.merged.scope !== local.scope) {
			noteChange(plan, local.scope, local.id);
			noteChange(plan, decision.merged.scope, decision.merged.id);
		}
		plan.result.merged += 1;
		countChannels(phase, row, decision, plan.result);
	}
	debug("Plan complete", {
		event: "plan",
		inserts: plan.inserts.length,
		merges: plan.merges.length,
		scopes: plan.changed.size,
	});
	return plan;
}
// #endregion FUNC_planRows

// #region FUNC_noteChange
/** @purpose Keep the smallest id that one write changed in one scope. */
function noteChange(plan: Plan, scope: ScopeKey, id: string): void {
	const known = plan.changed.get(scope);
	if (known === undefined || id < known) plan.changed.set(scope, id);
}
// #endregion FUNC_noteChange

// #region FUNC_applyPlan
/**
 * @purpose Write the planned rows in one pass.
 * @invariants A merge that keeps its scope changes no slot, so it deletes only the nodes over its
 *   slot. A row that enters a scope moves each later slot, so each affected scope drops one tail.
 * @invariants A changed row syncs the index row.
 * @invariants Only a live row without cleared content enters the index.
 */
function applyPlan(db: DatabaseSync, sql: Statements, plan: Plan): void {
	for (const id of plan.unproposed) sql.proposals.run(id);
	for (const merge of plan.merges) {
		const { local, merged } = merge;
		if (local.state === "live" && !local.cleared)
			sql.ftsDelete.run(local.n, local.body, local.longform ?? "");
		sql.update.run(...cellsOf(merged, SET_COLUMNS), merged.id);
		if (merged.state === "live" && !merged.cleared)
			sql.ftsInsert.run(local.n, merged.body, merged.longform);
		debug("Row merged", { event: "merge", scope: merged.scope });
	}
	for (const row of plan.inserts) {
		sql.insert.run(...cellsOf(row, NOTE_COLUMN_LIST));
		const n = Number(sql.rowid.get(row.id)?.n ?? 0);
		if (row.state === "live" && !row.cleared)
			sql.ftsInsert.run(n, row.body, row.longform);
		debug("Row inserted", { event: "insert", scope: row.scope });
	}
	for (const merge of plan.merges)
		if (merge.merged.scope === merge.local.scope)
			deleteCovering(
				db,
				merge.merged.scope,
				rankOf(db, merge.merged.scope, merge.merged.id),
			);
	for (const [scope, id] of plan.changed)
		deleteFromRank(db, scope, rankOf(db, scope, id));
}
// #endregion FUNC_applyPlan

// #region FUNC_countChannels
/** @purpose Count the two merge channels of one changed row, and journal each loss. */
function countChannels(
	phase: PlanPhase,
	incoming: Row,
	decision: Decision,
	result: { keptLocal: number; lost: number },
): void {
	if (decision.contentKept) result.keptLocal += 1;
	if (decision.contentLost) {
		result.lost += 1;
		phase.journal("merge_lost", incoming.id, decision.merged.scope, "content");
	}
	if (decision.reviewKept) result.keptLocal += 1;
	if (decision.reviewLost) {
		result.lost += 1;
		phase.journal("merge_lost", incoming.id, decision.merged.scope, "review");
	}
}
// #endregion FUNC_countChannels

// #region FUNC_statementsOf
/**
 * @purpose Prepare each statement of one import publish one time.
 * @invariants The index delete command carries the old body and longform of the row.
 * @invariants The insert and the update name the columns of the note list, so a new column of the
 *  table needs no edit here.
 */
function statementsOf(db: DatabaseSync): Statements {
	return {
		select: db.prepare("SELECT * FROM notes WHERE id = ?"),
		insert: db.prepare(INSERT_NOTE),
		update: db.prepare(
			`UPDATE notes SET ${SET_COLUMNS.map((column) => `${column} = ?`).join(", ")} WHERE id = ?`,
		),
		rowid: db.prepare("SELECT n FROM notes WHERE id = ?"),
		ftsDelete: db.prepare(
			"INSERT INTO fts(fts, rowid, body, longform) VALUES ('delete', ?, ?, ?)",
		),
		ftsInsert: db.prepare(
			"INSERT INTO fts(rowid, body, longform) VALUES (?, ?, ?)",
		),
		proposals: db.prepare("DELETE FROM proposals WHERE target = ?"),
	};
}
// #endregion FUNC_statementsOf

// #region FUNC_localFrom
/** @purpose Read one local note row, or null when the id is absent. */
function localFrom(row: Record<string, unknown> | undefined): LocalRow | null {
	if (row === undefined) return null;
	return {
		...noteFieldsFromRow(row),
		n: Number(row.n),
		// A read gives an empty list for a damaged refs cell. The import refuses it, so a copy never loses refs.
		refs: refsOfRow(row.refs),
	};
}
// #endregion FUNC_localFrom
