/**
 * #region moduleContract
 * @purpose Prove that each console screen answers its own data from selective store reads, and
 *   that each note action applies its fields.
 * @scope The screen answers, the SQL of one read, and the note save and amendment.
 * @invariants Each test writes its rows by raw SQL, so the read meets the exact store states.
 * #endregion moduleContract
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { loadBaseConfig } from "../src/config/load.js";
import { resolveConfig } from "../src/config/merge.js";
import {
	type ConsoleModel,
	type ConsoleScreen,
	readConsole,
	readConsoleCatalog,
} from "../src/console.js";
import {
	type ConsoleChildren,
	type ConsoleEntry,
	type ConsoleHost,
	type ConsoleHostFacts,
	consoleAction,
	consoleActionRoute,
	consoleOpen,
	consoleSearch,
	consoleViewAnswer,
} from "../src/console-backend.js";
import type { ResolvedConfig } from "../src/domain/config-types.js";
import { hereLines } from "../src/domain/context.js";
import { CONSOLE_LIST_LIMIT, reviewRows } from "../src/store/console.js";
import { Store } from "../src/store/store.js";
import { loadView, sliceOf } from "../src/store/view.js";
import type { ScopeKey } from "../src/types/primitives.js";

const NOW = "2026-11-10T12:00:00.000Z";

const dirs: string[] = [];

afterAll(() => {
	for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

afterEach(() => vi.restoreAllMocks());

function config(
	options: {
		readonly here?: number;
		readonly directions?: number;
		readonly scopes?: readonly string[];
	} = {},
): ResolvedConfig {
	const here = options.here ?? 2;
	const directions = options.directions ?? 1;
	const scopes = (options.scopes ?? ["project:*", "global:empty"])
		.map((glob) => `"${glob}"`)
		.join(", ");
	return resolveConfig(
		loadBaseConfig(
			`
defaultProfile = "work"
[store]
[compaction]
provider = "test"
model = "test"
[profile.work]
scopes = [${scopes}]
budget = { here = ${here}, directions = ${directions} }
[scope_default]
default = "project:new"
`,
			"/unused",
		),
		{},
		null,
	);
}

function newStore(): Store {
	const dir = mkdtempSync(join(tmpdir(), "memlens-console-"));
	dirs.push(dir);
	return new Store(dir);
}

/** One note row of a test fixture. */
interface Row {
	readonly scope?: string;
	readonly pos: number;
	readonly body: string;
	readonly state?: "live" | "hidden" | "deleted";
	readonly kind?: string;
	readonly ts?: string;
	readonly longform?: string;
	readonly review_at?: string | null;
	readonly refs?: readonly string[];
}

const INSERT_NOTE = `INSERT INTO notes
	(id, scope, state, kind, body, longform, refs, ts, created_at, modified_at, review_at, v, v_content)
	VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

/** Give the id of one fixture note, so the id order of a scope is its slot order. */
const idOf = (scope: string, pos: number, ts: string): string =>
	`id-${ts.slice(0, 10)}-${scope}-${String(pos).padStart(4, "0")}`;

function addNote(store: Store, row: Row): void {
	const scope = row.scope ?? "project:a";
	const ts = row.ts ?? NOW;
	const version = `v-${scope}-${row.pos}`;
	const db = store.handle();
	db.prepare(INSERT_NOTE).run(
		idOf(scope, row.pos, ts),
		scope,
		row.state ?? "live",
		row.kind ?? "fact",
		row.body,
		row.longform ?? null,
		JSON.stringify(row.refs ?? []),
		ts,
		ts,
		ts,
		row.review_at ?? null,
		version,
		version,
	);
	if ((row.state ?? "live") !== "live") return;
	const n = db
		.prepare("SELECT n FROM notes WHERE id = ?")
		.get(idOf(scope, row.pos, ts))?.n;
	db.prepare("INSERT INTO fts(rowid, body, longform) VALUES (?, ?, ?)").run(
		Number(n),
		row.body,
		row.longform ?? null,
	);
}

function addLive(store: Store, count: number, scope = "project:a"): void {
	for (let pos = 0; pos < count; pos += 1)
		addNote(store, { scope, pos, body: `note ${pos}` });
}

const leafKey = (scope: string, pos: number): string =>
	`v-${scope}-${pos}|live`;

/** One summary row of a test fixture. */
interface NodeRow {
	readonly scope?: string;
	readonly level: number;
	readonly start: number;
	readonly summary: string;
	readonly a_key: string | null;
	readonly b_key: string | null;
}

function addNode(store: Store, node: NodeRow): void {
	store
		.handle()
		.prepare(
			`INSERT INTO nodes (scope, level, start, summary, ts_from, ts_to, built_v, a_key, b_key)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		)
		.run(
			node.scope ?? "project:a",
			node.level,
			node.start,
			node.summary,
			NOW,
			NOW,
			`build-${node.level}-${node.start}`,
			node.a_key,
			node.b_key,
		);
}

/** Three scopes of different freshness, so the directions budget drops the oldest. */
function catalogStore(): Store {
	const store = newStore();
	addNote(store, {
		scope: "project:a",
		pos: 0,
		body: "a top",
		ts: "2026-11-01T00:00:00.000Z",
	});
	addNote(store, {
		scope: "project:b",
		pos: 0,
		body: "b top",
		ts: "2026-11-09T00:00:00.000Z",
	});
	addNote(store, {
		scope: "project:c",
		pos: 0,
		body: "c top",
		ts: "2026-11-13T00:00:00.000Z",
	});
	return store;
}

const DATA_KEYS = [
	"text",
	"budgets",
	"frontier",
	"catalog",
	"catalogScopes",
	"review",
	"reviewNext",
	"reviewNextTotal",
	"totals",
	"levels",
	"candidates",
] as const;

