/**
 * #region moduleContract
 * @modulecontract
 * @purpose Assemble the rows of one scope into the frontier lines, so a read renders without a projection.
 * @scope The slot index and the node keys of one scope, the lazy note and node rows, the validity rule,
 * the candidate ranges, the maintenance counts, the join text, and the slice lines.
 * NOT: model calls, node publication, and the store lock.
 * @invariants A read of the view uses the one handle of the caller and opens no long transaction.
 * The load reads the slot index and the node keys, and it computes each slot with one window over
 * the scope. A document or a summary loads on the first read of its row. A line reads the body of a
 * note and the head of its document, and never a whole document. One statement reads the texts of a
 * run of adjacent slots, so a line of any width costs one read for each run. The caller reads each
 * accessor before it ends the read that loaded the view.
 * @invariants A node is valid only when each node below it is valid, so a change of a child makes
 * each ancestor dirty. The answer of one node stays in the index of its load.
 * #endregion moduleContract
 */

import type { DatabaseSync } from "node:sqlite";
import { debuglog } from "node:util";
import { earliestTime, latestTime } from "../domain/date-span.js";
import {
	cutAtWord,
	foldPositions,
	joinBody,
	LINE_LIMIT,
	lowerBound,
	noteText,
	topRangeOf,
} from "../domain/tree.js";
import type { ScopeKey, Uuid } from "../types/primitives.js";
import type { Lines, Pos, Range, SliceLine } from "../types/tree.js";
import {
	NOTE_COLUMNS,
	nodeFromRow,
	noteFromRow,
	nullable,
	RANKED_NOTE_COLUMNS,
} from "./rows.js";
import type { Node, Note, NoteState } from "./types.js";

const debug = debuglog("memlens:view");

/** The rows of one scope that the frontier renders. Each list loads on the first read. */
export interface View {
	readonly scope: ScopeKey;

	/** Each note row of the scope, in slot order, in any state. The first read loads each document. */
	readonly notes: readonly Note[];

	/** Each node row of the scope, in level then start order. The first read loads each summary. */
	readonly nodes: readonly Node[];
}

/** The columns of one node row, in the order of the node shape. */
const NODE_COLUMNS =
	"scope, level, start, summary, ts_from, ts_to, built_v, a_key, b_key";

/** One slot of the index: the id, the state, the time, and the validity key of its occupant, without its document. */
interface Entry {
	readonly pos: Pos;
	readonly id: Uuid;
	readonly state: NoteState;
	readonly ts: string;
	readonly key: string;
}

/** The stored keys of one node row, without its summary. */
type NodeKeys = Pick<Node, "level" | "start" | "built_v" | "a_key" | "b_key">;

/** The time and the body of one note, as a record line shows them. The document stays in the store. */
interface RecordRow {
	readonly ts: string;
	readonly body: string;
}

/**
 * The text columns of one run of live note rows for one line limit. The head holds the characters of
 * the document that the limit can show below the body and the newline. The query reads a document
 * with an embedded NUL as a whole, because substr stops at a NUL.
 */
const NOTE_TEXTS_SQL = `SELECT body, CASE WHEN instr(CAST(longform AS BLOB), x'00') > 0 THEN longform ELSE substr(longform, 1, max(1, ? - length(body) - 1)) END AS head FROM notes WHERE scope = ? AND state = 'live' AND id >= ? AND id <= ? ORDER BY id`;

/** The slot index and the node keys of one scope, as the load of the view reads them. */
interface Index {
	readonly notes: ReadonlyMap<Pos, Entry>;
	readonly nodes: ReadonlyMap<string, NodeKeys>;
	readonly live: readonly Entry[];
	readonly slots: readonly Pos[];
	readonly total: Pos;

	/** The validity answer of each node of the load, so the check of each ancestor costs one read. */
	readonly valid: Map<string, boolean>;
}

/** The state of one view: its index, the handle of its load, and the rows that its accessors loaded. */
interface State {
	readonly db: DatabaseSync;
	readonly scope: ScopeKey;
	readonly index: Index;
	readonly recordRows: Map<Pos, RecordRow | undefined>;
	readonly textRows: Map<string, string>;
	readonly nodeRows: Map<string, Node | undefined>;
}

