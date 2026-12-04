/**
 * #region moduleContract
 * @modulecontract
 * @purpose Prove that a view reads only the rows that a screen needs, that no line loads a whole
 *   document, and that each lazy read gives the former lines.
 * @scope The statements of the load, the counts, the slice, the open of a range, and the text of a
 *   temporary line.
 * @invariants A test counts the statements of one store handle and the text that they return through
 *   a spy on its prepare method.
 * #endregion moduleContract
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, expect, it, vi } from "vitest";
import { loadBaseConfig } from "../src/config/load.js";
import { resolveConfig } from "../src/config/merge.js";
import { consoleOpen } from "../src/console-backend.js";
import type { ResolvedConfig } from "../src/domain/config-types.js";
import { dateSpan } from "../src/domain/date-span.js";
import {
	cutAtWord,
	joinBody,
	LINE_LIMIT,
	noteText,
} from "../src/domain/tree.js";
import { publishJoin, readBuild } from "../src/store/build.js";
import { amend, hide, note } from "../src/store/notes.js";
import { Store } from "../src/store/store.js";
import type { Note } from "../src/store/types.js";
import type { View } from "../src/store/view.js";
import {
	candidatesOf,
	lineCountOf,
	lineOf,
	liveIn,
	loadView,
	maintenanceOf,
	nodeAt,
	nodeValid,
	notesInRange,
	sliceOf,
	textOfRange,
	topLineOf,
	totalOf,
} from "../src/store/view.js";
import type { ScopeKey } from "../src/types/primitives.js";
import type { Range } from "../src/types/tree.js";

const TIME = "2026-11-19T10:00:00.000Z";

/** The statements of the load of one view: the slot index and the node keys. */
const INDEX_READS = 2;

/** The one statement that reads the texts of a run of adjacent slots. */
const leafText =
	/FROM notes WHERE scope = \? AND state = 'live' AND id >= \? AND id <= \? ORDER BY id/;

/** The statement that reads the time and the body of one record line. */
const recordRow = /SELECT ts, body FROM notes WHERE id = \?/;

const dirs: string[] = [];