const SCREEN_KEYS: Record<ConsoleScreen, readonly string[]> = {
	overview: ["text", "budgets"],
	session: ["text", "budgets"],
	tree: ["frontier"],
	catalog: ["catalog", "catalogScopes"],
	search: [],
	review: ["review", "reviewNext", "reviewNextTotal"],
	proposals: [],
	maintenance: ["totals", "levels", "candidates", "budgets"],
};

/** Give one console model without its screen, so two screens compare by their data. */
function bodyOf(model: ConsoleModel): Record<string, unknown> {
	const copy = { ...model } as Partial<ConsoleModel>;
	delete copy.screen;
	return copy as unknown as Record<string, unknown>;
}

function dataKeys(model: ConsoleModel): string[] {
	const fields = model as unknown as Record<string, unknown>;
	return DATA_KEYS.filter((key) => fields[key] !== undefined);
}

/** One call of a prepared statement, with the text and the arguments of the call. */
interface StatementCall {
	readonly sql: string;
	readonly args: readonly unknown[];
}

/** Watch each prepare and each call of one test store, so a test counts reads. */
function watchSql(store: Store): {
	readonly sql: string[];
	readonly calls: StatementCall[];
} {
	const db = store.handle();
	const original = db.prepare.bind(db);
	const sql: string[] = [];
	const calls: StatementCall[] = [];
	vi.spyOn(db, "prepare").mockImplementation(((text: string) => {
		const normalized = text.replace(/\s+/g, " ");
		sql.push(normalized);
		const statement = original(text) as unknown as {
			get: (...args: unknown[]) => unknown;
			all: (...args: unknown[]) => unknown;
		};
		return {
			get: (...args: unknown[]) => {
				calls.push({ sql: normalized, args });
				return statement.get(...args);
			},
			all: (...args: unknown[]) => {
				calls.push({ sql: normalized, args });
				return statement.all(...args);
			},
		} as unknown as ReturnType<typeof db.prepare>;
	}) as typeof db.prepare);
	return { sql, calls };
}

const DAY_MS = 86_400_000;

/** The host facts of one test host: no profile, no path, and no delete permission. */
const BARE_FACTS: ConsoleHostFacts = {
	profiles: [],
	path: "",
	allowDelete: false,
};

/** One host of the action tests. */
function actionHost(store: Store): ConsoleHost {
	return {
		store,
		config: config(),
		scopes: ["project:a" as ScopeKey],
		...BARE_FACTS,
	};
}

/** Open one note of the action tests. */
function opened(host: ConsoleHost, target: string): ConsoleEntry {
	const answer = consoleOpen(host, { target }, "project:a");
	if (answer.kind !== "entry") throw new Error("The target is not a note.");
	return answer;
}

/** Count each note row of one test store. */
function rowCount(store: Store): number {
	const row = store
		.handle()
		.prepare("SELECT COUNT(*) AS count FROM notes")
		.get();
	return Number(row?.count ?? 0);
}