/** The node counts of one scope by level. */
export interface Maintenance {
	readonly nodes: number;
	readonly levels: readonly {
		readonly level: number;
		readonly nodes: number;
		readonly dirty: number;
		readonly candidates: number;
	}[];
	readonly candidates: readonly Range[];
}

const states = new WeakMap<View, State>();

const nodeKey = (level: number, start: number): string => `${level}:${start}`;

// #region FUNC_leafKeyOf
/** @purpose Give the validity key of one leaf slot in one form, so a build and a check agree. */
export function leafKeyOf(vContent: string, state: NoteState): string {
	return `${vContent}|${state}`;
}
// #endregion FUNC_leafKeyOf

// #region FUNC_loadView
/** @purpose Read the slot index and the node keys of one scope, as the input of the frontier. */
export function loadView(db: DatabaseSync, scope: ScopeKey): View {
	const index = buildIndex(db, scope);
	let noteList: readonly Note[] | undefined;
	let nodeList: readonly Node[] | undefined;
	const view: View = {
		scope,
		get notes(): readonly Note[] {
			noteList ??= db
				.prepare(
					`SELECT ${RANKED_NOTE_COLUMNS} FROM notes WHERE scope = ? ORDER BY id`,
				)
				.all(scope)
				.map((row) => noteFromRow(row, Number(row.pos)));
			return noteList;
		},
		get nodes(): readonly Node[] {
			nodeList ??= db
				.prepare(
					`SELECT ${NODE_COLUMNS} FROM nodes WHERE scope = ? ORDER BY level, start`,
				)
				.all(scope)
				.map(nodeFromRow);
			return nodeList;
		},
	};
	states.set(view, {
		db,
		scope,
		index,
		recordRows: new Map(),
		textRows: new Map(),
		nodeRows: new Map(),
	});
	debug("View loaded", {
		event: "load",
		scope,
		notes: index.notes.size,
		nodes: index.nodes.size,
	});
	return view;
}
// #endregion FUNC_loadView

function buildIndex(db: DatabaseSync, scope: ScopeKey): Index {
	const notes = new Map<Pos, Entry>();
	const live: Entry[] = [];
	const rows = db
		.prepare(
			`SELECT id, state, ts, v_content, ROW_NUMBER() OVER (PARTITION BY scope ORDER BY id) - 1 AS pos FROM notes WHERE scope = ? ORDER BY id`,
		)
		.all(scope);
	for (const row of rows) {
		const state = String(row.state) as NoteState;
		const entry: Entry = {
			pos: Number(row.pos),
			id: String(row.id) as Uuid,
			state,
			ts: String(row.ts),
			key: leafKeyOf(String(row.v_content), state),
		};
		notes.set(entry.pos, entry);
		if (state === "live") live.push(entry);
	}
	const nodes = new Map<string, NodeKeys>();
	const nodeRows = db
		.prepare(
			"SELECT level, start, built_v, a_key, b_key FROM nodes WHERE scope = ? ORDER BY level, start",
		)
		.all(scope);
	for (const row of nodeRows) {
		const keys: NodeKeys = {
			level: Number(row.level),
			start: Number(row.start),
			built_v: String(row.built_v),
			a_key: nullable(row.a_key),
			b_key: nullable(row.b_key),
		};
		nodes.set(nodeKey(keys.level, keys.start), keys);
	}
	return {
		notes,
		nodes,
		live,
		slots: live.map((entry) => entry.pos),
		total: rows.length,
		valid: new Map<string, boolean>(),
	};
}

function stateOf(view: View): State {
	const state = states.get(view);
	if (state === undefined)
		throw new Error("The view did not come from loadView.");
	return state;
}

// #region FUNC_totalOf
/**
 * @purpose Give the extent of one scope: the count of its note rows in any state.
 * @invariants An empty scope gives zero. Hidden and deleted rows still count.
 */
export function totalOf(view: View): Pos {
	return stateOf(view).index.total;
}
// #endregion FUNC_totalOf

