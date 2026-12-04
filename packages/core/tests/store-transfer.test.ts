/**
 * #region moduleContract
 * @modulecontract
 * @purpose Prove the transfer text, the five merge channels, the note order of one import, and the
 *   convergence of two stores.
 * @scope Export and import into real SQLite stores and raw SQL fixtures.
 * @invariants Each test builds its own store directory and removes it at the end.
 * #endregion moduleContract
 */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterAll, describe, it } from "vitest";
import { uuidV7Text } from "../src/domain/uuid.js";
import { formatVersion } from "../src/store/clock.js";
import { ulidToUuid } from "../src/store/legacy-id.js";
import { note } from "../src/store/notes.js";
import { RANKED_NOTE_COLUMNS } from "../src/store/rows.js";
import { setMeta } from "../src/store/schema.js";
import { Store } from "../src/store/store.js";
import { exportLines, importLines } from "../src/store/transfer.js";
import { FORMAT, rowLine } from "../src/store/transfer-format.js";
import { MemlensError } from "../src/types/errors.js";
import type { ScopeKey } from "../src/types/primitives.js";

const dirs: string[] = [];

// #region FUNC_test_fixtureId
/**
 * Give the id of one fixture: a version 7 UUID with the name packed into its sequence and its tail,
 * so the id order equals the name order.
 */
function fixtureId(name: string): string {
	const seq =
		((name.charCodeAt(0) || 0) << 24) |
		((name.charCodeAt(1) || 0) << 16) |
		((name.charCodeAt(2) || 0) << 8) |
		(name.charCodeAt(3) || 0);
	const tail = new Uint8Array(6);
	for (let index = 0; index < 5; index++)
		tail[1 + index] = name.charCodeAt(4 + index) || 0;
	return uuidV7Text(1_760_000_000_000, seq, tail);
}
// #endregion FUNC_test_fixtureId

const stores: Store[] = [];