describe("console screens", () => {
	it("defaults to the overview and keeps an explicit empty scope", async () => {
		const store = newStore();
		const model = await readConsole(store, config(), "project:new", NOW);
		expect(model.screen).toBe("overview");
		expect(model.profile).toBe("work");
		expect(model.scope).toBe("project:new");
		expect(model.revision).toBe(store.rev());
		expect(model.scopes).toEqual([
			{ key: "global:empty", total: 0, live: 0, hidden: 0, deleted: 0 },
			{ key: "project:new", total: 0, live: 0, hidden: 0, deleted: 0 },
		]);
		expect(model.text).toContain('<here scope="project:new">');
		expect(model.budgets).toEqual({
			here: { used: 0, limit: 2 },
			directions: { used: 0, limit: 1 },
		});
		await expect(
			readConsole(store, config(), "other:scope" as ScopeKey, NOW),
		).rejects.toThrow("Scope is not visible");
		const explicit = await readConsole(
			store,
			config(),
			"project:new",
			NOW,
			null,
			"overview",
		);
		expect(explicit).toEqual(model);
	});

	it("gives the scope counts, the context text, and the budgets without previews", async () => {
		const store = newStore();
		addLive(store, 6);
		addNote(store, { pos: 6, body: "gone", state: "hidden" });
		const model = await readConsole(
			store,
			config({ here: 4 }),
			"project:a",
			NOW,
		);
		const counts = model.scopes.find((row) => row.key === "project:a");
		expect(counts).toMatchObject({
			total: 7,
			live: 6,
			hidden: 1,
			deleted: 0,
		});
		expect(counts).not.toHaveProperty("frontier");
		expect(model.frontier).toBeUndefined();
		const frontier = sliceOf(loadView(store.handle(), "project:a"), 4);
		expect(model.text).toContain(hereLines(frontier, 4));
		expect(model.text).toContain("[project:a] 0d");
		expect(model.budgets).toEqual({
			here: { used: 4, limit: 4 },
			directions: { used: 1, limit: 1 },
		});
	});

	it("answers only the data keys of the requested screen", async () => {
		const store = newStore();
		addLive(store, 2);
		for (const screen of Object.keys(SCREEN_KEYS) as ConsoleScreen[]) {
			const model = await readConsole(
				store,
				config(),
				"project:a",
				NOW,
				null,
				screen,
			);
			expect(model.screen).toBe(screen);
			expect(dataKeys(model).sort()).toEqual([...SCREEN_KEYS[screen]].sort());
			for (const removed of ["records", "nodes", "here", "directions"])
				expect(model).not.toHaveProperty(removed);
		}
		const overview = await readConsole(store, config(), "project:a", NOW);
		const session = await readConsole(
			store,
			config(),
			"project:a",
			NOW,
			null,
			"session",
		);
		for (const model of [overview, session])
			expect(model.scopes.every((row) => !("frontier" in row))).toBe(true);
	});

	it("answers the overview like the session except for its screen", async () => {
		const store = newStore();
		for (const pos of [0, 1, 2, 3])
			addNote(store, {
				scope: "project:a",
				pos,
				body: `a${pos}`,
				ts: "2026-11-01T00:00:00.000Z",
			});
		addNote(store, {
			scope: "project:b",
			pos: 0,
			body: "b top",
			ts: "2026-11-09T00:00:00.000Z",
		});
		const overview = await readConsole(store, config(), "project:a", NOW);
		const session = await readConsole(
			store,
			config(),
			"project:a",
			NOW,
			null,
			"session",
		);
		expect(overview.screen).toBe("overview");
		expect(session.screen).toBe("session");
		expect(bodyOf(overview)).toEqual(bodyOf(session));
		expect(overview.text).toBe(session.text);
		expect(overview.text).toContain("b top");
		expect(overview.text).toContain("[project:a]");
		expect(overview.budgets).toEqual(session.budgets);
	});

	it("gives the tree frontier and the catalog leaf of a scope", async () => {
		const store = newStore();
		addLive(store, 2);
		addNode(store, {
			level: 1,
			start: 0,
			summary: "pair summary",
			a_key: leafKey("project:a", 0),
			b_key: leafKey("project:a", 1),
		});
		const tree = await readConsole(
			store,
			config(),
			"project:a",
			NOW,
			null,
			"tree",
		);
		expect(tree.frontier).toEqual(
			sliceOf(loadView(store.handle(), "project:a"), 2),
		);
		const catalog = await readConsole(
			store,
			config(),
			"project:a",
			NOW,
			null,
			"catalog",
		);
		expect(catalog.catalog).toEqual([
			{
				kind: "summary",
				range: { start: 0, level: 0 },
				from: NOW,
				to: NOW,
				summary: "pair summary",
			},
		]);
	});

	it("shows a catalog line as pending when a range below its summary is stale", async () => {
		const store = newStore();
		addLive(store, 4);
		addNode(store, {
			level: 1,
			start: 0,
			summary: "left pair",
			a_key: leafKey("project:a", 0),
			b_key: leafKey("project:a", 1),
		});
		addNode(store, {
			level: 1,
			start: 2,
			summary: "right pair",
			a_key: leafKey("project:a", 2),
			b_key: leafKey("project:a", 3),
		});
		addNode(store, {
			level: 2,
			start: 0,
			summary: "root summary",
			a_key: "build-1-0",
			b_key: "build-1-2",
		});
		const before = await readConsole(
			store,
			config(),
			"project:a",
			NOW,
			null,
			"catalog",
		);
		expect(before.catalog?.[0]?.kind).toBe("summary");
		store
			.handle()
			.prepare("UPDATE notes SET v_content = 'v-changed' WHERE id = ?")
			.run(idOf("project:a", 1, NOW));
		const after = await readConsole(
			store,
			config(),
			"project:a",
			NOW,
			null,
			"catalog",
		);
		expect(after.catalog?.[0]?.kind).toBe("temporary");
		expect(after.catalogScopes).toEqual(["project:a"]);
	});

	it("puts one top line of each budgeted scope into the catalog", async () => {
		const store = newStore();
		addNote(store, {
			scope: "project:a",
			pos: 0,
			body: "old scope",
			ts: "2026-11-01T00:00:00.000Z",
		});
		addNote(store, {
			scope: "project:b",
			pos: 0,
			body: "new scope",
			ts: "2026-11-09T00:00:00.000Z",
		});
		const model = await readConsole(
			store,
			config({ directions: 2 }),
			"project:a",
			NOW,
			null,
			"catalog",
		);
		expect(model.catalogScopes).toEqual(["project:a", "project:b"]);
		expect(model.catalog).toEqual([
			{
				kind: "temporary",
				range: { start: 0, level: 0 },
				from: "2026-11-01T00:00:00.000Z",
				to: "2026-11-01T00:00:00.000Z",
				text: "old scope",
			},
			{
				kind: "temporary",
				range: { start: 1, level: 0 },
				from: "2026-11-09T00:00:00.000Z",
				to: "2026-11-09T00:00:00.000Z",
				text: "new scope",
			},
		]);
	});

	it("keeps the catalog inside the directions budget and at the interval offset", () => {
		const store = catalogStore();
		const model = config({ directions: 2 });
		expect(readConsoleCatalog(store, model, "project:a", 0, 0)).toEqual([
			{
				kind: "temporary",
				range: { start: 0, level: 0 },
				from: "2026-11-09T00:00:00.000Z",
				to: "2026-11-09T00:00:00.000Z",
				text: "b top",
			},
		]);
		expect(readConsoleCatalog(store, model, "project:a", 1, 0)).toEqual([
			{
				kind: "temporary",
				range: { start: 1, level: 0 },
				from: "2026-11-13T00:00:00.000Z",
				to: "2026-11-13T00:00:00.000Z",
				text: "c top",
			},
		]);
	});

	it("stops the catalog at the tail and caps an oversized interval", () => {
		const store = catalogStore();
		const model = config({ directions: 2 });
		expect(readConsoleCatalog(store, model, "project:a", 2, 0)).toEqual([]);
		expect(readConsoleCatalog(store, model, "project:a", 99, 3)).toEqual([]);
		expect(
			readConsoleCatalog(store, model, "project:a", 0, 5).map(
				(line) => line.range,
			),
		).toEqual([
			{ start: 0, level: 0 },
			{ start: 1, level: 0 },
		]);
		expect(
			readConsoleCatalog(store, model, "project:a", 1, 5).map(
				(line) => line.range,
			),
		).toEqual([{ start: 1, level: 0 }]);
	});

	it("lists the due and the next review rows of the selected scope", async () => {
		const store = newStore();
		addNote(store, { pos: 0, body: "due here", review_at: "2026-11-01" });
		addNote(store, { pos: 1, body: "next here", review_at: "2026-12-01" });
		addNote(store, {
			pos: 2,
			body: "task of project:a",
			kind: "task",
			review_at: "2026-12-02",
		});
		addNote(store, {
			scope: "project:b",
			pos: 0,
			body: "due there",
			review_at: "2026-11-01",
		});
		// An empty review time is no time, so the row enters no review list.
		addNote(store, { pos: 3, body: "no time here", review_at: "" });
		const model = await readConsole(
			store,
			config(),
			"project:a",
			NOW,
			null,
			"review",
		);
		expect(model.review).toEqual([
			{
				addr: "project:a#0",
				scope: "project:a",
				pos: 0,
				ts: NOW,
				kind: "fact",
				body: "due here",
				review_at: "2026-11-01",
			},
		]);
		expect(model.reviewNext?.map((record) => record.body)).toEqual([
			"next here",
			"task of project:a",
		]);
		expect(model.reviewNextTotal).toBe(2);
		const tasks = await readConsole(
			store,
			config(),
			"project:a",
			NOW,
			"task",
			"review",
		);
		expect(tasks.review).toEqual([]);
		expect(tasks.reviewTotal).toBe(0);
		expect(tasks.reviewNext?.map((record) => record.body)).toEqual([
			"task of project:a",
		]);
		expect(tasks.reviewNextTotal).toBe(1);
	});

	it("caps the due list and reports the total before the cap", async () => {
		const store = newStore();
		for (let pos = 0; pos < 60; pos += 1)
			addNote(store, { pos, body: `due ${pos}`, review_at: "2026-11-01" });
		const model = await readConsole(
			store,
			config(),
			"project:a",
			NOW,
			null,
			"review",
		);
		expect(model.review).toHaveLength(CONSOLE_LIST_LIMIT);
		expect(model.review?.[0]?.body).toBe("due 0");
		expect(model.reviewTotal).toBe(60);
	});

	it("reads each review page and its full total in one query", () => {
		const store = newStore();
		for (let pos = 0; pos < 72; pos += 1)
			addNote(store, {
				pos,
				body: `review ${pos}`,
				review_at: pos < 60 ? NOW : "2026-12-01",
			});
		const { calls } = watchSql(store);
		const rows = reviewRows(store, "project:a", NOW, null);
		expect(rows.due).toHaveLength(CONSOLE_LIST_LIMIT);
		expect(rows.dueTotal).toBe(60);
		expect(rows.next).toHaveLength(10);
		expect(rows.nextTotal).toBe(12);
		expect(rows.due.map((row) => row.pos)).toEqual(
			Array.from({ length: CONSOLE_LIST_LIMIT }, (_, pos) => pos),
		);
		expect(rows.next.map((row) => row.pos)).toEqual(
			Array.from({ length: 10 }, (_, pos) => pos + 60),
		);
		expect(rows.due[0]).not.toHaveProperty("total");
		expect(rows.next[0]).not.toHaveProperty("total");
		expect(calls).toHaveLength(2);
		expect(calls.map((call) => call.args)).toEqual([
			[NOW, "project:a", CONSOLE_LIST_LIMIT],
			[NOW, "project:a", 10],
		]);
		vi.mocked(store.handle().prepare).mockRestore();
		for (const call of calls) {
			const plan = store
				.handle()
				.prepare(`EXPLAIN QUERY PLAN ${call.sql}`)
				.all(...call.args);
			const details = plan.map((row) => String(row.detail)).join("\n");
			expect(details).toMatch(/SEARCH notes USING INDEX notes_(due|order)/);
			expect(details).not.toMatch(/SCAN notes/);
		}
		expect(reviewRows(store, "project:empty", NOW, null)).toEqual({
			due: [],
			dueTotal: 0,
			next: [],
			nextTotal: 0,
		});
	});

	it("gives the build totals and the counts by level", async () => {
		const store = newStore();
		addLive(store, 4);
		addNode(store, {
			level: 1,
			start: 0,
			summary: "pair",
			a_key: leafKey("project:a", 0),
			b_key: leafKey("project:a", 1),
		});
		store
			.handle()
			.prepare("UPDATE notes SET v_content = 'changed' WHERE id = ?")
			.run("id-2026-11-10-project:a-0000");
		const model = await readConsole(
			store,
			config(),
			"project:a",
			NOW,
			null,
			"maintenance",
		);
		expect(model.candidates).toEqual([
			{ scope: "project:a", range: { start: 0, level: 1 } },
			{ scope: "project:a", range: { start: 2, level: 1 } },
			{ scope: "project:a", range: { start: 0, level: 2 } },
		]);
		expect(model.levels).toEqual([
			{ level: 1, nodes: 1, dirty: 1, candidates: 2 },
			{ level: 2, nodes: 0, dirty: 0, candidates: 1 },
		]);
		expect(model.totals).toEqual({ records: 4, nodes: 1, candidates: 3 });
		expect(model.budgets).toEqual({
			here: { used: 2, limit: 2 },
			directions: { used: 1, limit: 1 },
		});
	});

	it("caps the candidate list and reports the total before the cap", async () => {
		const store = newStore();
		for (let pos = 0; pos < 64; pos += 1)
			addNote(store, { pos, body: `note ${pos}` });
		const model = await readConsole(
			store,
			config(),
			"project:a",
			NOW,
			null,
			"maintenance",
		);
		expect(model.candidates).toHaveLength(CONSOLE_LIST_LIMIT);
		expect(model.candidates?.[0]).toEqual({
			scope: "project:a",
			range: { start: 0, level: 1 },
		});
		expect(model.totals?.candidates).toBe(63);
	});

	it("gives the session text of the here block and the budgeted directions", async () => {
		const store = newStore();
		addNote(store, {
			scope: "project:a",
			pos: 0,
			body: "a0",
			ts: "2026-11-01T00:00:00.000Z",
		});
		addNote(store, {
			scope: "project:a",
			pos: 1,
			body: "a1",
			ts: "2026-11-01T00:00:00.000Z",
		});
		addNote(store, {
			scope: "project:b",
			pos: 0,
			body: "b top",
			ts: "2026-11-09T00:00:00.000Z",
		});
		addNote(store, {
			scope: "project:c",
			pos: 0,
			body: "c unrelated",
			longform: "c document",
			ts: "2026-11-05T00:00:00.000Z",
		});
		const model = await readConsole(
			store,
			config(),
			"project:a",
			NOW,
			null,
			"session",
		);
		expect(model.text).toContain('<here scope="project:a">');
		expect(model.text).toContain("[project:c,project:a]");
		expect(model.text).toContain("b top");
		expect(model.text).not.toContain("c unrelated");
		expect(model.text).not.toContain("c document");
		expect(model.budgets).toEqual({
			here: { used: 2, limit: 2 },
			directions: { used: 1, limit: 1 },
		});
		expect(model.scopes.every((row) => !("frontier" in row))).toBe(true);
	});

	it("gives the console fields of one note and the text of one range", () => {
		const store = newStore();
		addLive(store, 2);
		store
			.handle()
			.prepare(
				"UPDATE notes SET longform = 'document zero', session = 'sess', preset = 'preset', superseded_by = 'id-2026-11-10-project:a-0001' WHERE id = 'id-2026-11-10-project:a-0000'",
			)
			.run();
		const host = {
			store,
			config: config(),
			scopes: ["project:a" as ScopeKey],
			...BARE_FACTS,
		};
		const entry = consoleOpen(host, { target: "project:a#0" }, "project:a");
		expect(entry).toMatchObject({
			kind: "entry",
			addr: "project:a#0",
			pos: 0,
			body: "note 0",
			longform: "document zero",
			longformChars: 13,
			longformTruncated: false,
			noteKind: "fact",
			state: "live",
			session: "sess",
			preset: "preset",
			superseded_by: "id-2026-11-10-project:a-0001",
			supersedes: [],
		} satisfies Partial<ConsoleEntry>);
		const next = consoleOpen(host, { target: "project:a#1" }, "project:a");
		expect(next).toMatchObject({
			supersedes: ["id-2026-11-10-project:a-0000"],
		});
		const children = consoleOpen(
			host,
			{ target: "project:a#0-1" },
			"project:a",
		);
		expect(children).toMatchObject({
			kind: "children",
			text: "note 0\ndocument zero; note 1",
		} satisfies Partial<ConsoleChildren>);
		expect(children.kind === "children" ? children.children : []).toEqual([
			{
				addr: "project:a#0",
				ts_from: NOW,
				ts_to: NOW,
				text: "note 0",
				built: true,
				chars: 6,
			},
			{
				addr: "project:a#1",
				ts_from: NOW,
				ts_to: NOW,
				text: "note 1",
				built: true,
				chars: 6,
			},
		]);
	});
});

