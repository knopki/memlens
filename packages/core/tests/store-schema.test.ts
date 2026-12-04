/**
 * Tests of the store clock, the schema, and the schema migration.
 *
 * #region moduleContract
 * @modulecontract
 * @purpose Prove the clock order, the schema invariants, and the migration steps under the real SQLite engine.
 * @scope The clock rules, the open, the meta rows, the index flavor, the note column list, the migration steps, and the kind check.
 * @keywords test, clock, schema, migration, version, kind
 * #endregion moduleContract
 */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, describe, it } from "vitest";
import { formatVersion, parseVersion, tick } from "../src/store/clock.js";
import { ulidToUuid } from "../src/store/legacy-id.js";
import { NOTE_COLUMN_LIST } from "../src/store/rows.js";
import { openDatabase, SCHEMA_VERSION } from "../src/store/schema.js";
import { MemlensError } from "../src/types/errors.js";

const dirs: string[] = [];
afterAll(() => {
	for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function storePath(): string {
	const dir = mkdtempSync(join(tmpdir(), "memlens-"));
	dirs.push(dir);
	return join(dir, "memlens.db");
}

function tables(db: DatabaseSync): string[] {
	return db
		.prepare(
			"SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
		)
		.all()
		.map((row) => String(row.name));
}

function version(db: DatabaseSync): string | undefined {
	const row = db
		.prepare("SELECT value FROM meta WHERE key = 'schema_version'")
		.get();
	return row === undefined ? undefined : String(row.value);
}

function bodies(db: DatabaseSync): string[] {
	return db
		.prepare("SELECT body FROM notes ORDER BY n")
		.all()
		.map((row) => String(row.body));
}

function addNote(db: DatabaseSync, pos: number, body: string): void {
	db.prepare(
		"INSERT INTO notes (id, scope, state, kind, body, ts, created_at, modified_at, v, v_content) VALUES (?, 'p:x', 'live', 'note', ?, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', 'a', 'a')",
	).run(`note-${String(pos).padStart(6, "0")}`, body);
	const n = Number(db.prepare("SELECT last_insert_rowid() AS n").get()?.n ?? 0);
	db.prepare("INSERT INTO fts (rowid, body, longform) VALUES (?, ?, NULL)").run(
		n,
		body,
	);
}

function schemaOf(db: DatabaseSync): string[] {
	return db
		.prepare(
			"SELECT name, type, sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY name, type",
		)
		.all()
		.map(
			(row) =>
				`${String(row.type)} ${String(row.name)}: ${String(row.sql).replace(/\s+/g, " ")}`,
		);
}

function versionRefused(error: unknown): boolean {
	return (
		error instanceof MemlensError &&
		error.code === "Data" &&
		/version/i.test(error.message)
	);
}

// #region FUNC_test_clock
/**
 * @purpose Prove that a local write outranks each version that the store has seen.
 * @invariants A backward clock jump changes no order. Equal physical time still gives a greater version.
 */
describe("clock", () => {
	it("orders a local write above a received version with a later wall clock", () => {
		const store = { physical: 0, counter: 0, store: "aaa" };
		const remote = formatVersion({
			physical: 9_999_999_999_999,
			counter: 0,
			store: "zzz",
		});
		const local = tick(parseVersion(remote) ?? store, 1_500);
		assert.ok(local.version > remote, `${local.version} > ${remote}`);
	});

	it("keeps the order after a backward clock jump", () => {
		const store = { physical: 0, counter: 0, store: "aaa" };
		const first = tick(store, 5_000);
		const second = tick(first.state, 1_000);
		assert.ok(second.version > first.version);
	});

	it("reads its own output", () => {
		const state = { physical: 1_700_000_000_000, counter: 7, store: "s" };
		assert.deepEqual(parseVersion(formatVersion(state)), state);
	});
});
// #endregion FUNC_test_clock

// #region FUNC_test_schema
/**
 * @purpose Prove the schema of a new store and the index flavor.
 */
describe("schema", () => {
	it("creates each table and the meta rows", () => {
		const db = openDatabase(storePath(), "en");
		const names = tables(db);
		for (const table of ["meta", "notes", "nodes", "proposals", "journal"]) {
			assert.ok(names.includes(table), `missing ${table}`);
		}
		assert.equal(version(db), String(SCHEMA_VERSION));
		assert.equal(db.prepare("PRAGMA secure_delete").get()?.secure_delete, 1);
		db.close();
	});

	it("keeps a fresh store at the baseline version across a reopen", () => {
		const path = storePath();
		const first = openDatabase(path, "en");
		addNote(first, 0, "kept across the open");
		const store = first
			.prepare("SELECT value FROM meta WHERE key = 'store_id'")
			.get()?.value;
		first.close();
		const second = openDatabase(path, "en");
		assert.equal(version(second), String(SCHEMA_VERSION));
		assert.deepEqual(bodies(second), ["kept across the open"]);
		assert.equal(
			second.prepare("SELECT value FROM meta WHERE key = 'store_id'").get()
				?.value,
			store,
		);
		second.close();
	});

	it("keeps the note column list in step with the table", () => {
		const db = openDatabase(storePath(), "en");
		const columns = db
			.prepare("PRAGMA table_info(notes)")
			.all()
			.map((row) => String(row.name));
		db.close();
		// A schema column that the list misses drops data on an import, so the test pins the two.
		// A column move changes the physical order, so the test compares the sets.
		assert.deepEqual([...columns].sort(), ["n", ...NOTE_COLUMN_LIST].sort());
		// The slot is computed from the rows, so the table holds no slot column.
		assert.equal(columns.includes("pos"), false);
	});

	it("indexes the note order and keeps the two partial indexes", () => {
		const db = openDatabase(storePath(), "en");
		const indexes = db
			.prepare(
				"SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'notes' AND sql IS NOT NULL ORDER BY name",
			)
			.all()
			.map((row) => String(row.name));
		db.close();
		assert.deepEqual(indexes, ["notes_dedupe", "notes_due", "notes_order"]);
	});

	it("rebuilds the notes table of an older store and keeps each row and the index", () => {
		const path = storePath();
		const old = new DatabaseSync(path);
		old.exec(`
			CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
			CREATE TABLE notes (
				n             INTEGER PRIMARY KEY,
				id            TEXT NOT NULL UNIQUE,
				scope         TEXT NOT NULL,
				pos           INTEGER NOT NULL,
				state         TEXT NOT NULL CHECK (state IN ('live','hidden','deleted')),
				cleared       INTEGER NOT NULL DEFAULT 0 CHECK (cleared IN (0,1)),
				kind          TEXT NOT NULL DEFAULT 'note'
					CHECK (kind IN ('decision','preference','fact','gotcha','task','note')),
				body          TEXT NOT NULL DEFAULT '',
				longform      TEXT,
				refs          TEXT NOT NULL DEFAULT '[]',
				superseded_by TEXT,
				ts            TEXT NOT NULL,
				created_at    TEXT NOT NULL,
				modified_at   TEXT NOT NULL,
				review_at     TEXT,
				reviewed_at   TEXT,
				session       TEXT NOT NULL DEFAULT '',
				turn          TEXT NOT NULL DEFAULT '',
				preset        TEXT NOT NULL DEFAULT '',
				v             TEXT NOT NULL,
				v_content     TEXT NOT NULL,
				v_review      TEXT,
				CHECK (cleared = 0 OR (state = 'deleted' AND body = '' AND longform IS NULL)),
				UNIQUE (scope, pos)
			);
			CREATE INDEX notes_dedupe ON notes (scope, body) WHERE state = 'live';
			CREATE INDEX notes_due ON notes (review_at)
				WHERE state = 'live' AND review_at IS NOT NULL;
			CREATE VIRTUAL TABLE fts USING fts5(
				body, longform, content = 'notes', content_rowid = 'n',
				tokenize = 'porter unicode61 remove_diacritics 1'
			);
			INSERT INTO meta (key, value) VALUES ('schema_version', '5');
			INSERT INTO meta (key, value) VALUES ('store_id', 'store-old');
			INSERT INTO meta (key, value) VALUES ('fts_tokenizer', 'porter unicode61 remove_diacritics 1');
		`);
		const insert = old.prepare(
			"INSERT INTO notes (id, scope, pos, state, cleared, kind, body, ts, created_at, modified_at, v, v_content) VALUES (?, 'p:x', ?, ?, ?, 'note', ?, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', 'a', 'a')",
		);
		insert.run("note-a", 0, "live", 0, "the bicycle fact");
		insert.run("note-b", 1, "hidden", 0, "the hidden fact");
		insert.run("note-c", 2, "deleted", 1, "");
		old.exec(
			"INSERT INTO fts (rowid, body, longform) SELECT n, body, longform FROM notes WHERE state = 'live' AND cleared = 0",
		);
		old.close();

		const upgraded = openDatabase(path, "en");
		assert.equal(version(upgraded), String(SCHEMA_VERSION));
		assert.deepEqual(
			upgraded
				.prepare("SELECT id, scope, state, cleared FROM notes ORDER BY id")
				.all()
				.map((row) => ({ ...row })),
			[
				{ id: "note-a", scope: "p:x", state: "live", cleared: 0 },
				{ id: "note-b", scope: "p:x", state: "hidden", cleared: 0 },
				{ id: "note-c", scope: "p:x", state: "deleted", cleared: 1 },
			],
		);
		assert.ok(
			upgraded
				.prepare("PRAGMA table_info(notes)")
				.all()
				.every((row) => row.name !== "pos"),
		);
		// The index table binds to the rebuilt notes table by name and keeps `n`.
		assert.deepEqual(
			upgraded
				.prepare("SELECT rowid FROM fts WHERE fts MATCH 'bicycle'")
				.all()
				.map((row) => Number(row.rowid)),
			[
				Number(
					upgraded.prepare("SELECT n FROM notes WHERE id = 'note-a'").get()?.n,
				),
			],
		);
		upgraded.close();
	});

	it("rebuilds the index when the language key names another tokenizer", () => {
		const path = storePath();
		const first = openDatabase(path, "en");
		addNote(first, 0, "東京の会議");
		first.close();
		const second = openDatabase(path, "zh");
		const tokenizer = second
			.prepare("SELECT value FROM meta WHERE key = 'fts_tokenizer'")
			.get()?.value;
		assert.match(String(tokenizer), /trigram/);
		const hits = second
			.prepare("SELECT rowid FROM fts WHERE fts MATCH ?")
			.all("東京の");
		assert.equal(hits.length, 1, "the rebuilt index holds the stored note");
		second.close();
	});
});
// #endregion FUNC_test_schema

// #region FUNC_test_migration
/**
 * @purpose Prove each migration step and the refusal of a store of an unknown version.
 * @invariants A step sees the version that the step before it wrote. A failed step leaves no change.
 */
describe("migration", () => {
	it("applies the steps when it creates a new store", () => {
		const db = openDatabase(storePath(), "en", [
			(step: DatabaseSync) => step.exec("CREATE TABLE test_change (id TEXT)"),
		]);
		assert.equal(version(db), "3");
		assert.equal(tables(db).includes("test_change"), true);
		db.close();
	});

	it("applies each step in order and keeps the rows", () => {
		const path = storePath();
		const db = openDatabase(path, "en", []);
		addNote(db, 0, "first fact");
		addNote(db, 1, "second fact");
		const store = db
			.prepare("SELECT value FROM meta WHERE key = 'store_id'")
			.get()?.value;
		const notes = db
			.prepare("SELECT id, scope, body FROM notes ORDER BY id")
			.all();
		db.close();
		const seen: Array<string | undefined> = [];
		const migrations = [
			(step: DatabaseSync) => {
				seen.push(version(step));
				step.exec("ALTER TABLE notes ADD COLUMN tag TEXT NOT NULL DEFAULT ''");
			},
			(step: DatabaseSync) => {
				seen.push(version(step));
				step.exec("UPDATE notes SET tag = 'kept'");
				step.exec("CREATE TABLE tags (name TEXT PRIMARY KEY)");
			},
		];
		const upgraded = openDatabase(path, "en", migrations);
		assert.deepEqual(seen, ["2", "3"]);
		assert.equal(version(upgraded), "4");
		assert.deepEqual(
			upgraded.prepare("SELECT id, scope, body FROM notes ORDER BY id").all(),
			notes,
		);
		assert.deepEqual(
			upgraded
				.prepare("SELECT tag FROM notes ORDER BY n")
				.all()
				.map((row) => String(row.tag)),
			["kept", "kept"],
		);
		assert.equal(tables(upgraded).includes("tags"), true);
		upgraded.close();

		const reopened = openDatabase(path, "en", migrations);
		assert.equal(version(reopened), "4");
		assert.deepEqual(bodies(reopened), ["first fact", "second fact"]);
		assert.equal(
			reopened.prepare("SELECT value FROM meta WHERE key = 'store_id'").get()
				?.value,
			store,
		);
		assert.deepEqual(seen, ["2", "3"]);
		reopened.close();
	});

	it("rolls back every applied step when a step fails", () => {
		const path = storePath();
		const db = openDatabase(path, "en", []);
		addNote(db, 0, "keep me");
		db.close();
		const boom = new Error("step two failed");
		const migrations = [
			(step: DatabaseSync) => {
				step.exec("CREATE TABLE first_step (k TEXT PRIMARY KEY)");
				step.exec("ALTER TABLE notes ADD COLUMN tag TEXT NOT NULL DEFAULT ''");
			},
			() => {
				throw boom;
			},
		];
		assert.throws(
			() => openDatabase(path, "en", migrations),
			(error: unknown) => error === boom,
		);
		const restored = openDatabase(path, "en", []);
		assert.equal(version(restored), "2");
		assert.equal(tables(restored).includes("first_step"), false);
		assert.throws(
			() => restored.prepare("SELECT tag FROM notes").get(),
			/no such column/i,
		);
		assert.deepEqual(bodies(restored), ["keep me"]);
		restored.close();

		const retried = openDatabase(path, "en", [
			(step: DatabaseSync) =>
				step.exec("CREATE TABLE first_step (k TEXT PRIMARY KEY)"),
		]);
		assert.equal(version(retried), "3");
		assert.equal(tables(retried).includes("first_step"), true);
		retried.close();
	});

	it("widens the kind check and keeps each row with its index row", () => {
		const path = storePath();
		const db = openDatabase(path, "en", []);
		assert.equal(version(db), "2");
		addNote(db, 0, "the first fact");
		addNote(db, 1, "the second fact");
		const rows = db
			.prepare("SELECT n, id, kind, body FROM notes ORDER BY id")
			.all();
		db.close();

		const upgraded = openDatabase(path, "en");
		assert.equal(version(upgraded), String(SCHEMA_VERSION));
		assert.deepEqual(
			upgraded.prepare("SELECT n, id, kind, body FROM notes ORDER BY id").all(),
			rows,
		);
		// The step leaves no extra table, and the schema matches a store of a newer build.
		assert.deepEqual(
			schemaOf(upgraded),
			schemaOf(openDatabase(`${path}.fresh`, "en")),
		);
		// The open sets the journal mode before the schema work, so a rename step leaves no lock.
		assert.equal(
			upgraded.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get()?.busy,
			0,
		);

		// The search index still points at the row, because the step keeps `n`.
		const second = Number(rows[1]?.n);
		assert.deepEqual(
			upgraded
				.prepare("SELECT rowid FROM fts WHERE fts MATCH 'second'")
				.all()
				.map((row) => Number(row.rowid)),
			[second],
		);

		const write = upgraded.prepare(
			"INSERT INTO notes (id, scope, state, kind, body, ts, created_at, modified_at, v, v_content) VALUES (?, 'p:x', 'live', ?, 'a body', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', 'a', 'a')",
		);
		write.run("note-gotcha", "gotcha");
		assert.equal(
			upgraded.prepare("SELECT kind FROM notes WHERE id = 'note-gotcha'").get()
				?.kind,
			"gotcha",
		);
		assert.throws(() => write.run("note-unknown", "rumour"), /constraint/i);
		upgraded.close();
	});

	it("removes proposal expiry and preserves open and closed rows on old stores", () => {
		for (const legacyVersion of [2, 4]) {
			const path = storePath();
			const db =
				legacyVersion === 2
					? openDatabase(path, "en", [])
					: openDatabase(path, "en");
			if (legacyVersion === 4) {
				db.exec(`
					ALTER TABLE proposals ADD COLUMN expires_at TEXT NOT NULL DEFAULT '';
					CREATE INDEX proposals_expiry ON proposals (expires_at) WHERE closed = 0;
					UPDATE meta SET value = '4' WHERE key = 'schema_version';
				`);
			}
			const insert = db.prepare(
				"INSERT INTO proposals (id, scope, op, payload, created_at, expires_at, closed) VALUES (?, 'p:x', 'note', ?, '2000-01-01', '2000-02-01', ?)",
			);
			for (const closed of [0, 1, 2, 3])
				insert.run(`proposal-${closed}`, closed === 0 ? "{}" : "", closed);
			db.close();

			const upgraded = openDatabase(path, "en");
			assert.equal(version(upgraded), String(SCHEMA_VERSION));
			assert.equal(
				upgraded
					.prepare(
						"SELECT name FROM sqlite_master WHERE name = 'proposals_expiry'",
					)
					.get(),
				undefined,
			);
			assert.ok(
				upgraded
					.prepare("PRAGMA table_info(proposals)")
					.all()
					.every((row) => row.name !== "expires_at"),
			);
			assert.deepEqual(
				upgraded
					.prepare("SELECT id, payload, closed FROM proposals ORDER BY id")
					.all()
					.map((row) => ({ ...row })),
				[
					{ id: "proposal-0", payload: "{}", closed: 0 },
					{ id: "proposal-1", payload: "", closed: 1 },
					{ id: "proposal-2", payload: "", closed: 2 },
					{ id: "proposal-3", payload: "", closed: 2 },
				],
			);
			upgraded.close();
			const reopened = openDatabase(path, "en");
			assert.equal(version(reopened), String(SCHEMA_VERSION));
			reopened.close();
		}
	});

	it("refuses a newer and a malformed version at open before the schema work", () => {
		for (const stored of ["1", "99", "two", "missing"]) {
			const path = storePath();
			const db = openDatabase(path, "en", []);
			addNote(db, 0, "written by the older build");
			db.exec("DROP TABLE proposals");
			db.exec("PRAGMA journal_mode = DELETE");
			if (stored === "missing") {
				db.prepare("DELETE FROM meta WHERE key = 'schema_version'").run();
			} else {
				db.prepare(
					"UPDATE meta SET value = ? WHERE key = 'schema_version'",
				).run(stored);
			}
			db.close();
			let ran = false;
			assert.throws(
				() =>
					openDatabase(path, "en", [
						() => {
							ran = true;
						},
					]),
				versionRefused,
				`version ${stored}`,
			);
			assert.equal(ran, false);

			// The refused open creates no table and loses no row.
			const reopened = new DatabaseSync(path);
			assert.equal(tables(reopened).includes("proposals"), false);
			assert.equal(
				reopened.prepare("PRAGMA journal_mode").get()?.journal_mode,
				"delete",
			);
			assert.equal(
				version(reopened),
				stored === "missing" ? undefined : stored,
			);
			assert.deepEqual(bodies(reopened), ["written by the older build"]);
			reopened.close();
		}
	});

	it("converts the legacy ids at open and rewrites each reference", () => {
		const path = storePath();
		const db = openDatabase(path, "en");
		const first = "01M7BG8C2B17RAMWF1HSCVTNBC";
		const second = "01M7BG9PEEXTGFJD7S0X4E04NF";
		const insert = db.prepare(
			"INSERT INTO notes (id, scope, state, kind, body, ts, created_at, modified_at, v, v_content) VALUES (?, 'p:x', 'live', 'note', ?, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', 'a', 'a')",
		);
		insert.run(first, "first body");
		const n = Number(
			db.prepare("SELECT last_insert_rowid() AS n").get()?.n ?? 0,
		);
		db.prepare(
			"INSERT INTO fts (rowid, body, longform) VALUES (?, ?, NULL)",
		).run(n, "first body");
		insert.run(second, "second body");
		db.prepare("UPDATE notes SET superseded_by = ? WHERE id = ?").run(
			second,
			first,
		);
		db.prepare(
			"INSERT INTO journal (at, store, op, target, scope) VALUES ('2026-01-01T00:00:00.000Z', 's', 'note', ?, 'p:x')",
		).run(first);
		db.prepare(
			"INSERT INTO proposals (id, scope, op, target, payload, created_at) VALUES ('prop-1', 'p:x', 'hide', ?, '', '2026-01-01T00:00:00.000Z')",
		).run(second);
		db.prepare(
			"INSERT INTO proposals (id, scope, op, target, payload, created_at) VALUES ('prop-2', 'p:x', 'note', NULL, ?, '2026-01-01T00:00:00.000Z')",
		).run(
			JSON.stringify({
				body: "third body",
				kind: "note",
				scope: "p:x",
				supersedes: [first],
			}),
		);
		db.prepare(
			"UPDATE meta SET value = '6' WHERE key = 'schema_version'",
		).run();
		db.close();

		const upgraded = openDatabase(path, "en");
		assert.equal(version(upgraded), String(SCHEMA_VERSION));
		const rows = upgraded
			.prepare("SELECT id, superseded_by FROM notes ORDER BY id")
			.all() as Array<{ id: string; superseded_by: string | null }>;
		assert.equal(rows.length, 2);
		assert.equal(rows[0]?.id, ulidToUuid(first));
		assert.equal(rows[1]?.id, ulidToUuid(second));
		assert.equal(rows[0]?.superseded_by, ulidToUuid(second));
		assert.equal(
			Number(
				upgraded
					.prepare("SELECT COUNT(*) AS c FROM journal WHERE target = ?")
					.get(ulidToUuid(first))?.c,
			),
			1,
		);
		assert.equal(
			Number(
				upgraded
					.prepare("SELECT COUNT(*) AS c FROM proposals WHERE target = ?")
					.get(ulidToUuid(second))?.c,
			),
			1,
		);
		const proposed = JSON.parse(
			String(
				upgraded
					.prepare("SELECT payload FROM proposals WHERE id = 'prop-2'")
					.get()?.payload,
			),
		) as { supersedes: string[] };
		assert.deepEqual(proposed.supersedes, [ulidToUuid(first)]);
		assert.deepEqual(
			upgraded
				.prepare("SELECT rowid FROM fts WHERE fts MATCH 'first'")
				.all()
				.map((row) => Number(row.rowid)),
			[n],
		);
		upgraded.close();
	});

	it("refuses a database that holds tables but no meta", () => {
		const path = storePath();
		const raw = new DatabaseSync(path);
		raw.exec("CREATE TABLE rows_of_another_store (k TEXT PRIMARY KEY)");
		raw.close();
		assert.throws(
			() => openDatabase(path, "en"),
			(error: unknown) =>
				error instanceof MemlensError && error.code === "Data",
		);
		const reopened = new DatabaseSync(path);
		assert.deepEqual(tables(reopened), ["rows_of_another_store"]);
		reopened.close();
	});
});
// #endregion FUNC_test_migration