function liveInIndex(index: Index, from: Pos, to: Pos): boolean {
	const first = lowerBound(index.slots, from);
	return first < index.slots.length && (index.slots[first] ?? Infinity) < to;
}

// #region FUNC_recordAt
/** @purpose Give the time and the body of one slot, or undefined. The first read of a slot loads its row. */
function recordAt(state: State, pos: Pos): RecordRow | undefined {
	if (!state.recordRows.has(pos)) {
		const entry = state.index.notes.get(pos);
		const row =
			entry === undefined
				? undefined
				: state.db
						.prepare("SELECT ts, body FROM notes WHERE id = ?")
						.get(entry.id);
		state.recordRows.set(
			pos,
			row === undefined
				? undefined
				: { ts: String(row.ts), body: String(row.body) },
		);
	}
	return state.recordRows.get(pos);
}
// #endregion FUNC_recordAt

// #region FUNC_collectLeafTexts
/**
 * @purpose List the slots of one range that hold a live note whose text is not loaded yet.
 * @invariants The list is in slot order. A valid node ends the walk below it. A hidden or deleted
 * note gives no slot.
 */
function collectLeafTexts(
	state: State,
	range: Range,
	limit: number,
	pending: Pos[],
): void {
	if (range.level === 0) {
		const entry = state.index.notes.get(range.start);
		if (entry?.state !== "live") return;
		if (!state.textRows.has(`${range.start}:${limit}`))
			pending.push(range.start);
		return;
	}
	if (validNodeAt(state, range.level, range.start) !== undefined) return;
	for (const half of halves(range))
		collectLeafTexts(state, half, limit, pending);
}
// #endregion FUNC_collectLeafTexts

// #region FUNC_loadLeafTexts
/**
 * @purpose Load the texts of one ascending list of slots, with one statement for each run of
 * adjacent slots, and no whole document.
 * @invariants The text of a slot equals the text of its whole document. The cache holds that text
 * under the slot and the limit. The statement reads the ids from its first slot to its last slot,
 * so its live rows follow the live slots of the run in slot order.
 */
function loadLeafTexts(
	state: State,
	pending: readonly Pos[],
	limit: number,
): void {
	let at = 0;
	let runs = 0;
	while (at < pending.length) {
		const from = pending[at] as Pos;
		let last = from;
		at += 1;
		while (at < pending.length) {
			const next = pending[at] as Pos;
			if (next !== last + 1) break;
			last = next;
			at += 1;
		}
		const first = state.index.notes.get(from);
		const end = state.index.notes.get(last);
		if (first === undefined || end === undefined) continue;
		runs += 1;
		const rows = state.db
			.prepare(NOTE_TEXTS_SQL)
			.all(limit, state.scope, first.id, end.id);
		let row = 0;
		for (let pos = from; pos <= last; pos += 1) {
			if (state.index.notes.get(pos)?.state !== "live") continue;
			const text = rows[row];
			row += 1;
			if (text === undefined) break;
			state.textRows.set(
				`${pos}:${limit}`,
				noteText(String(text.body), nullable(text.head), limit),
			);
		}
	}
	debug("Leaf texts loaded", { slots: pending.length, runs });
}
// #endregion FUNC_loadLeafTexts

// #region FUNC_nodeRowAt
/** @purpose Give the node row of one range, or undefined. The first read of a range loads its row. */
function nodeRowAt(
	state: State,
	level: number,
	start: number,
): Node | undefined {
	const key = nodeKey(level, start);
	if (!state.nodeRows.has(key)) {
		const row = state.db
			.prepare(
				`SELECT ${NODE_COLUMNS} FROM nodes WHERE scope = ? AND level = ? AND start = ?`,
			)
			.get(state.scope, level, start);
		state.nodeRows.set(key, row === undefined ? undefined : nodeFromRow(row));
	}
	return state.nodeRows.get(key);
}
// #endregion FUNC_nodeRowAt