describe("note actions", () => {
	it("saves the given time, the links, and the review time", () => {
		const store = newStore();
		const host = actionHost(store);
		expect(
			consoleAction(
				host,
				{
					action: "note",
					body: "a fact",
					ts: "2026-11-01T09:30:00.000Z",
					refs: "doc:one\ndoc:two\nhttps://example.com/a,b",
					review_at: "2026-12-01T12:00:00.000Z",
				},
				"project:a",
			),
		).toEqual({ id: expect.any(String) });
		const row = opened(host, "project:a#0");
		expect(row.body).toBe("a fact");
		expect(row.ts).toBe("2026-11-01T09:30:00.000Z");
		expect(row.refs).toEqual(["doc:one", "doc:two", "https://example.com/a,b"]);
		expect(row.review_at).toBe("2026-12-01T12:00:00.000Z");
	});

	it("defaults the time to now and the review time to the policy", () => {
		const store = newStore();
		const host = actionHost(store);
		consoleAction(host, { action: "note", body: "no fields" }, "project:a");
		const row = opened(host, "project:a#0");
		expect(Number.isNaN(Date.parse(row.ts))).toBe(false);
		expect(row.refs).toEqual([]);
		const days =
			(Date.parse(row.review_at ?? "") - Date.parse(row.ts)) / DAY_MS;
		expect(Math.round(days)).toBe(host.config.review.note);
	});

	it("amends the content, the links, and the review time in one transaction", () => {
		const store = newStore();
		addNote(store, { pos: 0, body: "target" });
		addNote(store, { pos: 1, body: "own" });
		const host = actionHost(store);
		consoleAction(
			host,
			{
				action: "amend",
				target: "project:a#1",
				body: "own body",
				refs: "doc:one\ndoc:two",
				review_at: "2026-12-01T00:00:00.000Z",
				supersedes: "project:a#0",
			},
			"project:a",
		);
		const row = opened(host, "project:a#1");
		expect(row.body).toBe("own body");
		expect(row.refs).toEqual(["doc:one", "doc:two"]);
		expect(row.review_at).toBe("2026-12-01T00:00:00.000Z");
		expect(
			store
				.handle()
				.prepare(
					"SELECT state, superseded_by FROM notes WHERE id = 'id-2026-11-10-project:a-0000'",
				)
				.get(),
		).toEqual({ state: "hidden", superseded_by: row.id });
	});

	it("moves a note and supersedes a target of the destination scope", () => {
		const store = newStore();
		addNote(store, { scope: "project:b", pos: 0, body: "target" });
		addNote(store, { pos: 0, body: "own" });
		const host = actionHost(store);
		expect(
			consoleAction(
				host,
				{
					action: "amend",
					target: "project:a#0",
					dest: "project:b",
					body: "own body",
					supersedes: "project:b#0",
				},
				"project:a",
			),
		).toEqual({ ok: true });
		expect(
			store
				.handle()
				.prepare(
					"SELECT scope, body FROM notes WHERE id = 'id-2026-11-10-project:a-0000'",
				)
				.get(),
		).toEqual({ scope: "project:b", body: "own body" });
		expect(
			store
				.handle()
				.prepare(
					"SELECT state, superseded_by FROM notes WHERE id = 'id-2026-11-10-project:b-0000'",
				)
				.get(),
		).toEqual({
			state: "hidden",
			superseded_by: "id-2026-11-10-project:a-0000",
		});
	});

	it("refuses a supersede target of the source scope when the note moves", () => {
		const store = newStore();
		addNote(store, { pos: 0, body: "target" });
		addNote(store, { pos: 1, body: "own" });
		const host = actionHost(store);
		expect(() =>
			consoleAction(
				host,
				{
					action: "amend",
					target: "project:a#1",
					dest: "project:b",
					body: "own body",
					supersedes: "project:a#0",
				},
				"project:a",
			),
		).toThrow(/another scope/);
		expect(
			store
				.handle()
				.prepare(
					"SELECT scope, body FROM notes WHERE id = 'id-2026-11-10-project:a-0001'",
				)
				.get(),
		).toEqual({ scope: "project:a", body: "own" });
		expect(
			store
				.handle()
				.prepare(
					"SELECT state, superseded_by FROM notes WHERE id = 'id-2026-11-10-project:a-0000'",
				)
				.get(),
		).toEqual({ state: "live", superseded_by: null });
	});

	it("clears links and keeps a review time when no new date is supplied", () => {
		const store = newStore();
		addNote(store, {
			pos: 0,
			body: "body",
			refs: ["doc:one"],
			review_at: "2026-12-01T00:00:00.000Z",
		});
		const host = actionHost(store);
		consoleAction(
			host,
			{
				action: "amend",
				target: "project:a#0",
				body: "changed",
				refs: "",
				review_at: "",
			},
			"project:a",
		);
		const row = opened(host, "project:a#0");
		expect(row.body).toBe("changed");
		expect(row.refs).toEqual([]);
		expect(row.review_at).toBe("2026-12-01T00:00:00.000Z");
	});

	it("keeps the time, the links, and the review time that an amendment omits", () => {
		const store = newStore();
		addNote(store, {
			pos: 0,
			body: "body",
			ts: "2026-11-01T09:30:00.000Z",
			refs: ["doc:one"],
			review_at: "2026-12-01T00:00:00.000Z",
		});
		const host = actionHost(store);
		consoleAction(
			host,
			{ action: "amend", target: "project:a#0", body: "changed" },
			"project:a",
		);
		const row = opened(host, "project:a#0");
		expect(row.body).toBe("changed");
		expect(row.ts).toBe("2026-11-01T09:30:00.000Z");
		expect(row.refs).toEqual(["doc:one"]);
		expect(row.review_at).toBe("2026-12-01T00:00:00.000Z");
	});

	it("keeps the body and the document that an amendment omits", () => {
		const store = newStore();
		addNote(store, {
			pos: 0,
			body: "body",
			longform: "# Document\n\nText.",
		});
		const host = actionHost(store);
		consoleAction(
			host,
			{ action: "amend", target: "project:a#0", refs: "doc:one" },
			"project:a",
		);
		const kept = opened(host, "project:a#0");
		expect(kept.body).toBe("body");
		expect(kept.longform).toBe("# Document\n\nText.");
		expect(kept.refs).toEqual(["doc:one"]);
		consoleAction(
			host,
			{ action: "amend", target: "project:a#0", body: "changed" },
			"project:a",
		);
		const changed = opened(host, "project:a#0");
		expect(changed.body).toBe("changed");
		expect(changed.longform).toBe("# Document\n\nText.");
	});

	it("refuses a scope pattern as the destination of an amendment", () => {
		const store = newStore();
		addNote(store, { pos: 0, body: "own" });
		const host = actionHost(store);
		expect(() =>
			consoleAction(
				host,
				{ action: "amend", target: "project:a#0", dest: "project:*" },
				"project:a",
			),
		).toThrow(/The scope key is invalid/);
		const row = opened(host, "project:a#0");
		expect(row.scope).toBe("project:a");
	});

	it("keeps the stored text of an unchanged time", () => {
		const store = newStore();
		addNote(store, {
			pos: 0,
			body: "body",
			ts: "2026-11-01T12:30:00.000+03:00",
		});
		const host = actionHost(store);
		consoleAction(
			host,
			{
				action: "amend",
				target: "project:a#0",
				body: "changed",
				ts: "2026-11-01T12:30:00.000+03:00",
			},
			"project:a",
		);
		const row = opened(host, "project:a#0");
		expect(row.body).toBe("changed");
		expect(row.ts).toBe("2026-11-01T12:30:00.000+03:00");
		expect(row.pos).toBe(0);
	});

	it("keeps the slot of an amended note time", () => {
		const store = newStore();
		addNote(store, {
			pos: 0,
			body: "first",
			ts: "2026-11-01T00:00:00.000Z",
		});
		addNote(store, {
			pos: 1,
			body: "second",
			ts: "2026-11-02T00:00:00.000Z",
		});
		const host = actionHost(store);
		consoleAction(
			host,
			{
				action: "amend",
				target: "project:a#0",
				body: "first",
				ts: "2026-11-03T00:00:00.000Z",
			},
			"project:a",
		);
		const rows = store
			.handle()
			.prepare("SELECT body, ts FROM notes WHERE scope = ? ORDER BY id")
			.all("project:a");
		// The note time is a label, so the amended note keeps its slot.
		expect(rows.map((row) => row.body)).toEqual(["first", "second"]);
		expect(rows[0]?.ts).toBe("2026-11-03T00:00:00.000Z");
		expect(opened(host, "project:a#0").ts).toBe("2026-11-03T00:00:00.000Z");
	});

	it("refuses a malformed time and changes no row", () => {
		const store = newStore();
		const host = actionHost(store);
		expect(() =>
			consoleAction(
				host,
				{ action: "note", body: "bad", ts: "not-a-time" },
				"project:a",
			),
		).toThrow(/ISO 8601/);
		expect(() =>
			consoleAction(
				host,
				{ action: "note", body: "bad", review_at: "not-a-time" },
				"project:a",
			),
		).toThrow(/ISO 8601/);
		expect(() =>
			consoleAction(host, { action: "note", body: "bad", ts: 5 }, "project:a"),
		).toThrow(/must be text/);
		expect(rowCount(store)).toBe(0);
		addNote(store, { pos: 0, body: "kept" });
		expect(() =>
			consoleAction(
				host,
				{
					action: "amend",
					target: "project:a#0",
					body: "changed",
					review_at: "not-a-time",
				},
				"project:a",
			),
		).toThrow(/ISO 8601/);
		const row = opened(host, "project:a#0");
		expect(row.body).toBe("kept");
		expect(row.review_at).toBeNull();
	});

	it("keeps a saved note after the store opens again", () => {
		const dir = mkdtempSync(join(tmpdir(), "memlens-console-"));
		dirs.push(dir);
		const first = new Store(dir);
		consoleAction(
			actionHost(first),
			{
				action: "note",
				body: "stay",
				ts: "2026-11-01T09:30:00.000Z",
				refs: "doc:one",
				review_at: "2027-11-27T09:00:00.000Z",
			},
			"project:a",
		);
		first.close();
		const again = new Store(dir);
		const row = opened(actionHost(again), "project:a#0");
		expect(row.body).toBe("stay");
		expect(row.ts).toBe("2026-11-01T09:30:00.000Z");
		expect(row.refs).toEqual(["doc:one"]);
		expect(row.review_at).toBe("2027-11-27T09:00:00.000Z");
	});
});

