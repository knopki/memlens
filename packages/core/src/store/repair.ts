/**
 * #region moduleContract
 * @modulecontract
 * @purpose Find the damaged cache rows of a store and bound the audit journal, so a read never sees a stale summary.
 * @scope The quick check, the index drift, the invalid and the empty node rows, and the journal retention.
 *        NOT: the note rows, the schema, or the clock.
 * @invariants The scan and the fixes of a repair run in one write transaction, so a row that another
 *   process publishes between them stays. A dry run scans in one read transaction.
 * @invariants A clean store returns no action. The check changes no row of a clean store.
 * #endregion moduleContract
 */

import type { DatabaseSync } from "node:sqlite";
import { debuglog } from "node:util";
import type { ScopeKey } from "../types/primitives.js";
import type { Store } from "./store.js";
import type { Node } from "./types.js";
import { liveIn, loadView, nodeValid } from "./view.js";

const debug = debuglog("memlens:repair");

/** The milliseconds of one day. */
const DAY_MS = 86_400_000;

/** The journal retention in days. */
const JOURNAL_DAYS = 365;

/** The journal retention in rows. */
const JOURNAL_MAX = 50_000;

// #region TYPE_RepairOptions
/**
 * @purpose Select whether a check applies its repairs.
 */
export interface RepairOptions {
	/** Report actions without writing changes. */
	readonly dryRun?: boolean;
}
// #endregion TYPE_RepairOptions

/** The primary key of one node row. */
interface NodeKey {
	readonly scope: ScopeKey;
	readonly level: number;
	readonly start: number;
}

/** The result of one scan of the store. */
interface Plan {
	readonly problems: readonly string[];
	readonly indexed: number;
	readonly live: number;
	readonly invalid: readonly NodeKey[];
	readonly empty: readonly NodeKey[];
	readonly journal: number;
}

// #region FUNC_check
/**
 * @purpose Find each damaged row, repair what a cache may lose, and prune the journal, so a store stays consistent.
 * @invariants The plan of a repair and its fixes run in one write transaction. A node row that another
 *   process publishes after the probe stays. A clean store takes no write lock.
 * @invariants The node rows that fail the validity rules go. The node rows over no live note go.
 * @invariants A difference between the index rows and the live notes rebuilds the index.
 * @invariants The journal keeps the newest rows inside the age limit and the row limit.
 * @ensures The check returns one short string for each applied action. A clean store gives none.
 */
export function check(
	store: Store,
	opts: RepairOptions = {},
): readonly string[] {
	const cutoff = new Date(Date.now() - JOURNAL_DAYS * DAY_MS).toISOString();
	const dryRun = opts.dryRun === true;
	// A clean store takes no write lock, so the probe is also the result of a repair.
	const probe = store.read((db) => audit(db, cutoff, false));
	if (dryRun || probe.texts.length === 0) {
		debug(dryRun ? "Check dry run" : "Check clean", {
			event: "check",
			actions: probe.texts.length,
		});
		return [...probe.findings, ...probe.texts];
	}
	// The fixes run in one write transaction with a fresh scan, so a row that another process
	// publishes after the probe stays.
	const applied = store.publish((tx) => audit(tx.db, cutoff, true)).value;
	debug("Check done", { event: "check", actions: applied.texts.length });
	return [...applied.findings, ...applied.texts];
}
// #endregion FUNC_check

/** The findings of one snapshot and the texts of its actions. */
interface Outcome {
	readonly findings: readonly string[];
	readonly texts: readonly string[];
}

// #region FUNC_audit
/**
 * @purpose Read one snapshot of the store, and apply its fixes when the caller owns the transaction.
 * @invariants One call reads one state, so each write of the call matches the scan of the call.
 * @invariants A call without the write permission changes no row.
 */
function audit(db: DatabaseSync, cutoff: string, write: boolean): Outcome {
	const plan = scan(db, cutoff, JOURNAL_MAX);
	const findings = plan.problems.map(
		(text) => `quick_check found an error: ${text}`,
	);
	const actions = plannedActions(
		plan,
		plan.indexed !== plan.live,
		cutoff,
		JOURNAL_MAX,
	);
	if (write) {
		for (const action of actions) {
			action.apply(db);
			debug("Repair action", { event: "action", action: action.text });
		}
	}
	return { findings, texts: actions.map((action) => action.text) };
}
// #endregion FUNC_audit

/** One planned fix: the report text and the write that makes the text true. */
interface PlannedAction {
	readonly text: string;
	readonly apply: (db: DatabaseSync) => void;
}