// #region FUNC_rangeValid
/**
 * @purpose Prove one half of a node against the rows below it, down to the live notes.
 * @invariants A null key holds no live note. A leaf key matches the key of its note. A node key
 *   matches the built version of its child row, and that row passes this rule in each half.
 */
function rangeValid(
	index: Index,
	level: number,
	start: number,
	key: string | null,
): boolean {
	if (key === null) return !liveInIndex(index, start, start + 2 ** level);
	if (level === 0) return index.notes.get(start)?.key === key;
	const child = index.nodes.get(nodeKey(level, start));
	return (
		child !== undefined && child.built_v === key && subtreeValid(index, child)
	);
}
// #endregion FUNC_rangeValid

// #region FUNC_subtreeValid
/**
 * @purpose Prove one node and each node below it, so the answer of an ancestor covers the whole range.
 * @invariants The answer of one node stays in the index of this load. A node is valid only when each
 *   node below it is valid, so a change of a child makes each ancestor dirty.
 */
function subtreeValid(index: Index, node: NodeKeys): boolean {
	const key = nodeKey(node.level, node.start);
	const known = index.valid.get(key);
	if (known !== undefined) return known;
	const half = node.level - 1;
	const verdict =
		rangeValid(index, half, node.start, node.a_key) &&
		rangeValid(index, half, node.start + 2 ** half, node.b_key);
	index.valid.set(key, verdict);
	return verdict;
}
// #endregion FUNC_subtreeValid

// #region FUNC_nodeValid
/** @purpose Prove one node row against the slot index and the node keys of one view. */
export function nodeValid(view: View, node: Node): boolean {
	return subtreeValid(stateOf(view).index, node);
}
// #endregion FUNC_nodeValid

// #region FUNC_liveIn
/**
 * @purpose Report whether a live note occupies any slot of one range, with no row read.
 * @invariants The range is half open: the first slot counts, and the end slot does not.
 */
export function liveIn(view: View, from: Pos, to: Pos): boolean {
	return liveInIndex(stateOf(view).index, from, to);
}
// #endregion FUNC_liveIn

// #region FUNC_validNodeAt
/** @purpose Give the valid node row of one range, or undefined when the range renders its children. */
function validNodeAt(
	state: State,
	level: number,
	start: number,
): Node | undefined {
	const keys = state.index.nodes.get(nodeKey(level, start));
	if (keys === undefined || !subtreeValid(state.index, keys)) return undefined;
	return nodeRowAt(state, level, start);
}
// #endregion FUNC_validNodeAt

// #region FUNC_nodeAt
/** @purpose Give the node row of one range, or undefined when the store holds none. */
export function nodeAt(
	view: View,
	level: number,
	start: number,
): Node | undefined {
	return nodeRowAt(stateOf(view), level, start);
}
// #endregion FUNC_nodeAt

// #region FUNC_notesInRange
/**
 * @purpose Give the live notes of one half-open slot range, so an open of a range reads rows only.
 * @invariants The result is in slot order. Hidden and deleted rows give no line.
 * @invariants One statement reads the range, so its cost grows with the width of the range and not
 *   with the size of the scope. The index gives the id of the first slot and of the last slot of the
 *   range. The rank of a row gives its slot. The store has no slot column.
 */
export function notesInRange(view: View, from: Pos, to: Pos): readonly Note[] {
	const state = stateOf(view);
	const first = state.index.notes.get(from);
	const last = state.index.notes.get(Math.min(to - 1, state.index.total - 1));
	if (first === undefined || last === undefined) return [];
	return state.db
		.prepare(
			`SELECT ${NOTE_COLUMNS} FROM notes WHERE scope = ? AND id >= ? AND id <= ? ORDER BY id`,
		)
		.all(state.scope, first.id, last.id)
		.map((row, at) => noteFromRow(row, from + at))
		.filter((note) => note.state === "live");
}
// #endregion FUNC_notesInRange

// #region FUNC_candidatesOf
/**
 * @purpose List covered ranges that lack a valid node, so compaction has work.
 * @invariants Each range covers a live slot. The caller sets the result order.
 */