describe("action route", () => {
	it("refuses a delete without the delete permission of the host", () => {
		const store = newStore();
		const host = actionHost(store);
		addNote(store, { pos: 0, body: "kept" });
		for (const action of ["delete", "scope-delete"]) {
			expect(() =>
				consoleActionRoute(
					host,
					{ action, target: "project:a#0", confirm: true },
					"project:a",
				),
			).toThrow(/delete permission/);
		}
		const states = store.handle().prepare("SELECT state FROM notes").all() as {
			readonly state: string;
		}[];
		expect(states).toEqual([{ state: "live" }]);
	});

	it("applies a delete with the permission and a confirmation", () => {
		const store = newStore();
		const host = { ...actionHost(store), allowDelete: true };
		addNote(store, { pos: 0, body: "gone" });
		expect(
			consoleActionRoute(
				host,
				{ action: "delete", target: "project:a#0", confirm: true },
				"project:a",
			),
		).toEqual({ ok: true });
		const states = store.handle().prepare("SELECT state FROM notes").all() as {
			readonly state: string;
		}[];
		expect(states).toEqual([{ state: "deleted" }]);
	});

	it("routes the compaction action to one job", () => {
		const store = newStore();
		const host = actionHost(store);
		expect(
			consoleActionRoute(host, { action: "compact" }, "project:a"),
		).toEqual({ inputs: [], job: "", copies: 0, joins: 0 });
	});

	it.each<readonly ScopeKey[]>([["project:a"], ["project:a", "project:b"]])(
		"keeps note positions in a compaction job with scopes %j",
		(...scopes) => {
			const store = newStore();
			const host = { ...actionHost(store), scopes };
			for (let pos = 0; pos < 4; pos += 1)
				addNote(store, { pos, body: `note ${pos}`, longform: `detail ${pos}` });
			const answer = consoleActionRoute(
				host,
				{ action: "compact" },
				"project:a",
			) as { job: string };
			for (let pos = 0; pos < 4; pos += 1)
				expect(answer.job).toContain(
					`#${pos} 2026-11-10\nnote ${pos}\ndetail ${pos}`,
				);
			expect(answer.job).not.toContain("[project:");
		},
	);

	it("answers the view with the host facts", async () => {
		const store = newStore();
		const host = {
			...actionHost(store),
			profiles: ["default"],
			path: "/mem/store",
			allowDelete: true,
		};
		const answer = await consoleViewAnswer(host, {}, "project:a");
		expect(answer.backend).toBe("sqlite");
		expect(answer.profiles).toEqual(["default"]);
		expect(answer.path).toBe("/mem/store");
		expect(answer.allowDelete).toBe(true);
	});
});

