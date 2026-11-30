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
 * @keywords transfer, jsonl, export, import, merge, row, slot, plan, index
 * #endregion moduleContract
 */

import type { DatabaseSync, SQLInputValue, StatementSync } from "node:sqlite";
import { debuglog } from "node:util";
import { validateScopeKey } from "../domain/scope.js";
import { MemlensError } from "../types/errors.js";
import type { ScopeKey } from "../types/primitives.js";
import { deleteCovering, deleteRange } from "./nodes.js";
import { NOTE_COLUMN_LIST, type NoteColumn, noteFromRow } from "./rows.js";
import { ScopeSlots, type SlotShift } from "./slot-model.js";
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
import {
	type Decision,
	foldClock,
	mergeRow,
	setClock,
} from "./transfer-merge.js";

const debug = debuglog("memlens:transfer");

/** The SQL value rule of one note column. */
type Cell = (row: Row, pos: number) => SQLInputValue;

/**
 * The SQL value of each note column.
 * A column that joins the note list without a rule here fails the build.
 */
const CELL_OF: Record<NoteColumn, Cell> = {
	id: (row) => row.id,
	scope: (row) => row.scope,
	pos: (_row, pos) => pos,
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
function cellsOf(
	row: Row,
	pos: number,
	columns: readonly NoteColumn[],
): SQLInputValue[] {
	return columns.map((column) => CELL_OF[column](row, pos));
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
	movePos: StatementSync;
	vacate: StatementSync;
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

/** One absent note row with its final slot. */
interface PlannedInsert {
	readonly row: Row;
	readonly pos: number;
}

/** One changed note row, with its final slot. */
interface PlannedMerge {
	readonly local: LocalRow;
	readonly merged: Row;
	pos: number;

	/** The source slot at the time of a move, or null without a move. */
	readonly vacated: number | null;
}

/** The write plan of one import. */
interface Plan {
	/** The slot model of each scope that the import touched. */
	readonly models: Map<ScopeKey, ScopeSlots>;

	/** Each absent note row with its final slot. */
	readonly inserts: PlannedInsert[];

	/** Each changed note row, with its final slot. */
	readonly merges: PlannedMerge[];

	/** Each stored note that moved with no other write. */
	readonly shifts: SlotShift[];

	/** Each note whose current slot must go free before the writes. */
	readonly vacate: Set<string>;

	/** The lowest slot that one change touched, per scope. */
	readonly minChanged: Map<ScopeKey, number>;

	/** Each note whose proposals must go with this publish. */
	readonly unproposed: Set<string>;

	/** The counts of the import. */
	readonly result: MutableResult;
}

// #region FUNC_exportLines
/**
 * @purpose Give one portable text that carries the complete note state of a store or of one scope.
 * @invariants Line one is the header. Each later line holds one note.
 * @invariants The lines hold the note rows by `(scope, pos)`.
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
				? db.prepare("SELECT * FROM notes ORDER BY scope, pos").all()
				: db
						.prepare("SELECT * FROM notes WHERE scope = ? ORDER BY pos")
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
	const clock = foldClock(store.meta("clock") ?? "", file.versions);
	debug("Import start", {
		event: "import",
		rows: file.rows.length,
		dryRun,
	});
	const ordered = orderRows(file.rows);
	if (dryRun) {
		const counted = planImport(store, ordered);
		debug("Import complete", { event: "import_done", dryRun: true });
		return counted;
	}
	const result = applyRows(store, ordered, clock);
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

/** Sort the rows of one import by key, so the slot replay gives each final slot. */
function orderRows(rows: readonly ParsedRow[]): ParsedRow[] {
	return [...rows].sort((left, right) => {
		const a = left.row;
		const b = right.row;
		if (a.ts !== b.ts) return a.ts < b.ts ? -1 : 1;
		return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
	});
}

// #region FUNC_planImport
/** @purpose Replay one import in one read, and report the counts of a real import with no write. */
function planImport(store: Store, ordered: readonly ParsedRow[]): ImportResult {
	return store.read(
		(db) =>
			planRows({ db, journal: () => undefined }, statementsOf(db), ordered)
				.result,
	);
}
// #endregion FUNC_planImport

// #region FUNC_applyRows
/**
 * @purpose Write the merged note rows in one publish transaction.
 * @requires The rows come sorted by key, so the replay gives each slot that the SQL write gives.
 */
function applyRows(
	store: Store,
	ordered: readonly ParsedRow[],
	clock: string,
): ImportResult {
	return store.publish((tx) => {
		const sql = statementsOf(tx.db);
		if (clock !== "") setClock(tx.db, clock);
		const plan = planRows(tx, sql, ordered);
		applyPlan(tx.db, sql, plan);
		return plan.result;
	}).value;
}
// #endregion FUNC_applyRows

// #region FUNC_planRows
/**
 * @purpose Replay each row of one import against the slot models, and queue each note write.
 * @invariants An absent row takes its key rank in the model of its scope.
 * @invariants A winning scope change takes the row out of the source model and opens its destination
 *  rank.
 * @invariants A stored row that wins the content channel keeps its slot under a new key while that
 *  key passes no other note.
 * @invariants A new key that passes another note takes the rank of that key in the model of its scope.
 */
function planRows(
	phase: PlanPhase,
	sql: Statements,
	ordered: readonly ParsedRow[],
): Plan {
	const plan: Plan = {
		models: new Map(),
		inserts: [],
		merges: [],
		shifts: [],
		vacate: new Set(),
		unproposed: new Set(),
		minChanged: new Map(),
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
			const pos = planInsert(phase.db, plan, row.scope, row.ts, row.id);
			plan.inserts.push({ row, pos });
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
		const merged = decision.merged;
		let vacated: number | null = null;
		if (merged.scope !== local.scope) {
			vacated = modelOf(phase.db, plan.models, local.scope).remove(
				local.id,
			).pos;
			planInsert(phase.db, plan, merged.scope, merged.ts, merged.id);
		} else if (merged.ts !== local.ts) {
			const move = modelOf(phase.db, plan.models, local.scope).rekey(
				local.id,
				merged.ts,
			);
			if (move !== null) {
				vacated = move.from;
				planFrom(plan, merged.scope, Math.min(move.from, move.to));
			}
		}
		plan.merges.push({ local, merged, pos: local.pos, vacated });
		plan.result.merged += 1;
		countChannels(phase, row, decision, plan.result);
	}
	resolvePositions(plan);
	debug("Plan complete", {
		event: "plan",
		inserts: plan.inserts.length,
		merges: plan.merges.length,
		shifts: plan.shifts.length,
	});
	return plan;
}
// #endregion FUNC_planRows

// #region FUNC_planInsert
/** @purpose Open the slot of one new key in the model, and track the lowest changed slot per scope. */
function planInsert(
	db: DatabaseSync,
	plan: Plan,
	scope: ScopeKey,
	ts: string,
	id: string,
): number {
	const pos = modelOf(db, plan.models, scope).openSlot(ts, id);
	planFrom(plan, scope, pos);
	return pos;
}
// #endregion FUNC_planInsert

// #region FUNC_planFrom
/** @purpose Keep the lowest slot that one change touched in one scope, so one range delete covers each change. */
function planFrom(plan: Plan, scope: ScopeKey, pos: number): void {
	const known = plan.minChanged.get(scope);
	if (known === undefined || pos < known) plan.minChanged.set(scope, pos);
}
// #endregion FUNC_planFrom

// #region FUNC_modelOf
/** @purpose Give the slot model of one scope, and load it on the first touch. */
function modelOf(
	db: DatabaseSync,
	models: Map<ScopeKey, ScopeSlots>,
	scope: ScopeKey,
): ScopeSlots {
	let model = models.get(scope);
	if (model === undefined) {
		model = ScopeSlots.read(db, scope);
		models.set(scope, model);
	}
	return model;
}
// #endregion FUNC_modelOf

// #region FUNC_resolvePositions
/**
 * @purpose Give each planned merge its final slot, and list each stored note that moved.
 * @invariants Each final slot comes from the model after the full replay, so a later insert moves a
 *  merged row too.
 * @invariants A note whose slot or scope changes goes to the vacate set, so its old place goes free
 *  before the writes.
 */
function resolvePositions(plan: Plan): void {
	for (const merge of plan.merges) {
		const model = plan.models.get(merge.merged.scope);
		if (model !== undefined)
			merge.pos = model.posOf(merge.merged.id) ?? merge.local.pos;
		if (merge.vacated !== null || merge.pos !== merge.local.pos)
			plan.vacate.add(merge.local.id);
	}
	const mergedIds = new Set(plan.merges.map((item) => item.local.id));
	for (const model of plan.models.values())
		for (const shift of model.shifted()) {
			if (mergedIds.has(shift.id)) continue;
			plan.shifts.push(shift);
			plan.vacate.add(shift.id);
		}
}
// #endregion FUNC_resolvePositions

// #region FUNC_applyPlan
/**
 * @purpose Write the planned rows in one pass.
 * @invariants The vacate statements free each changed slot first, so no pair of slots clashes.
 * @invariants One range delete per touched scope covers each slot that an insert or a shift changed.
 * @invariants A changed row syncs the index row, and a moved row deletes the nodes over its vacated
 *  source slot.
 * @invariants Only a live row without cleared content enters the index.
 */
function applyPlan(db: DatabaseSync, sql: Statements, plan: Plan): void {
	for (const id of plan.unproposed) deleteProposals(sql, id);
	for (const id of plan.vacate) sql.vacate.run(id);
	for (const merge of plan.merges) {
		const { local, merged } = merge;
		if (local.state === "live" && !local.cleared)
			sql.ftsDelete.run(local.n, local.body, local.longform ?? "");
		sql.update.run(...cellsOf(merged, merge.pos, SET_COLUMNS), merged.id);
		if (merged.state === "live" && !merged.cleared)
			sql.ftsInsert.run(local.n, merged.body, merged.longform);
		deleteCovering(db, merged.scope, merge.pos);
		if (merge.vacated !== null) deleteCovering(db, local.scope, merge.vacated);
		debug("Row merged", {
			event: "merge",
			moved: merge.vacated !== null,
			scope: merged.scope,
		});
	}
	for (const insert of plan.inserts) {
		const row = insert.row;
		sql.insert.run(...cellsOf(row, insert.pos, NOTE_COLUMN_LIST));
		const n = Number(sql.rowid.get(row.id)?.n ?? 0);
		if (row.state === "live" && !row.cleared)
			sql.ftsInsert.run(n, row.body, row.longform);
		debug("Row inserted", {
			event: "insert",
			slot: insert.pos,
			scope: row.scope,
		});
	}
	for (const shift of plan.shifts) sql.movePos.run(shift.pos, shift.id);
	for (const [scope, model] of plan.models) {
		const from = plan.minChanged.get(scope);
		if (from !== undefined) deleteRange(db, scope, from, model.maxPos() + 1);
	}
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
		insert: db.prepare(
			`INSERT INTO notes (${NOTE_COLUMN_LIST.join(", ")}) VALUES (${NOTE_COLUMN_LIST.map(() => "?").join(", ")})`,
		),
		update: db.prepare(
			`UPDATE notes SET ${SET_COLUMNS.map((column) => `${column} = ?`).join(", ")} WHERE id = ?`,
		),
		rowid: db.prepare("SELECT n FROM notes WHERE id = ?"),
		movePos: db.prepare("UPDATE notes SET pos = ? WHERE id = ?"),
		vacate: db.prepare("UPDATE notes SET pos = -pos - 1 WHERE id = ?"),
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

function deleteProposals(sql: Statements, id: string): void {
	sql.proposals.run(id);
}

// #region FUNC_localFrom
/** @purpose Read one local note row, or null when the id is absent. */
function localFrom(row: Record<string, unknown> | undefined): LocalRow | null {
	if (row === undefined) return null;
	return {
		...noteFromRow(row),
		n: Number(row.n),
		// A read gives an empty list for a damaged refs cell. The import refuses it, so a copy never loses refs.
		refs: refsOfRow(row.refs),
	};
}
// #endregion FUNC_localFrom