afterAll(() => {
	for (const store of stores) store.close();
	for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function makeStore(): Store {
	const dir = mkdtempSync(join(tmpdir(), "memlens-transfer-"));
	dirs.push(dir);
	const store = new Store(dir, "en");
	stores.push(store);
	return store;
}

function version(tick: number, store = "fixture-store"): string {
	return formatVersion({
		physical: 1_700_000_000_000 + tick,
		counter: 0,
		store,
	});
}

function setClock(store: Store, value: string): void {
	setMeta(store.handle(), "clock", value);
}

/** The fields of one raw SQL fixture note. */
interface Fixture {
	id: string;
	ts: string;
	scope?: string;
	state?: "live" | "hidden" | "deleted";
	cleared?: boolean;
	kind?: string;
	body?: string;
	longform?: string | null;
	refs?: string[];
	superseded_by?: string | null;
	session?: string;
	turn?: string;
	preset?: string;
	review_at?: string | null;
	reviewed_at?: string | null;
	created_at?: string;
	modified_at?: string;
	v: string;
	v_content?: string;
	v_review?: string | null;
}

const INSERT_NOTE = `INSERT INTO notes
	(id, scope, state, cleared, kind, body, longform, refs, superseded_by, ts,
	 created_at, modified_at, review_at, reviewed_at, session, turn, preset, v, v_content, v_review)
	VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

// #region FUNC_test_addNote
/**
 * @purpose Insert one raw note row with its index row, as the write path would.
 * @invariants A live row without cleared content enters the index.
 */
function addNote(db: DatabaseSync, fixture: Fixture): void {
	const scope = fixture.scope ?? "p:x";
	const state = fixture.state ?? "live";
	const cleared = fixture.cleared ?? false;
	db.prepare(INSERT_NOTE).run(
		fixture.id,
		scope,
		state,
		cleared ? 1 : 0,
		fixture.kind ?? "note",
		fixture.body ?? "",
		fixture.longform ?? null,
		JSON.stringify(fixture.refs ?? []),
		fixture.superseded_by ?? null,
		fixture.ts,
		fixture.created_at ?? fixture.ts,
		fixture.modified_at ?? fixture.ts,
		fixture.review_at ?? null,
		fixture.reviewed_at ?? null,
		fixture.session ?? "",
		fixture.turn ?? "",
		fixture.preset ?? "",
		fixture.v,
		fixture.v_content ?? fixture.v,
		fixture.v_review ?? null,
	);
	if (state === "live" && !cleared) {
		const row = db.prepare("SELECT n FROM notes WHERE id = ?").get(fixture.id);
		db.prepare("INSERT INTO fts (rowid, body, longform) VALUES (?, ?, ?)").run(
			Number(row?.n ?? 0),
			fixture.body ?? "",
			fixture.longform ?? null,
		);
	}
}
// #endregion FUNC_test_addNote

function dump(store: Store): Record<string, unknown>[] {
	return store
		.handle()
		.prepare("SELECT * FROM notes ORDER BY id")
		.all()
		.map((row) => ({ ...row }));
}

function withoutLocal(
	rows: readonly Record<string, unknown>[],
): Record<string, unknown>[] {
	return rows.map(({ n, ...rest }) => rest);
}

// #region FUNC_test_exportImport
/**
 * @purpose Prove that one export reproduces each note row and that a repeat import changes nothing.
 */
describe("transfer of a full store", () => {
	it("reproduces the rows of an empty store", () => {
		const source = makeStore();
		const target = makeStore();
		const db = source.handle();
		addNote(db, {
			id: fixtureId("a1"),
			ts: "2026-01-01T00:00:00.000Z",
			scope: "p:x",
			kind: "fact",
			body: "alpha body",
			longform: "alpha longform",
			refs: ["r1", "r2"],
			session: "sess-1",
			turn: "turn-1",
			preset: "preset-1",
			review_at: "2026-02-01T00:00:00.000Z",
			v: version(1),
		});
		addNote(db, {
			id: fixtureId("a2"),
			ts: "2026-01-02T00:00:00.000Z",
			scope: "p:x",
			state: "hidden",
			body: "hidden body",
			v: version(2),
		});
		addNote(db, {
			id: fixtureId("a3"),
			ts: "2026-01-03T00:00:00.000Z",
			scope: "p:x",
			state: "deleted",
			cleared: true,
			body: "",
			v: version(4),
			v_content: version(3),
		});
		addNote(db, {
			id: fixtureId("b1"),
			ts: "2026-01-01T00:00:00.000Z",
			scope: "p:y",
			body: "second scope",
			v: version(5),
		});
		setClock(source, version(5));
		const lines = exportLines(source);
		assert.equal(lines.length, 5);
		const result = importLines(target, lines);
		assert.equal(result.applied, 4);
		assert.equal(result.merged, 0);
		const copied = dump(target);
		assert.deepEqual(
			copied.map((row) => row.id),
			[fixtureId("a1"), fixtureId("a2"), fixtureId("a3"), fixtureId("b1")],
		);
		assert.deepEqual(
			copied.map((row) => row.state),
			["live", "hidden", "deleted", "live"],
		);
		assert.deepEqual(
			copied.map((row) => row.body),
			["alpha body", "hidden body", "", "second scope"],
		);
		assert.deepEqual(
			dump(source).map(({ n, ...rest }) => rest),
			dump(target).map(({ n, ...rest }) => rest),
		);
	});

	it("changes no note row on a second import of the same file", () => {
		const source = makeStore();
		const target = makeStore();
		const db = source.handle();
		addNote(db, {
			id: fixtureId("a1"),
			ts: "2026-01-01T00:00:00.000Z",
			body: "alpha",
			v: version(1),
		});
		addNote(db, {
			id: fixtureId("a2"),
			ts: "2026-01-02T00:00:00.000Z",
			body: "beta",
			v: version(2),
		});
		setClock(source, version(2));
		const lines = exportLines(source);
		importLines(target, lines);
		const before = dump(target);
		const result = importLines(target, lines);
		const after = dump(target);
		assert.equal(result.applied, 0);
		assert.equal(result.merged, 0);
		assert.equal(result.lost, 0);
		assert.equal(result.keptLocal, 0);
		assert.deepEqual(after, before);
	});
});
// #endregion FUNC_test_exportImport

// #region FUNC_test_validation
/**
 * @purpose Prove that a malformed file fails before the store writes one row.
 * @invariants A bad format, an invalid note, and a repeated id each raise a data error.
 */
describe("file validation", () => {
	it("refuses another format number", () => {
		const file = [JSON.stringify({ format: 3 })];
		assert.throws(
			() => importLines(makeStore(), file),
			(error) => error instanceof MemlensError && error.code === "Data",
		);
	});

	it("refuses a format 1 file with an id that is not a ULID", () => {
		const file = legacyFileOf([
			{ id: "note-1", ts: "2026-01-01T00:00:00.000Z", v: version(1) },
		]);
		assert.throws(
			() => importLines(makeStore(), file),
			/A note id of the file is not a ULID\./,
		);
	});

	it("refuses a note with a scope key that is not valid", () => {
		const file = fileOf([
			{
				id: fixtureId("scpe"),
				ts: "2026-01-01T00:00:00.000Z",
				scope: "Work",
				v: version(1),
			},
		]);
		assert.throws(
			() => importLines(makeStore(), file),
			/A note scope key is not valid\./,
		);
	});

	it("refuses a format 2 file with an id that is not a UUIDv7", () => {
		const file = fileOf([
			{ id: "note-1", ts: "2026-01-01T00:00:00.000Z", v: version(1) },
		]);
		assert.throws(
			() => importLines(makeStore(), file),
			/A note id is not a UUIDv7\./,
		);
	});

	it("gives each legacy id of a format 1 file its UUIDv7 copy", () => {
		const legacy = "01M7BG8C2B17RAMWF1HSCVTNBC";
		const store = makeStore();
		const file = legacyFileOf([
			{
				id: legacy,
				ts: "2026-01-01T00:00:00.000Z",
				body: "a legacy fact",
				v: version(900),
			},
		]);
		const result = importLines(store, file);
		assert.equal(result.applied, 1);
		const row = store.handle().prepare("SELECT id FROM notes LIMIT 1").get() as
			| { id: string }
			| undefined;
		assert.equal(row?.id, ulidToUuid(legacy));
		const again = importLines(store, file);
		assert.equal(again.applied, 0);
		assert.equal(again.merged, 0);
	});

	it("merges a format 1 file into the stored copy of its id", () => {
		const legacy = "01M7BG9PEEXTGFJD7S0X4E04NF";
		const store = makeStore();
		addNote(store.handle(), {
			id: ulidToUuid(legacy) ?? "",
			ts: "2026-01-01T00:00:00.000Z",
			body: "the local copy",
			v: version(1),
		});
		const file = legacyFileOf([
			{
				id: legacy,
				ts: "2026-01-01T00:00:00.000Z",
				body: "the incoming copy",
				v: version(900),
			},
		]);
		const result = importLines(store, file);
		assert.equal(result.applied, 0);
		assert.equal(result.merged, 1);
		const row = store
			.handle()
			.prepare("SELECT body FROM notes LIMIT 1")
			.get() as { body: string } | undefined;
		assert.equal(row?.body, "the incoming copy");
	});

	it("imports an empty store from its header alone", () => {
		const file = exportLines(makeStore());
		assert.equal(file.length, 1);
		assert.equal(JSON.parse(file[0] ?? "{}").format, FORMAT);
		const target = makeStore();
		const result = importLines(target, file);
		assert.equal(result.applied, 0);
		assert.deepEqual(dump(target), []);
	});

	it("refuses a file without a header", () => {
		assert.throws(
			() => importLines(makeStore(), []),
			/The transfer file has no header\./,
		);
	});

	it("imports an edited scope when its content version wins", () => {
		const store = makeStore();
		addNote(store.handle(), {
			id: fixtureId("n1"),
			ts: "2026-01-01T00:00:00.000Z",
			body: "alpha",
			v: version(1),
		});
		const file = exportLines(store);
		const note = JSON.parse(file[1] ?? "{}");
		note.scope = "p:destination";
		note.v = version(2);
		note.v_content = version(2);
		file[1] = JSON.stringify(note);
		assert.equal(importLines(store, file).merged, 1);
		const [row] = dump(store);
		assert.equal(row?.id, fixtureId("n1"));
		assert.equal(row?.scope, "p:destination");
		assert.equal(row?.body, "alpha");
	});

	it("refuses an invalid final note before any write", () => {
		const source = makeStore();
		addNote(source.handle(), {
			id: fixtureId("n1"),
			ts: "2026-01-01T00:00:00.000Z",
			body: "alpha",
			v: version(1),
		});
		const file = exportLines(source);
		file.push("{");
		const target = makeStore();
		assert.throws(
			() => importLines(target, file),
			/The transfer note is not JSON\./,
		);
		assert.deepEqual(dump(target), []);
	});

	it("refuses a repeated id inside one file", () => {
		const source = makeStore();
		addNote(source.handle(), {
			id: fixtureId("n1"),
			ts: "2026-01-01T00:00:00.000Z",
			body: "alpha",
			v: version(1),
		});
		const file = exportLines(source);
		const note = file[1] ?? "{}";
		const repeated = [file[0] ?? "", note, note];
		assert.throws(
			() => importLines(makeStore(), repeated),
			(error) => error instanceof MemlensError && error.code === "Data",
		);
	});

	it("refuses an invalid as scope key before any write", () => {
		const source = makeStore();
		addNote(source.handle(), {
			id: fixtureId("n1"),
			ts: "2026-01-01T00:00:00.000Z",
			body: "alpha",
			v: version(1),
		});
		const file = exportLines(source);
		const target = makeStore();
		assert.throws(
			() => importLines(target, file, { as: "myproject" as ScopeKey }),
			/The scope key is not valid\./,
		);
		assert.deepEqual(dump(target), []);
	});
});
// #endregion FUNC_test_validation

// #region FUNC_test_localRow
/**
 * @purpose Prove that an import refuses a damaged local refs cell. A read gives an empty list for the same cell.
 * @invariants The refusal comes before the first write, so the store keeps each row.
 */
describe("the local row of one merge", () => {
	it("refuses a damaged local refs cell before any write", () => {
		const store = makeStore();
		addNote(store.handle(), {
			id: fixtureId("n1"),
			ts: "2026-01-01T00:00:00.000Z",
			body: "alpha",
			v: version(1),
		});
		const file = exportLines(store);
		store
			.handle()
			.prepare("UPDATE notes SET refs = ? WHERE id = ?")
			.run("{", fixtureId("n1"));
		const before = dump(store);
		assert.throws(
			() => importLines(store, file),
			/A note row holds invalid refs\./,
		);
		assert.deepEqual(dump(store), before);
	});
});
// #endregion FUNC_test_localRow

// #region FUNC_test_clock
/**
 * @purpose Prove that a local write after an import outranks each imported version and each imported id.
 * @invariants A far future incoming version raises the stored clock text.
 * @invariants A local note after the import stands above each imported row.
 */
describe("clock receive", () => {
	it("keeps a local write above a far future imported version", () => {
		const source = makeStore();
		const target = makeStore();
		const far = formatVersion({
			physical: 9_999_999_999_999,
			counter: 0,
			store: "remote-store",
		});
		addNote(source.handle(), {
			id: fixtureId("n1"),
			ts: "2026-01-01T00:00:00.000Z",
			body: "future version",
			v: far,
		});
		setClock(source, far);
		importLines(target, exportLines(source));
		assert.equal(target.meta("clock"), far);
		const local = target.publish((tx) => tx.journal("test", null, null));
		assert.ok(local.version > far, `${local.version} > ${far}`);
	});

	it("raises the clock above each time that an imported id embeds", () => {
		const source = makeStore();
		const target = makeStore();
		const time = Date.parse("2030-06-01T00:00:00.000Z");
		addNote(source.handle(), {
			id: uuidV7Text(time, 0),
			ts: "2026-01-01T00:00:00.000Z",
			body: "a note of a later id time",
			v: version(1),
		});
		setClock(source, version(1));
		importLines(target, exportLines(source));
		const stored = target.meta("clock") ?? "";
		assert.ok(Number(stored.slice(0, 13)) > time, `${stored} is above ${time}`);
		const later = note(target, {
			scope: "p:x" as ScopeKey,
			kind: "note",
			body: "a local note after the import",
			session: "s",
			turn: "t",
			preset: "p",
		});
		if (!later.ok) assert.fail(later.reason);
		const imported = String(dump(source)[0]?.id);
		assert.ok(later.value.id > imported, `${later.value.id} > ${imported}`);
		assert.equal(later.value.pos, 1);
	});
});
// #endregion FUNC_test_clock

// #region FUNC_test_channels
/**
 * @purpose Prove each merge channel against a divergent local row.
 * @invariants Lifecycle never returns to live. The cleared latch clears the content.
 */
describe("merge channels", () => {
	it("does not unhide a local hidden row from an old live export", () => {
		const source = makeStore();
		const target = makeStore();
		addNote(source.handle(), {
			id: fixtureId("n1"),
			ts: "2026-01-01T00:00:00.000Z",
			body: "old live",
			v: version(1),
		});
		addNote(target.handle(), {
			id: fixtureId("n1"),
			ts: "2026-01-01T00:00:00.000Z",
			state: "hidden",
			body: "local hidden",
			v: version(9),
		});
		setClock(source, version(1));
		importLines(target, exportLines(source));
		const row = target
			.handle()
			.prepare(`SELECT state, body FROM notes WHERE id = '${fixtureId("n1")}'`)
			.get();
		assert.equal(row?.state, "hidden");
		assert.equal(row?.body, "local hidden");
	});

	it("clears a locally amended row", () => {
		const source = makeStore();
		const target = makeStore();
		const marker = "transfer-canary-marker-zzq-42";
		addNote(source.handle(), {
			id: fixtureId("n1"),
			ts: "2026-01-01T00:00:00.000Z",
			state: "deleted",
			cleared: true,
			body: "",
			v: version(4),
			v_content: version(3),
		});
		addNote(target.handle(), {
			id: fixtureId("n1"),
			ts: "2026-01-01T00:00:00.000Z",
			body: marker,
			v: version(9),
			v_content: version(8),
		});
		setClock(source, version(4));
		const result = importLines(target, exportLines(source));
		assert.equal(result.clearedApplied, true);
		const row = target
			.handle()
			.prepare(
				`SELECT state, cleared, body, longform FROM notes WHERE id = '${fixtureId("n1")}'`,
			)
			.get();
		assert.equal(row?.state, "deleted");
		assert.equal(row?.cleared, 1);
		assert.equal(row?.body, "");
		assert.equal(row?.longform, null);
		const hits = target
			.handle()
			.prepare("SELECT rowid FROM fts WHERE fts MATCH 'zzq'")
			.all();
		assert.equal(hits.length, 0);
	});

	it("takes a newer content group and journals the lost local channel", () => {
		const local = makeStore();
		const remote = makeStore();
		addNote(local.handle(), {
			id: fixtureId("n1"),
			ts: "2026-01-01T00:00:00.000Z",
			body: "local body",
			v: version(1),
		});
		addNote(remote.handle(), {
			id: fixtureId("n1"),
			ts: "2026-01-01T00:00:00.000Z",
			body: "incoming body",
			v: version(3),
		});
		setClock(remote, version(3));
		const file = exportLines(remote);
		const dry = importLines(local, file, { dryRun: true });
		assert.deepEqual(dry, {
			applied: 0,
			merged: 1,
			keptLocal: 0,
			lost: 1,
			clearedApplied: false,
		});
		assert.equal(
			local
				.handle()
				.prepare(`SELECT body FROM notes WHERE id = '${fixtureId("n1")}'`)
				.get()?.body,
			"local body",
		);
		const real = importLines(local, file);
		assert.equal(real.merged, 1);
		assert.equal(real.lost, 1);
		assert.equal(
			local
				.handle()
				.prepare(`SELECT body FROM notes WHERE id = '${fixtureId("n1")}'`)
				.get()?.body,
			"incoming body",
		);
		const facts = local
			.handle()
			.prepare("SELECT op, target, reason FROM journal WHERE op = 'merge_lost'")
			.all();
		assert.equal(facts.length, 1);
		assert.equal(facts[0]?.target, fixtureId("n1"));
		assert.equal(facts[0]?.reason, "content");
	});
});
// #endregion FUNC_test_channels

// #region FUNC_test_dryrun
/**
 * @purpose Prove that one dry run replays the same plan as the real import, and writes nothing.
 * @invariants The dry run leaves the export text, the clock, and the journal of the store unchanged.
 */
describe("dry run", () => {
	it("reports the counts of the real import and writes nothing", () => {
		const local = makeStore();
		const remote = makeStore();
		addNote(local.handle(), {
			id: fixtureId("n1"),
			ts: "2026-01-01T00:00:00.000Z",
			body: "local body",
			v: version(1),
		});
		addNote(local.handle(), {
			id: fixtureId("n2"),
			ts: "2026-01-01T00:00:00.000Z",
			body: "local body",
			v: version(1),
		});
		addNote(remote.handle(), {
			id: fixtureId("n1"),
			ts: "2026-01-01T00:00:00.000Z",
			body: "incoming body",
			v: version(3),
		});
		addNote(remote.handle(), {
			id: fixtureId("n3"),
			ts: "2026-01-02T00:00:00.000Z",
			body: "incoming body",
			v: version(4),
		});
		setClock(remote, version(4));
		const file = exportLines(remote);
		const before = exportLines(local);
		const clock = local.meta("clock");
		const facts = local
			.handle()
			.prepare("SELECT count(*) AS c FROM journal")
			.get();
		const dry = importLines(local, file, { dryRun: true });
		assert.deepEqual(exportLines(local), before);
		assert.equal(local.meta("clock"), clock);
		const after = local
			.handle()
			.prepare("SELECT count(*) AS c FROM journal")
			.get();
		assert.equal(after?.c, facts?.c);
		const real = importLines(local, file);
		assert.deepEqual(dry, real);
	});
});
// #endregion FUNC_test_dryrun

// #region FUNC_test_order
/**
 * @purpose Prove that the import places each row by its id, and assigns no slot.
 * @invariants A repeated import moves no row, so the order does not depend on the file order.
 */
describe("the note order of one import", () => {
	it("places an imported row between its neighbors by its id", () => {
		const store = makeStore();
		seedRows(store.handle(), [
			{
				id: fixtureId("note-jan"),
				ts: "2026-01-01T00:00:00.000Z",
				v: version(1),
			},
			{
				id: fixtureId("note-mar"),
				ts: "2026-03-01T00:00:00.000Z",
				v: version(2),
			},
			{
				id: fixtureId("note-apr"),
				ts: "2026-04-01T00:00:00.000Z",
				v: version(3),
			},
		]);
		const result = importLines(
			store,
			fileOf([
				{
					id: fixtureId("note-feb"),
					ts: "2026-02-01T00:00:00.000Z",
					body: "A fact of February.",
					v: version(4),
				},
			]),
		);
		assert.equal(result.applied, 1);
		assert.deepEqual(rowsOf(store), [
			{ id: fixtureId("note-apr"), ts: "2026-04-01T00:00:00.000Z", pos: 0 },
			{ id: fixtureId("note-feb"), ts: "2026-02-01T00:00:00.000Z", pos: 1 },
			{ id: fixtureId("note-jan"), ts: "2026-01-01T00:00:00.000Z", pos: 2 },
			{ id: fixtureId("note-mar"), ts: "2026-03-01T00:00:00.000Z", pos: 3 },
		]);
	});

	it("gives the last slot to an imported row with the greatest id", () => {
		const store = makeStore();
		seedRows(store.handle(), [
			{ id: fixtureId("a1"), ts: "2026-03-01T00:00:00.000Z", v: version(1) },
			{ id: fixtureId("a2"), ts: "2026-01-01T00:00:00.000Z", v: version(2) },
		]);
		importLines(
			store,
			fileOf([
				{
					id: fixtureId("a3"),
					ts: "2025-01-01T00:00:00.000Z",
					body: "A fact of an early date.",
					v: version(3),
				},
			]),
		);
		assert.deepEqual(rowsOf(store), [
			{ id: fixtureId("a1"), ts: "2026-03-01T00:00:00.000Z", pos: 0 },
			{ id: fixtureId("a2"), ts: "2026-01-01T00:00:00.000Z", pos: 1 },
			{ id: fixtureId("a3"), ts: "2025-01-01T00:00:00.000Z", pos: 2 },
		]);
	});

	it("moves a local row to the scope of a winning content group", () => {
		const store = makeStore();
		seedRows(store.handle(), [
			{ id: fixtureId("n1"), ts: "2026-01-01T00:00:00.000Z", v: version(1) },
			{ id: fixtureId("n2"), ts: "2026-01-02T00:00:00.000Z", v: version(1) },
		]);
		importLines(
			store,
			fileOf([
				{
					id: fixtureId("n1"),
					ts: "2026-01-01T00:00:00.000Z",
					scope: "p:destination",
					body: "a moved body",
					v: version(5),
					v_content: version(5),
				},
			]),
		);
		assert.deepEqual(
			store
				.handle()
				.prepare("SELECT id, scope FROM notes ORDER BY id")
				.all()
				.map((row) => [row.id, row.scope]),
			[
				[fixtureId("n1"), "p:destination"],
				[fixtureId("n2"), "p:x"],
			],
		);
	});
});
// #endregion FUNC_test_order

// #region FUNC_test_convergence
/**
 * @purpose Prove that two stores reach one note state after a full exchange.
 * @invariants Every note field except the rowid compares equal.
 */
describe("convergence", () => {
	it("joins two divergent stores in both directions", () => {
		const a = makeStore();
		const b = makeStore();
		const dbA = a.handle();
		const dbB = b.handle();
		addNote(dbA, {
			id: fixtureId("s1"),
			ts: "2026-01-01T00:00:00.000Z",
			kind: "fact",
			body: "A one",
			created_at: "2026-01-01T00:00:00.000Z",
			v: version(10, "store-a"),
		});
		addNote(dbB, {
			id: fixtureId("s1"),
			ts: "2026-01-01T00:00:00.000Z",
			kind: "note",
			body: "B one",
			created_at: "2026-01-02T00:00:00.000Z",
			v: version(20, "store-b"),
		});
		addNote(dbA, {
			id: fixtureId("s2"),
			ts: "2026-01-02T00:00:00.000Z",
			state: "hidden",
			body: "A two",
			v: version(30, "store-a"),
		});
		addNote(dbB, {
			id: fixtureId("s2"),
			ts: "2026-01-02T00:00:00.000Z",
			body: "B two",
			v: version(25, "store-b"),
		});
		addNote(dbA, {
			id: fixtureId("s3"),
			ts: "2026-01-03T00:00:00.000Z",
			body: "same three",
			review_at: "2026-03-01T00:00:00.000Z",
			reviewed_at: "2026-02-01T00:00:00.000Z",
			v: version(40, "store-a"),
			v_review: version(50, "store-a"),
		});
		addNote(dbB, {
			id: fixtureId("s3"),
			ts: "2026-01-03T00:00:00.000Z",
			body: "same three",
			review_at: "2026-04-01T00:00:00.000Z",
			reviewed_at: "2026-03-15T00:00:00.000Z",
			v: version(40, "store-a"),
			v_review: version(60, "store-b"),
		});
		addNote(dbA, {
			id: fixtureId("s4"),
			ts: "2026-01-04T00:00:00.000Z",
			body: "amended A",
			v: version(30, "store-a"),
		});
		addNote(dbB, {
			id: fixtureId("s4"),
			ts: "2026-01-04T00:00:00.000Z",
			state: "deleted",
			cleared: true,
			body: "",
			v: version(10, "store-b"),
		});
		addNote(dbA, {
			id: fixtureId("s5"),
			ts: "2026-01-05T00:00:00.000Z",
			scope: "p:one",
			body: "moved A",
			v: version(15, "store-a"),
		});
		addNote(dbB, {
			id: fixtureId("s5"),
			ts: "2026-01-05T00:00:00.000Z",
			scope: "p:two",
			body: "moved B",
			v: version(35, "store-b"),
		});
		addNote(dbA, {
			id: fixtureId("a1"),
			ts: "2025-12-01T00:00:00.000Z",
			body: "only A",
			v: version(5, "store-a"),
		});
		addNote(dbB, {
			id: fixtureId("b1"),
			ts: "2025-12-02T00:00:00.000Z",
			body: "only B",
			v: version(6, "store-b"),
		});
		setClock(a, version(50, "store-a"));
		setClock(b, version(60, "store-b"));
		// The export order is the id order, so the file order sets nothing.
		const fileA = exportLines(a);
		const fileB = exportLines(b);
		importLines(b, fileA);
		importLines(a, fileB);
		assert.deepEqual(withoutLocal(dump(a)), withoutLocal(dump(b)));
		assert.deepEqual(
			rowsOf(a).map((row) => row.id),
			rowsOf(b).map((row) => row.id),
		);
	});
});
// #endregion FUNC_test_convergence

// #region FUNC_test_seedRows
/**
 * @purpose Seed one store with note rows and their index rows, in the id order of each scope.
 * @invariants A live row without cleared content enters the index, so a merge may delete its index row.
 */
function seedRows(db: DatabaseSync, fixtures: readonly Fixture[]): void {
	const insert = db.prepare(INSERT_NOTE);
	const index = db.prepare(
		"INSERT INTO fts (rowid, body, longform) VALUES (?, ?, ?)",
	);
	const rowid = db.prepare("SELECT n FROM notes WHERE id = ?");
	db.exec("BEGIN");
	try {
		for (const fixture of fixtures) {
			const state = fixture.state ?? "live";
			const cleared = fixture.cleared ?? false;
			const longform = fixture.longform ?? null;
			insert.run(
				fixture.id,
				fixture.scope ?? "p:x",
				state,
				cleared ? 1 : 0,
				fixture.kind ?? "note",
				fixture.body ?? "",
				longform,
				JSON.stringify(fixture.refs ?? []),
				fixture.superseded_by ?? null,
				fixture.ts,
				fixture.created_at ?? fixture.ts,
				fixture.modified_at ?? fixture.ts,
				fixture.review_at ?? null,
				fixture.reviewed_at ?? null,
				fixture.session ?? "",
				fixture.turn ?? "",
				fixture.preset ?? "",
				fixture.v,
				fixture.v_content ?? fixture.v,
				fixture.v_review ?? null,
			);
			if (state === "live" && !cleared)
				index.run(
					Number(rowid.get(fixture.id)?.n ?? 0),
					fixture.body ?? "",
					longform,
				);
		}
		db.exec("COMMIT");
	} catch (error) {
		db.exec("ROLLBACK");
		throw error;
	}
}
// #endregion FUNC_test_seedRows

// #region FUNC_test_rowsOf
/** @purpose List one scope in slot order, with the fields that the order cases compare. */
function rowsOf(
	store: Store,
	scope = "p:x",
): { id: string; ts: string; pos: number }[] {
	return store
		.handle()
		.prepare(
			`SELECT ${RANKED_NOTE_COLUMNS} FROM notes WHERE scope = ? ORDER BY id`,
		)
		.all(scope)
		.map((row) => ({
			id: String(row.id),
			ts: String(row.ts),
			pos: Number(row.pos),
		}));
}
// #endregion FUNC_test_rowsOf

// #region FUNC_test_fileOf
/** @purpose Render one transfer file of the given fixtures, with a header. */
function fileOf(fixtures: readonly Fixture[]): string[] {
	const header = JSON.stringify({
		format: FORMAT,
		store: "remote",
		version: version(900, "remote"),
	});
	return [
		header,
		...fixtures.map((fixture) =>
			rowLine({
				...transferRow(fixture),
				refs: JSON.stringify(fixture.refs ?? []),
			} as unknown as Record<string, unknown>),
		),
	];
}
// #endregion FUNC_test_fileOf

// #region FUNC_test_legacyFileOf
/** @purpose Render one transfer file of the given fixtures in format 1, with legacy ids. */
function legacyFileOf(fixtures: readonly Fixture[]): string[] {
	const header = JSON.stringify({
		format: 1,
		store: "remote",
		version: version(900, "remote"),
	});
	return [
		header,
		...fixtures.map((fixture) =>
			rowLine({
				...transferRow(fixture),
				refs: JSON.stringify(fixture.refs ?? []),
			} as unknown as Record<string, unknown>),
		),
	];
}
// #endregion FUNC_test_legacyFileOf

// #region FUNC_test_transferRow
/** @purpose Turn one fixture into one complete transfer row. */
function transferRow(fixture: Fixture): Record<string, unknown> {
	const v = fixture.v;
	return {
		id: fixture.id,
		scope: fixture.scope ?? "p:x",
		ts: fixture.ts,
		state: fixture.state ?? "live",
		cleared: fixture.cleared ?? false,
		kind: fixture.kind ?? "note",
		body: fixture.body ?? "",
		longform: fixture.longform ?? null,
		refs: JSON.stringify(fixture.refs ?? []),
		superseded_by: fixture.superseded_by ?? null,
		session: fixture.session ?? "",
		turn: fixture.turn ?? "",
		preset: fixture.preset ?? "",
		review_at: fixture.review_at ?? null,
		reviewed_at: fixture.reviewed_at ?? null,
		created_at: fixture.created_at ?? fixture.ts,
		modified_at: fixture.modified_at ?? fixture.ts,
		v,
		v_content: fixture.v_content ?? v,
		v_review: fixture.v_review ?? null,
	};
}
// #endregion FUNC_test_transferRow
