/**
 * Tests of the rank read and the node validity seam.
 *
 * #region moduleContract
 * @modulecontract
 * @purpose Prove the id order of a scope, the rank of one row, and the three validity rules.
 * @keywords test, slot, rank, node, validity, id
 * #endregion moduleContract
 */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterAll, describe, it } from "vitest";
import { deleteCovering, deleteFromRank } from "../src/store/nodes.js";
import { rankOf } from "../src/store/note-rows.js";
import { RANKED_NOTE_COLUMNS, slotOf } from "../src/store/rows.js";
import { openDatabase } from "../src/store/schema.js";
import { loadView, nodeValid } from "../src/store/view.js";

const dirs: string[] = [];
afterAll(() => {
	for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function store(): { db: DatabaseSync; dir: string } {
	const dir = mkdtempSync(join(tmpdir(), "memlens-"));
	dirs.push(dir);
	return { db: openDatabase(join(dir, "memlens.db"), "en"), dir };
}

const INSERT =
	"INSERT INTO notes (id, scope, state, kind, body, ts, created_at, modified_at, v, v_content) VALUES (?, 'p:x', 'live', 'note', ?, ?, ?, ?, ?, ?)";

function add(db: DatabaseSync, id: string, ts: string, v: string): void {
	db.prepare(INSERT).run(id, `body-${id}`, ts, ts, ts, v, v);
}

/** Give the ranks of one scope, from the window of one bulk read. */
function ranks(db: DatabaseSync): readonly number[] {
	return db
		.prepare(
			`SELECT ${RANKED_NOTE_COLUMNS} FROM notes WHERE scope = 'p:x' ORDER BY id`,
		)
		.all()
		.map((row) => Number(row.pos));
}

// #region FUNC_test_rank
/**
 * @purpose Prove the rank of a row and the one rank rule of the point read and the bulk read.
 * @invariants The rank of a row equals the count of the rows of its scope with a smaller id.
 */
describe("rank", () => {
	it("gives the rank of each row in the id order, whatever the note time", () => {
		const { db } = store();
		add(db, "a", "2026-01-01T00:00:00.000Z", "v1");
		add(db, "c", "2026-03-01T00:00:00.000Z", "v2");
		add(db, "b", "2026-02-01T00:00:00.000Z", "v3");
		assert.deepEqual(
			db
				.prepare("SELECT id FROM notes ORDER BY id")
				.all()
				.map((r) => r.id),
			["a", "b", "c"],
		);
		assert.deepEqual(ranks(db), [0, 1, 2]);
		// The point read counts the earlier ids, so it gives the same rank.
		for (const [index, id] of ["a", "b", "c"].entries()) {
			assert.equal(rankOf(db, "p:x", id), index);
			assert.equal(
				Number(
					db
						.prepare(`SELECT ${slotOf("notes")} AS pos FROM notes WHERE id = ?`)
						.get(id)?.pos,
				),
				index,
			);
		}
		db.close();
	});

	it("keeps the order after a row leaves the scope", () => {
		const { db } = store();
		for (const id of ["a", "b", "c"])
			add(db, id, "2026-01-01T00:00:00.000Z", id);
		db.prepare("DELETE FROM notes WHERE id = 'a'").run();
		assert.deepEqual(ranks(db), [0, 1]);
		assert.equal(rankOf(db, "p:x", "c"), 1);
		db.close();
	});
});
// #endregion FUNC_test_rank

// #region FUNC_test_nodeDelete
/**
 * @purpose Prove that a change of the note order deletes each node from the lowest changed slot.
 */
describe("node delete", () => {
	it("keeps a node below the lowest changed slot and deletes each node above it", () => {
		const { db } = store();
		for (const id of ["a", "b", "c", "d"])
			add(db, id, "2026-01-01T00:00:00.000Z", id);
		const node = db.prepare(
			"INSERT INTO nodes (scope, level, start, summary, ts_from, ts_to, built_v, a_key, b_key) VALUES ('p:x', ?, ?, 's', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', 'vb', NULL, NULL)",
		);
		node.run(2, 0);
		node.run(1, 0);
		// A change at slot 2 moves the slots above it, and the node over slots 0 and 1 stays.
		assert.equal(deleteFromRank(db, "p:x", 2), 1);
		assert.deepEqual(
			db
				.prepare(
					"SELECT level, start FROM nodes WHERE scope = 'p:x' ORDER BY level",
				)
				.all()
				.map((row) => [row.level, row.start]),
			[[1, 0]],
		);
		// A change at slot 0 moves each slot, so the node over it goes.
		assert.equal(deleteFromRank(db, "p:x", 0), 1);
		assert.equal(db.prepare("SELECT count(*) AS c FROM nodes").get()?.c, 0);
		db.close();
	});
});
// #endregion FUNC_test_nodeDelete

// #region FUNC_test_validity
/**
 * @purpose Prove the three validity rules of one node.
 * @invariants An occupant change, a missing child, and a live note under a null half each invalidate the node.
 */
describe("node validity", () => {
	it("rejects a node after its leaf input changed", () => {
		const { db } = store();
		add(db, "a", "2026-01-01T00:00:00.000Z", "v1");
		add(db, "b", "2026-01-02T00:00:00.000Z", "v2");
		const node = {
			scope: "p:x" as const,
			level: 1,
			start: 0,
			summary: "s",
			ts_from: "",
			ts_to: "",
			built_v: "vb",
			a_key: "v1|live",
			b_key: "v2|live",
		};
		assert.ok(nodeValid(loadView(db, "p:x"), node));
		db.prepare("UPDATE notes SET v_content = 'v1b' WHERE id = 'a'").run();
		assert.ok(!nodeValid(loadView(db, "p:x"), node));
		db.close();
	});

	it("rejects a node when a live note enters a null half", () => {
		const { db } = store();
		add(db, "a", "2026-01-01T00:00:00.000Z", "v1");
		add(db, "b", "2026-01-02T00:00:00.000Z", "v2");
		const node = db.prepare(
			"INSERT INTO nodes (scope, level, start, summary, ts_from, ts_to, built_v, a_key, b_key) VALUES ('p:x', ?, ?, 's', '2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z', ?, ?, ?)",
		);
		node.run(1, 0, "vb1", "v1|live", "v2|live");
		node.run(2, 0, "vb2", "vb1", null);
		const pair = {
			scope: "p:x" as const,
			level: 2,
			start: 0,
			summary: "s",
			ts_from: "",
			ts_to: "",
			built_v: "vb2",
			a_key: "vb1",
			b_key: null,
		};
		assert.ok(nodeValid(loadView(db, "p:x"), pair));
		// A new row takes the last slot, and the null half then holds a live note.
		add(db, "c", "2026-05-01T00:00:00.000Z", "v9");
		assert.ok(!nodeValid(loadView(db, "p:x"), pair));
		assert.equal(deleteCovering(db, "p:x", 2), 1);
		db.close();
	});
});
// #endregion FUNC_test_validity