export function candidatesOf(view: View): Range[] {
	const index = stateOf(view).index;
	const top = Math.max(1, Math.ceil(Math.log2(index.total)));
	const result: Range[] = [];
	for (let level = 1; level <= top; level++) {
		const width = 2 ** level;
		let previous = -1;
		for (const pos of index.slots) {
			const start = Math.floor(pos / width) * width;
			if (start === previous) continue;
			previous = start;
			const node = index.nodes.get(nodeKey(level, start));
			if (node === undefined || !subtreeValid(index, node))
				result.push({ level, start });
		}
	}
	debug("Candidates listed", {
		slots: index.slots.length,
		count: result.length,
	});
	return result;
}
// #endregion FUNC_candidatesOf

// #region FUNC_maintenanceOf
/**
 * @purpose Count the node rows and the candidate ranges of one scope by level, with no summary and
 * no document read.
 * @invariants A level with a node row or a candidate gives one row. The levels run from the lowest.
 */
export function maintenanceOf(view: View): Maintenance {
	const index = stateOf(view).index;
	const levels = new Map<
		number,
		{ level: number; nodes: number; dirty: number; candidates: number }
	>();
	const at = (level: number) => {
		let row = levels.get(level);
		if (row === undefined) {
			row = { level, nodes: 0, dirty: 0, candidates: 0 };
			levels.set(level, row);
		}
		return row;
	};
	for (const keys of index.nodes.values()) {
		const row = at(keys.level);
		row.nodes += 1;
		if (!subtreeValid(index, keys)) row.dirty += 1;
	}
	const candidates = candidatesOf(view);
	for (const range of candidates) at(range.level).candidates += 1;
	return {
		nodes: index.nodes.size,
		levels: [...levels.values()].sort((a, b) => a.level - b.level),
		candidates,
	};
}
// #endregion FUNC_maintenanceOf

function halves(range: Range): readonly [Range, Range] {
	const width = 2 ** (range.level - 1);
	return [
		{ start: range.start, level: range.level - 1 },
		{ start: range.start + width, level: range.level - 1 },
	];
}

// #region FUNC_rangeText
/**
 * @purpose Assemble the text of one range from the rows, without a model call.
 * @invariants A live note gives the text of its body and the head of its document. A valid node gives
 * its summary. Another range joins the two half texts within the limit. A hidden or deleted note
 * gives no text and no row read. One statement loads the texts of one run of adjacent slots,
 * whatever its width.
 */
function rangeText(state: State, range: Range, limit: number): string {
	if (limit <= 0) return "";
	const pending: Pos[] = [];
	collectLeafTexts(state, range, limit, pending);
	loadLeafTexts(state, pending, limit);
	return assembleText(state, range, limit);
}
// #endregion FUNC_rangeText

// #region FUNC_assembleText
/** @purpose Join the loaded texts of one range, with no row read. */
function assembleText(state: State, range: Range, limit: number): string {
	if (range.level === 0)
		return state.textRows.get(`${range.start}:${limit}`) ?? "";
	const node = validNodeAt(state, range.level, range.start);
	if (node !== undefined) return node.summary.slice(0, limit);
	const [left, right] = halves(range);
	return joinBody(
		assembleText(state, left, limit),
		assembleText(state, right, limit),
		limit,
	);
}
// #endregion FUNC_assembleText

// #region FUNC_textOfRange
/** @purpose Give the text of one range, as the slice renders it. */
export function textOfRange(
	view: View,
	range: Range,
	limit = LINE_LIMIT,
): string {
	return cutAtWord(rangeText(stateOf(view), range, limit), limit);
}
// #endregion FUNC_textOfRange

// #region FUNC_joinText
/**
 * @purpose Join the two child texts of one range and report whether the whole pair fits.
 * @invariants A pair that fits the limit joins whole, and the caller may publish it as a join node.
 * A pair above the limit cuts each half to a share of the room. An empty half gives the other whole.
 */