describe("selective SQL", () => {
	it("reads no scope outside the selected scope and the directions budget", async () => {
		const store = newStore();
		for (const pos of [0, 1, 2])
			addNote(store, {
				scope: "project:a",
				pos,
				body: `a${pos}`,
				ts: "2026-11-01T00:00:00.000Z",
			});
		addNote(store, {
			scope: "project:b",
			pos: 0,
			body: "b latest",
			ts: "2026-11-09T00:00:00.000Z",
		});
		addNote(store, {
			scope: "project:c",
			pos: 0,
			body: "c body",
			longform: "c document",
			ts: "2026-11-05T00:00:00.000Z",
		});
		const watch = watchSql(store);
		const model = await readConsole(store, config(), "project:a", NOW);
		expect(model.text).toContain("b latest");
		expect(model.text).not.toContain("c body");
		const content = watch.calls.filter((call) =>
			/\bpos\b|\bbody\b|\blongform\b|v_content/.test(call.sql),
		);
		expect(content.filter((call) => call.args.includes("project:c"))).toEqual(
			[],
		);
		const slots = watch.calls
			.filter((call) =>
				/SELECT id, state, ts, v_content, ROW_NUMBER/.test(call.sql),
			)
			.map((call) => call.args[0]);
		expect(slots.sort()).toEqual(["project:a", "project:b"]);
	});

	it("reads no document for a catalog of clean summaries", async () => {
		const store = newStore();
		addLive(store, 4);
		addNode(store, {
			level: 1,
			start: 0,
			summary: "pair one",
			a_key: leafKey("project:a", 0),
			b_key: leafKey("project:a", 1),
		});
		addNode(store, {
			level: 1,
			start: 2,
			summary: "pair two",
			a_key: leafKey("project:a", 2),
			b_key: leafKey("project:a", 3),
		});
		addNode(store, {
			level: 2,
			start: 0,
			summary: "all four",
			a_key: "build-1-0",
			b_key: "build-1-2",
		});
		const watch = watchSql(store);
		const model = await readConsole(
			store,
			config(),
			"project:a",
			NOW,
			null,
			"catalog",
		);
		expect(model.catalog).toEqual([
			{
				kind: "summary",
				range: { start: 0, level: 0 },
				from: NOW,
				to: NOW,
				summary: "all four",
			},
		]);
		expect(watch.sql.some((sql) => /FROM nodes/.test(sql))).toBe(true);
		expect(watch.sql.filter((sql) => /\blongform\b/i.test(sql))).toEqual([]);
		expect(watch.sql.filter((sql) => /select \*/i.test(sql))).toEqual([]);
		expect(
			watch.sql.filter((sql) => /FROM notes/.test(sql) && /\bbody\b/.test(sql)),
		).toEqual([]);
	});

	it("reads only the review columns of the due and next rows", async () => {
		const store = newStore();
		addNote(store, {
			pos: 0,
			body: "due",
			longform: "document",
			review_at: "2026-11-01",
		});
		const watch = watchSql(store);
		const model = await readConsole(
			store,
			config(),
			"project:a",
			NOW,
			null,
			"review",
		);
		expect(model.review?.map((record) => record.body)).toEqual(["due"]);
		expect(
			watch.sql.filter(
				(sql) => /\blongform\b/i.test(sql) || /select \*/i.test(sql),
			),
		).toEqual([]);
		expect(watch.sql.some((sql) => /review_at/.test(sql))).toBe(true);
	});

	it("reads only the hit columns of a search", () => {
		const store = newStore();
		addNote(store, { pos: 0, body: "needle here", longform: "document" });
		const watch = watchSql(store);
		const hits = consoleSearch(
			{ store, config: config(), scopes: ["project:a"], ...BARE_FACTS },
			{ query: "needle", limit: "5" },
		);
		expect(hits.map((hit) => hit.body)).toEqual(["needle here"]);
		expect(watch.sql.filter((sql) => /select \*/i.test(sql))).toEqual([]);
		const reads = watch.sql.filter((sql) => /FROM (notes|fts)/.test(sql));
		expect(reads.length).toBeGreaterThan(0);
		expect(reads.every((sql) => /LIMIT/i.test(sql))).toBe(true);
	});

	it("takes the fields of one find filter", () => {
		const store = newStore();
		addNote(store, {
			pos: 0,
			kind: "task",
			body: "task one",
			ts: "2026-11-01T12:00:00.000Z",
		});
		addNote(store, {
			pos: 1,
			kind: "task",
			body: "task two",
			ts: "2026-11-05T12:00:00.000Z",
		});
		addNote(store, {
			pos: 2,
			body: "fact one",
			ts: "2026-11-06T12:00:00.000Z",
		});
		const host = {
			store,
			config: config(),
			scopes: ["project:a", "project:b"],
			...BARE_FACTS,
		};
		const bodies = (fields: Record<string, string>) =>
			consoleSearch(host, fields).map((hit) => hit.body);
		// An absent field imposes no limit, and a day bound covers that whole day.
		expect(bodies({})).toEqual(["fact one", "task two", "task one"]);
		expect(bodies({ scopes: "project:b" })).toEqual([]);
		expect(bodies({ kinds: "task,fact", until: "2026-11-05" })).toEqual([
			"task two",
			"task one",
		]);
		expect(bodies({ kinds: "task", limit: "1" })).toEqual(["task two"]);
		expect(bodies({ due: "1" })).toEqual([]);
		expect(() => consoleSearch(host, { scopes: "person:x" })).toThrow(
			/outside this profile/,
		);
		expect(() => consoleSearch(host, { kinds: "task,urgent" })).toThrow(
			/kind is unknown/,
		);
		expect(() => consoleSearch(host, { limit: "five" })).toThrow(
			/whole number/,
		);
	});

	it("gives no hit when the profile holds no visible scope", () => {
		const store = newStore();
		addNote(store, { pos: 0, body: "foreign fact" });
		const hits = consoleSearch(
			{ store, config: config(), scopes: [], ...BARE_FACTS },
			{},
		);
		expect(hits).toEqual([]);
	});
});