// #region FUNC_plannedActions
/** @purpose Bind each fix of a plan to one text and one write, so the dry run and the repair agree. */
function plannedActions(
	plan: Plan,
	drift: boolean,
	cutoff: string,
	max: number,
): readonly PlannedAction[] {
	const actions: PlannedAction[] = [];
	if (drift)
		actions.push({
			text: `repair fts index (${plan.indexed} indexed, ${plan.live} live)`,
			apply: rebuildIndex,
		});
	if (plan.invalid.length > 0)
		actions.push({
			text: `delete ${plan.invalid.length} invalid node rows`,
			apply: (db) => deleteNodes(db, plan.invalid),
		});
	if (plan.empty.length > 0)
		actions.push({
			text: `delete ${plan.empty.length} empty node rows`,
			apply: (db) => deleteNodes(db, plan.empty),
		});
	if (plan.journal > 0)
		actions.push({
			text: `prune ${plan.journal} journal rows`,
			apply: (db) => pruneJournal(db, cutoff, max),
		});
	return actions;
}
// #endregion FUNC_plannedActions

// #region FUNC_scan
/**
 * @purpose Read one snapshot of each damaged kind, so the fixes and the dry run agree.
 * @invariants Each node row goes through the view of its scope, so the scan reads each table once per scope.
 */
function scan(db: DatabaseSync, cutoff: string, max: number): Plan {
	const problems = quickCheck(db);
	const indexed = count(db, "SELECT count(*) AS c FROM fts_docsize");
	const live = count(
		db,
		"SELECT count(*) AS c FROM notes WHERE state = 'live' AND cleared = 0",
	);
	const invalid: NodeKey[] = [];
	const empty: NodeKey[] = [];
	const scopes = db
		.prepare("SELECT DISTINCT scope FROM nodes")
		.all()
		.map((row) => String(row.scope) as ScopeKey);
	for (const scope of scopes) {
		const view = loadView(db, scope);
		for (const node of view.nodes) {
			if (!nodeValid(view, node)) {
				invalid.push(keyOf(node));
				continue;
			}
			if (!liveIn(view, node.start, node.start + 2 ** node.level))
				empty.push(keyOf(node));
		}
	}
	const journal = journalPlan(db, cutoff, max);
	debug("Scan done", {
		event: "scan",
		problems: problems.length,
		indexed,
		live,
		invalid: invalid.length,
		empty: empty.length,
		journal,
	});
	return { problems, indexed, live, invalid, empty, journal };
}
// #endregion FUNC_scan

// #region FUNC_quickCheck
/**
 * @purpose Read each problem of the database file.
 */
function quickCheck(db: DatabaseSync): readonly string[] {
	return db
		.prepare("PRAGMA quick_check")
		.all()
		.map((row) => String(row.quick_check))
		.filter((text) => text !== "ok");
}
// #endregion FUNC_quickCheck

function count(db: DatabaseSync, sql: string): number {
	return Number(db.prepare(sql).get()?.c ?? 0);
}

// #region FUNC_journalPlan
/**
 * @purpose Count the journal rows that the age limit and the row limit remove.
 * @invariants The row limit keeps the newest rows of the remaining set.
 */
function journalPlan(db: DatabaseSync, cutoff: string, max: number): number {
	const stale = db
		.prepare("SELECT count(*) AS c FROM journal WHERE at < ?")
		.get(cutoff);
	const stored = db
		.prepare("SELECT count(*) AS c FROM journal WHERE at >= ?")
		.get(cutoff);
	const old = Number(stale?.c ?? 0);
	const kept = Number(stored?.c ?? 0);
	return old + Math.max(0, kept - max);
}
// #endregion FUNC_journalPlan

function keyOf(node: Node): NodeKey {
	return { scope: node.scope, level: node.level, start: node.start };
}

// #region FUNC_deleteNodes
/**
 * @purpose Delete each named node row.
 */
function deleteNodes(db: DatabaseSync, keys: readonly NodeKey[]): number {
	const stmt = db.prepare(
		"DELETE FROM nodes WHERE scope = ? AND level = ? AND start = ?",
	);
	let total = 0;
	for (const key of keys)
		total += Number(stmt.run(key.scope, key.level, key.start).changes);
	return total;
}
// #endregion FUNC_deleteNodes

// #region FUNC_rebuildIndex
/**
 * @purpose Rebuild the index from the live notes, so each drift direction goes.
 * @invariants The delete-all command needs no old text, so a stray index row also goes.
 */
function rebuildIndex(db: DatabaseSync): void {
	db.exec("INSERT INTO fts(fts) VALUES('delete-all')");
	db.exec(
		"INSERT INTO fts(rowid, body, longform) SELECT n, body, longform FROM notes WHERE state = 'live' AND cleared = 0",
	);
}
// #endregion FUNC_rebuildIndex

// #region FUNC_pruneJournal
/**
 * @purpose Delete the journal rows past the age limit and the row limit.
 */
function pruneJournal(db: DatabaseSync, cutoff: string, max: number): number {
	const old = db.prepare("DELETE FROM journal WHERE at < ?").run(cutoff);
	const extra = db
		.prepare(
			"DELETE FROM journal WHERE seq NOT IN (SELECT seq FROM journal ORDER BY seq DESC LIMIT ?)",
		)
		.run(max);
	return Number(old.changes) + Number(extra.changes);
}
// #endregion FUNC_pruneJournal