afterAll(() => {
	for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

afterEach(() => vi.restoreAllMocks());

/** One call of a prepared statement, with the text that prepared it. */
interface StatementCall {
	readonly sql: string;
	readonly kind: "get" | "all";
}

/** Count the characters of each text value that one read returns, so a test measures the loaded text. */
function textChars(value: unknown): number {
	if (value === null || value === undefined) return 0;
	if (Array.isArray(value))
		return value.reduce(
			(sum: number, item: unknown) => sum + textChars(item),
			0,
		);
	if (typeof value === "object")
		return Object.values(value as Record<string, unknown>).reduce(
			(sum: number, item: unknown) => sum + textChars(item),
			0,
		);
	return typeof value === "string" ? value.length : 0;
}

/** Watch each prepare and each call of one test store, so a test counts reads and their text. */
function watchStatements(store: Store) {
	const db = store.handle();
	const original = db.prepare.bind(db);
	const sql: string[] = [];
	const calls: StatementCall[] = [];
	const watch = { sql, calls, chars: 0 };
	vi.spyOn(db, "prepare").mockImplementation(((text: string) => {
		const normalized = text.replace(/\s+/g, " ");
		sql.push(normalized);
		const statement = original(text) as unknown as {
			get: (...args: unknown[]) => unknown;
			all: (...args: unknown[]) => unknown;
		};
		const counted = (row: unknown) => {
			watch.chars += textChars(row);
			return row;
		};
		return {
			get: (...args: unknown[]) => {
				calls.push({ sql: normalized, kind: "get" });
				return counted(statement.get(...args));
			},
			all: (...args: unknown[]) => {
				calls.push({ sql: normalized, kind: "all" });
				return counted(statement.all(...args));
			},
		} as unknown as ReturnType<typeof db.prepare>;
	}) as typeof db.prepare);
	return watch;
}

/** The statement calls of one watch that match one text. */
function reads(
	watch: ReturnType<typeof watchStatements>,
	pattern: RegExp,
): readonly StatementCall[] {
	return watch.calls.filter((call) => pattern.test(call.sql));
}

function newStore(): Store {
	const dir = mkdtempSync(join(tmpdir(), "memlens-view-lazy-"));
	dirs.push(dir);
	return new Store(dir);
}

function config(): ResolvedConfig {
	return resolveConfig(
		loadBaseConfig(
			`
defaultProfile = "work"
[store]
[compaction]
provider = "test"
model = "test"
[profile.work]
scopes = ["project:*"]
budget = { here = 2, directions = 1 }
[scope_default]
default = "project:a"
`,
			"/unused",
		),
		{},
		null,
	);
}

function addNote(
	store: Store,
	scope: ScopeKey,
	pos: number,
	body: string,
	longform: string | null = null,
): void {
	const saved = note(store, {
		id: `note-${scope}-${pos}`,
		scope,
		kind: "note",
		body,
		longform,
		ts: TIME,
		session: "test",
		turn: "test",
		preset: "test",
	});
	expect(saved.ok).toBe(true);
}

/** Write one note row with an exact time, so the slot order differs from the time order. */
function addRaw(store: Store, scope: ScopeKey, pos: number, ts: string): void {
	store
		.handle()
		.prepare(
			`INSERT INTO notes
			(id, scope, state, kind, body, refs, ts, created_at, modified_at, v, v_content)
			VALUES (?, ?, 'live', 'note', ?, '[]', ?, ?, ?, ?, ?)`,
		)
		.run(
			`note-${scope}-${pos}`,
			scope,
			`note ${pos}`,
			ts,
			ts,
			ts,
			`v-${scope}-${pos}`,
			`v-${scope}-${pos}`,
		);
}

function addLive(store: Store, scope: ScopeKey, count: number): void {
	for (let pos = 0; pos < count; pos += 1)
		addNote(store, scope, pos, `note ${pos}`);
}

function buildAll(store: Store, scope: ScopeKey, count: number): void {
	for (let level = 1; level <= Math.log2(count); level += 1) {
		for (let start = 0; start < count; start += 2 ** level) {
			const read = readBuild(store, scope, level, start);
			if (!read.ok) continue;
			expect(publishJoin(store, scope, level, start, read).ok).toBe(true);
		}
	}
}

it("loads the slot index and the node keys, and no document and no summary", () => {
	const store = newStore();
	const scope: ScopeKey = "project:a";
	addLive(store, scope, 8);
	buildAll(store, scope, 8);
	const watch = watchStatements(store);
	const view = loadView(store.handle(), scope);
	expect(watch.sql).toHaveLength(INDEX_READS);
	expect(watch.sql.some((sql) => /body|longform|summary/.test(sql))).toBe(
		false,
	);
	expect(totalOf(view)).toBe(8);
	expect(lineCountOf(view, 2)).toBe(2);
	expect(liveIn(view, 2, 4)).toBe(true);
	expect(liveIn(view, 8, 16)).toBe(false);
	expect(maintenanceOf(view)).toEqual({
		nodes: 7,
		levels: [
			{ level: 1, nodes: 4, dirty: 0, candidates: 0 },
			{ level: 2, nodes: 2, dirty: 0, candidates: 0 },
			{ level: 3, nodes: 1, dirty: 0, candidates: 0 },
		],
		candidates: [],
	});
	expect(candidatesOf(view)).toEqual([]);
	// Each count and each proof reads the index only.
	expect(watch.calls).toHaveLength(INDEX_READS);
});

it("reads one summary per displayed node and one record row per displayed leaf", () => {
	const store = newStore();
	const scope: ScopeKey = "project:a";
	addLive(store, scope, 8);
	buildAll(store, scope, 8);
	const watch = watchStatements(store);
	const view = loadView(store.handle(), scope);
	const nodeRow = /FROM nodes WHERE scope = \? AND level = \?/;
	const leafRow = /FROM notes WHERE id = \?/;
	const lines = sliceOf(view, 4);
	const summaries = lines.filter((line) => line.kind === "summary").length;
	expect(summaries).toBeGreaterThan(0);
	expect(lines.some((line) => line.kind === "temporary")).toBe(false);
	expect(reads(watch, nodeRow)).toHaveLength(summaries);
	expect(reads(watch, leafRow)).toHaveLength(lines.length - summaries);
	expect(sliceOf(view, 8).map((line) => line.kind)).toEqual(
		Array.from({ length: 8 }, () => "record"),
	);
	// The records of the first slice read no leaf again.
	expect(reads(watch, leafRow)).toHaveLength(8);
	expect(reads(watch, nodeRow)).toHaveLength(summaries);
	// A summary and a record load no document.
	expect(watch.sql.some((sql) => /longform/.test(sql))).toBe(false);
});

it("reads one head of one line per leaf under a temporary line, and no whole document", () => {
	const store = newStore();
	const scope: ScopeKey = "project:a";
	const count = 64;
	const document = "d".repeat(5000);
	for (let pos = 0; pos < count; pos += 1)
		addNote(store, scope, pos, `note ${pos}`, document);
	const view = loadView(store.handle(), scope);
	const watch = watchStatements(store);
	expect(topLineOf(view)?.kind).toBe("temporary");
	// One statement reads the leaves, and each leaf gives a body of at most 7 characters and a head
	// that fills one line.
	expect(reads(watch, leafText)).toHaveLength(1);
	expect(watch.chars).toBeGreaterThan(0);
	expect(watch.chars).toBeLessThan(count * (LINE_LIMIT + 8));
});

/** The text of one range from the whole rows, as the former assembly built it from the documents. */
function wholeText(
	notes: ReadonlyMap<number, Note>,
	view: View,
	range: Range,
	limit: number,
): string {
	if (limit <= 0) return "";
	if (range.level === 0) {
		const note = notes.get(range.start);
		return note === undefined || note.state !== "live"
			? ""
			: noteText(note.body, note.longform, limit);
	}
	const node = nodeAt(view, range.level, range.start);
	if (node !== undefined && nodeValid(view, node))
		return node.summary.slice(0, limit);
	const half = range.level - 1;
	const width = 2 ** half;
	return joinBody(
		wholeText(notes, view, { start: range.start, level: half }, limit),
		wholeText(notes, view, { start: range.start + width, level: half }, limit),
		limit,
	);
}

it("keeps the text of each range equal to the text of the whole documents", () => {
	const store = newStore();
	const scope: ScopeKey = "project:t";
	const long = 3000;
	addNote(store, scope, 0, "first body");
	addNote(store, scope, 1, "second body");
	addNote(store, scope, 2, "short", "L".repeat(long));
	addNote(store, scope, 3, "😀 emoji", "😀".repeat(long));
	addNote(store, scope, 4, "b".repeat(LINE_LIMIT - 1), "tail");
	addNote(store, scope, 5, "x".repeat(LINE_LIMIT + 50), "tail");
	addNote(store, scope, 6, "nul doc", `L\0M${"x".repeat(long)}`);
	addNote(store, scope, 7, "hidden", "H".repeat(long));
	hide(store, `note-${scope}-7`);
	const read = readBuild(store, scope, 1, 0);
	expect(read.ok).toBe(true);
	expect(publishJoin(store, scope, 1, 0, read).ok).toBe(true);
	const view = loadView(store.handle(), scope);
	const notes = new Map(view.notes.map((note) => [note.pos, note]));
	const top: Range = { start: 0, level: 3 };
	const ranges: Range[] = [
		top,
		{ start: 0, level: 2 },
		{ start: 4, level: 2 },
		{ start: 0, level: 1 },
		{ start: 2, level: 1 },
		{ start: 6, level: 1 },
		...[0, 1, 2, 3, 4, 5, 6, 7].map((start) => ({ start, level: 0 })),
	];
	// A second read of one limit uses the cache, and a new limit reads a new head.
	for (const limit of [LINE_LIMIT, 100, LINE_LIMIT]) {
		for (const range of ranges) {
			expect(textOfRange(view, range, limit)).toBe(
				cutAtWord(wholeText(notes, view, range, limit), limit),
			);
		}
	}
	const line = topLineOf(view);
	expect(line?.kind === "temporary" ? line.text : "").toBe(
		cutAtWord(wholeText(notes, view, top, LINE_LIMIT), LINE_LIMIT),
	);
	expect(textOfRange(view, { start: 0, level: 1 })).toBe(
		"first body; second body",
	);
});

it("reads each leaf under a temporary line once, and no list of rows", () => {
	const store = newStore();
	const scope: ScopeKey = "project:a";
	addLive(store, scope, 32);
	const view = loadView(store.handle(), scope);
	const watch = watchStatements(store);
	const lines = sliceOf(view, 8);
	expect(lines.map((line) => line.kind)).toEqual([
		"temporary",
		"temporary",
		"temporary",
		"temporary",
		"temporary",
		"temporary",
		"record",
		"record",
	]);
	// The six temporary lines cover 30 leaves, and the two newest lines are records. Each temporary
	// line reads its leaves with one statement, and each record reads its own row.
	expect(reads(watch, leafText)).toHaveLength(6);
	expect(reads(watch, recordRow)).toHaveLength(2);
	expect(reads(watch, /FROM nodes/)).toEqual([]);
	// No list of the whole scope follows the load.
	expect(reads(watch, /FROM notes WHERE scope = \? ORDER BY id/)).toEqual([]);
	// The second slice of the same view reads no leaf again.
	sliceOf(view, 4);
	expect(reads(watch, leafText)).toHaveLength(6);
	expect(sliceOf(view, 4)).toEqual(sliceOf(loadView(store.handle(), scope), 4));
});

it("reads one range of notes with one statement, whatever the width of the range", () => {
	const store = newStore();
	const scope: ScopeKey = "project:a";
	addLive(store, scope, 64);
	hide(store, `note-${scope}-5`);
	hide(store, `note-${scope}-40`);
	const view = loadView(store.handle(), scope);
	const live = view.notes.filter((note) => note.state === "live");
	const watch = watchStatements(store);
	const range =
		/FROM notes WHERE scope = \? AND id >= \? AND id <= \? ORDER BY id/;
	// The whole scope, hidden slots inside the range, a hidden first slot, an end past the last
	// slot, and a start past the last slot. Each row holds the count of the statements so far.
	const ranges = [
		{ from: 0, to: 64, statements: 1 },
		{ from: 38, to: 42, statements: 2 },
		{ from: 5, to: 6, statements: 3 },
		{ from: 60, to: 70, statements: 4 },
		{ from: 70, to: 80, statements: 4 },
	];
	for (const { from, to, statements } of ranges) {
		expect(notesInRange(view, from, to)).toEqual(
			live.filter((note) => note.pos >= from && note.pos < to),
		);
		expect(reads(watch, range)).toHaveLength(statements);
	}
	// No other statement reads a note row.
	expect(reads(watch, /FROM notes/)).toHaveLength(4);
});

it("loads each list of the view on its first read", () => {
	const store = newStore();
	const scope: ScopeKey = "project:a";
	addLive(store, scope, 2);
	buildAll(store, scope, 2);
	const watch = watchStatements(store);
	const view = loadView(store.handle(), scope);
	expect(view.notes.map((row) => row.pos)).toEqual([0, 1]);
	expect(view.nodes.map((row) => row.level)).toEqual([1]);
	expect(view.notes).toBe(view.notes);
	// The two index reads and the two lists.
	expect(reads(watch, /ORDER BY/)).toHaveLength(INDEX_READS + 2);
});

it("keeps the index of a view at its load, and a new view sees a write", () => {
	const store = newStore();
	const scope: ScopeKey = "project:a";
	addLive(store, scope, 2);
	const before = loadView(store.handle(), scope);
	hide(store, `note-${scope}-0`);
	expect(lineCountOf(before, 8)).toBe(2);
	expect(lineCountOf(loadView(store.handle(), scope), 8)).toBe(1);
});

it("counts the maintenance rows of a scope with no node and without a node read", () => {
	const store = newStore();
	const scope: ScopeKey = "project:a";
	addLive(store, scope, 4);
	const watch = watchStatements(store);
	expect(maintenanceOf(loadView(store.handle(), scope))).toEqual({
		nodes: 0,
		levels: [
			{ level: 1, nodes: 0, dirty: 0, candidates: 2 },
			{ level: 2, nodes: 0, dirty: 0, candidates: 1 },
		],
		candidates: [
			{ start: 0, level: 1 },
			{ start: 2, level: 1 },
			{ start: 0, level: 2 },
		],
	});
	expect(reads(watch, /FROM nodes WHERE scope = \? AND level/)).toEqual([]);
});

it("gives the temporary line and the dirty counts of a changed node and a stale key", () => {
	const store = newStore();
	const scope: ScopeKey = "project:a";
	addLive(store, scope, 8);
	buildAll(store, scope, 8);
	amend(store, { id: `note-${scope}-1`, body: "changed one" });
	store
		.handle()
		.prepare("UPDATE notes SET v_content = 'stale' WHERE id = ?")
		.run(`note-${scope}-6`);
	const view = loadView(store.handle(), scope);
	expect(topLineOf(view)?.kind).toBe("temporary");
	expect(maintenanceOf(view)).toEqual({
		nodes: 4,
		levels: [
			{ level: 1, nodes: 3, dirty: 1, candidates: 2 },
			{ level: 2, nodes: 1, dirty: 1, candidates: 2 },
			{ level: 3, nodes: 0, dirty: 0, candidates: 1 },
		],
		candidates: [
			{ start: 0, level: 1 },
			{ start: 6, level: 1 },
			{ start: 0, level: 2 },
			{ start: 4, level: 2 },
			{ start: 0, level: 3 },
		],
	});
});

it("gives no top line when the scope shows no live note", () => {
	const store = newStore();
	const scope: ScopeKey = "project:a";
	addLive(store, scope, 2);
	hide(store, `note-${scope}-0`);
	hide(store, `note-${scope}-1`);
	expect(topLineOf(loadView(store.handle(), scope))).toBeNull();
	expect(lineCountOf(loadView(store.handle(), scope), 8)).toBe(0);
});

it("gives the range dates from the earliest to the latest time of its notes", () => {
	const store = newStore();
	const scope: ScopeKey = "project:a";
	addRaw(store, scope, 0, "2026-11-04T00:00:00.000Z");
	addRaw(store, scope, 1, "2026-11-03T00:00:00.000Z");
	addRaw(store, scope, 2, "2026-11-02T00:00:00.000Z");
	addRaw(store, scope, 3, "2026-11-01T00:00:00.000Z");
	const top = topLineOf(loadView(store.handle(), scope));
	expect(top?.kind === "temporary" ? top.from : "").toBe(
		"2026-11-01T00:00:00.000Z",
	);
	expect(top?.kind === "temporary" ? top.to : "").toBe(
		"2026-11-04T00:00:00.000Z",
	);
});

it("keeps the longform text and the unicode text of a temporary line", () => {
	const store = newStore();
	const scope: ScopeKey = "project:u";
	addNote(store, scope, 0, "тело ноль", "документ ноль");
	addNote(store, scope, 1, "😀 emoji");
	addNote(store, scope, 2, "х".repeat(700));
	const view = loadView(store.handle(), scope);
	const top = topLineOf(view);
	expect(top?.kind).toBe("temporary");
	const text = top?.kind === "temporary" ? top.text : "";
	expect(text).toContain("тело ноль\nдокумент ноль");
	expect(text).toContain("😀");
	expect(text.length).toBeLessThanOrEqual(LINE_LIMIT);
	expect(lineOf(view, { start: 0, level: 0 })).toEqual({
		kind: "record",
		pos: 0,
		from: TIME,
		to: TIME,
		body: "тело ноль",
	});
});

it("reads an existing blank note without a longform", () => {
	const store = newStore();
	const scope: ScopeKey = "project:a";
	addRaw(store, scope, 0, TIME);
	store
		.handle()
		.prepare("UPDATE notes SET body = '' WHERE id = ?")
		.run(`note-${scope}-0`);
	addNote(store, scope, 1, "visible memory");
	expect(topLineOf(loadView(store.handle(), scope))).toMatchObject({
		kind: "temporary",
		text: "visible memory",
	});
});

it("keeps the text after an embedded NUL of a temporary line", () => {
	const store = newStore();
	const scope: ScopeKey = "project:n";
	addNote(store, scope, 0, "ab\u0000cd");
	addNote(store, scope, 1, "zz");
	const top = topLineOf(loadView(store.handle(), scope));
	expect(top?.kind === "temporary" ? top.text : "").toBe("ab\u0000cd; zz");
});

it("gives the summary of a built range and the date span of an unaligned range as the open text", () => {
	const store = newStore();
	const scope: ScopeKey = "project:a";
	addLive(store, scope, 4);
	buildAll(store, scope, 4);
	const host = {
		store,
		config: config(),
		scopes: [scope],
		profiles: [],
		path: "",
		allowDelete: false,
	};
	expect(consoleOpen(host, { target: "project:a#0-1" }, scope)).toMatchObject({
		kind: "children",
		text: "note 0; note 1",
		children: [{ built: true }, { built: true }],
	});
	const unaligned = consoleOpen(host, { target: "project:a#1-2" }, scope);
	expect(unaligned).toMatchObject({
		kind: "children",
		text: dateSpan(TIME, TIME),
		children: [{ addr: "project:a#1", built: false, text: "note 1; note 2" }],
	});
});