export function joinText(
	first: string,
	rest: string,
	limit = LINE_LIMIT,
): { readonly text: string; readonly fits: boolean } {
	if (!first) return { text: rest.slice(0, limit), fits: rest.length <= limit };
	if (!rest)
		return { text: first.slice(0, limit), fits: first.length <= limit };
	const whole = `${first}; ${rest}`;
	return whole.length <= limit
		? { text: whole, fits: true }
		: { text: joinBody(first, rest, limit), fits: false };
}
// #endregion FUNC_joinText

// #region FUNC_periodOf
/**
 * @purpose Give the date span of one range from its live notes.
 * @invariants The span runs from the earliest note time of the range to the latest note time. A range
 *   with no live note gives an empty span.
 */
function periodOf(
	index: Index,
	range: Range,
): { readonly from: string; readonly to: string } {
	const start = lowerBound(index.slots, range.start);
	const end = lowerBound(index.slots, range.start + 2 ** range.level);
	let from = "";
	let to = "";
	for (let cursor = start; cursor < end; cursor++) {
		const ts = index.live[cursor]?.ts ?? "";
		from = earliestTime(from, ts);
		to = latestTime(to, ts);
	}
	return { from, to };
}
// #endregion FUNC_periodOf

// #region FUNC_lineOf
/**
 * @purpose Render one frontier range as one line of the slice.
 * @invariants A live note of level zero gives a record line. A valid node gives its summary and its dates.
 * Another range gives a temporary line with the range dates and the assembled text cut at the limit.
 */
export function lineOf(view: View, range: Range): SliceLine {
	const state = stateOf(view);
	if (range.level === 0) {
		const record =
			state.index.notes.get(range.start)?.state === "live"
				? recordAt(state, range.start)
				: undefined;
		if (record !== undefined)
			return {
				kind: "record",
				pos: range.start,
				from: record.ts,
				to: record.ts,
				body: record.body,
			};
	}
	const node = validNodeAt(state, range.level, range.start);
	const period = periodOf(state.index, range);
	if (node !== undefined)
		return { kind: "summary", range, ...period, summary: node.summary };
	const text = cutAtWord(rangeText(state, range, LINE_LIMIT), LINE_LIMIT);
	debug("Temporary line assembled", {
		event: "temporary",
		scope: view.scope,
		start: range.start,
		level: range.level,
		chars: text.length,
	});
	return { kind: "temporary", range, ...period, text };
}
// #endregion FUNC_lineOf

// #region FUNC_sliceOf
/**
 * @purpose Render the frontier of one view: a budgeted mixed-level set of ranges, the oldest first.
 * @invariants The fold keeps the greatest live slot. Each range renders by the node, the join, or the cut text.
 * A range of the frontier holds at least one live note. An empty view gives no line.
 */
export function sliceOf(view: View, budget: Lines): readonly SliceLine[] {
	const state = stateOf(view);
	const lines = foldPositions(state.index.slots, state.index.total, budget).map(
		(range) => lineOf(view, range),
	);
	debug("View sliced", {
		event: "slice",
		scope: view.scope,
		budget,
		lines: lines.length,
	});
	return lines;
}
// #endregion FUNC_sliceOf

// #region FUNC_lineCountOf
/** @purpose Count the frontier lines within the budget, with no row read. */
export function lineCountOf(view: View, budget: Lines): number {
	const index = stateOf(view).index;
	return foldPositions(index.slots, index.total, budget).length;
}
// #endregion FUNC_lineCountOf

// #region FUNC_topLineOf
/**
 * @purpose Render the top line of one scope, for the directions block.
 * @invariants The top range covers each assigned slot. A scope with no live note gives no line.
 * A valid top node gives its summary. Another top range gives its assembled text.
 */
export function topLineOf(view: View): SliceLine | null {
	const index = stateOf(view).index;
	if (index.live.length === 0) return null;
	const range = topRangeOf(index.total);
	return range === null ? null : lineOf(view, range);
}
// #endregion FUNC_topLineOf

// #region FUNC_textOfLine
/** @purpose Give the visible text of one slice line, or an empty text. */
export function textOfLine(line: SliceLine): string {
	if (line.kind === "record") return line.body;
	return line.kind === "summary" ? line.summary : line.text;
}
// #endregion FUNC_textOfLine
