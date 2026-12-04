/**
 * #region moduleContract
 * @modulecontract
 * @purpose Prove that each note write keeps the row, the index, the nodes, the journal, and the clock in step.
 * @scope The duplicate check, the slot order, the single and the bulk scope move, the index removal, the restore, the redaction, the review fields, and the scope action.
 * #endregion moduleContract
 */

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterAll, describe, it, vi } from "vitest";
import { addDaysAtTime, nowIso } from "../src/domain/time.js";
import { uuidTime, uuidV7Text } from "../src/domain/uuid.js";
import {
	amend,
	amendWithSupersedes,
	hide,
	move,
	note,
	redact,
	restore,
	review,
	scopeAction,
} from "../src/store/notes.js";
import { check } from "../src/store/repair.js";
import { search } from "../src/store/search.js";
import { Store } from "../src/store/store.js";
import type { Note, WriteResult } from "../src/store/types.js";
import type { ScopeKey } from "../src/types/primitives.js";

const stores: Store[] = [];

const dirs: string[] = [];

afterAll(() => {
	for (const store of stores) store.close();
	for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function fresh(): { store: Store; dir: string } {
	const dir = mkdtempSync(join(tmpdir(), "memlens-notes-"));
	const store = new Store(dir);
	stores.push(store);
	dirs.push(dir);
	return { store, dir };
}

const BASE = {
	scope: "p:test" as ScopeKey,
	kind: "fact" as const,
	session: "session-1",
	turn: "turn-1",
	preset: "preset-1",
};

function idOf(result: WriteResult<Note>): string {
	if (!result.ok) assert.fail(result.reason);
	return result.value.id;
}

function count(
	store: Store,
	sql: string,
	...params: readonly (string | number | null)[]
): number {
	const row = store
		.handle()
		.prepare(sql)
		.get(...params);
	return Number(row?.c ?? 0);
}

function ftsCount(store: Store, term: string): number {
	return count(store, "SELECT count(*) AS c FROM fts WHERE fts MATCH ?", term);
}

function order(store: Store, scope: ScopeKey): readonly string[] {
	return store
		.handle()
		.prepare("SELECT id FROM notes WHERE scope = ? ORDER BY id")
		.all(scope)
		.map((row) => String(row.id));
}

function row(store: Store, id: string): Record<string, unknown> {
	const db = store.handle();
	const value = db.prepare("SELECT * FROM notes WHERE id = ?").get(id);
	if (value === undefined) return {};
	const scope = String(value.scope);
	const pos = Number(
		db
			.prepare("SELECT count(*) AS c FROM notes WHERE scope = ? AND id < ?")
			.get(scope, id)?.c ?? 0,
	);
	return { ...value, pos };
}

function addNode(
	db: DatabaseSync,
	summary: string,
	scope = "p:test",
	start = 0,
): void {
	db.prepare(
		"INSERT INTO nodes (scope, level, start, summary, ts_from, ts_to, built_v, a_key, b_key) VALUES (?, 1, ?, ?, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', 'v1', NULL, NULL)",
	).run(scope, start, summary);
}

function stable(item: Record<string, unknown>): Record<string, unknown> {
	const copy = { ...item };
	for (const key of ["scope", "pos", "modified_at", "v", "v_content"])
		delete copy[key];
	return copy;
}

function slots(store: Store, scope: ScopeKey): readonly number[] {
	return order(store, scope).map((id) => Number(row(store, id).pos));
}

describe("body validation", () => {
	it.each(["", " \t\n\r "])(
		"rejects a blank body %j without changes",
		(body) => {
			const { store } = fresh();
			const revision = store.rev();
			assert.throws(
				() => note(store, { ...BASE, body, longform: "document" }),
				{
					code: "Usage",
					message: "The note body is empty.",
				},
			);
			assert.equal(store.rev(), revision);
			assert.equal(count(store, "SELECT count(*) AS c FROM notes"), 0);

			const id = idOf(note(store, { ...BASE, body: "original" }));
			const before = row(store, id);
			const savedRevision = store.rev();
			assert.throws(() => amend(store, { id, body }), {
				code: "Usage",
				message: "The note body is empty.",
			});
			assert.deepEqual(row(store, id), before);
			assert.equal(store.rev(), savedRevision);
		},
	);
});

// #region FUNC_test_dedup
/**
 * @purpose Prove that a repeated note returns the duplicate reason and changes no row.
 */
describe("dedup", () => {
	it("returns duplicate with the live note and writes nothing", () => {
		const { store } = fresh();
		const first = note(store, { ...BASE, body: "A stable fact." });
		if (!first.ok) assert.fail(first.reason);
		const rev = store.rev();
		const again = note(store, { ...BASE, body: "A stable fact." });
		assert.equal(again.ok, false);
		if (!again.ok) {
			assert.equal(again.reason, "duplicate");
			assert.equal(again.value?.id, first.value.id);
		}
		assert.equal(count(store, "SELECT count(*) AS c FROM notes"), 1);
		assert.equal(store.rev(), rev);
	});

	it("returns duplicate when the review times differ", () => {
		const { store } = fresh();
		const first = note(store, {
			...BASE,
			body: "A stable fact.",
			review_at: addDaysAtTime(new Date(), 7),
		});
		if (!first.ok) assert.fail(first.reason);
		const rev = store.rev();
		const again = note(store, {
			...BASE,
			body: "A stable fact.",
			review_at: addDaysAtTime(new Date(), 8),
		});
		assert.equal(again.ok, false);
		if (!again.ok) {
			assert.equal(again.reason, "duplicate");
			assert.equal(again.value?.id, first.value.id);
		}
		assert.equal(count(store, "SELECT count(*) AS c FROM notes"), 1);
		assert.equal(store.rev(), rev);
	});

	it("writes a note with the same body and another kind", () => {
		const { store } = fresh();
		const first = note(store, { ...BASE, body: "A stable fact." });
		if (!first.ok) assert.fail(first.reason);
		const second = note(store, {
			...BASE,
			body: "A stable fact.",
			kind: "task",
		});
		assert.equal(second.ok, true);
		assert.equal(count(store, "SELECT count(*) AS c FROM notes"), 2);
	});
});
// #endregion FUNC_test_dedup

// #region FUNC_test_supersede
/**
 * @purpose Prove that a supersede list hides each target and links the new note.
 */
describe("supersede", () => {
	it("hides each target and links the new note", () => {
		const { store } = fresh();
		const older = note(store, { ...BASE, body: "supersedecanary" });
		const olderId = idOf(older);
		assert.equal(ftsCount(store, "supersedecanary"), 1);
		const next = note(store, {
			...BASE,
			body: "The new fact.",
			supersedes: [olderId],
		});
		const nextId = idOf(next);
		const target = row(store, olderId);
		assert.equal(target.state, "hidden");
		assert.equal(target.superseded_by, nextId);
		assert.equal(ftsCount(store, "supersedecanary"), 0);
		assert.equal(
			count(store, "SELECT count(*) AS c FROM notes WHERE state = 'live'"),
			1,
		);
	});

	it("refuses a target in another scope", () => {
		const { store } = fresh();
		const other = note(store, {
			...BASE,
			scope: "p:other" as ScopeKey,
			body: "A fact in another scope.",
		});
		assert.throws(
			() =>
				note(store, {
					...BASE,
					body: "A fact with a wrong target.",
					supersedes: [idOf(other)],
				}),
			(error: unknown) =>
				error instanceof Error &&
				"code" in error &&
				error.code === "CrossScopeSupersede",
		);
	});

	it("refuses a cleared target and writes no note", () => {
		const { store } = fresh();
		const cleared = idOf(note(store, { ...BASE, body: "A cleared fact." }));
		redact(store, cleared, "Operator request.");
		const before = row(store, cleared);
		const rev = store.rev();
		assert.throws(
			() =>
				note(store, {
					...BASE,
					body: "The replacing fact.",
					supersedes: [cleared],
				}),
			{
				code: "Data",
				message: "A cleared note cannot change.",
			},
		);
		assert.equal(
			count(
				store,
				"SELECT count(*) AS c FROM notes WHERE body = ?",
				"The replacing fact.",
			),
			0,
		);
		assert.deepEqual(row(store, cleared), before);
		assert.equal(store.rev(), rev);
		assert.deepEqual(check(store), []);
	});
});
// #endregion FUNC_test_supersede

// #region FUNC_test_amendSupersedes
/**
 * @purpose Prove that an amendment and its supersede links apply together, so a refused target
 *   changes no note.
 */
describe("amend with supersedes", () => {
	it("amends the note and hides each target", () => {
		const { store } = fresh();
		const target = idOf(note(store, { ...BASE, body: "The replaced fact." }));
		const id = idOf(note(store, { ...BASE, body: "The old fact." }));
		const changed = amendWithSupersedes(store, { id, body: "The new fact." }, [
			target,
		]);
		assert.equal(changed.body, "The new fact.");
		assert.equal(row(store, target).state, "hidden");
		assert.equal(row(store, target).superseded_by, id);
	});

	it("changes no note when a target is cleared", () => {
		const { store } = fresh();
		const id = idOf(note(store, { ...BASE, body: "The old fact." }));
		const cleared = idOf(note(store, { ...BASE, body: "The cleared fact." }));
		redact(store, cleared, "test");
		const before = row(store, id);
		const rev = store.rev();
		assert.throws(
			() =>
				amendWithSupersedes(store, { id, body: "The new fact." }, [cleared]),
			{ code: "Data", message: "A cleared note cannot change." },
		);
		assert.deepEqual(row(store, id), before);
		assert.equal(store.rev(), rev);
	});

	it("changes no note when a target is of another scope", () => {
		const { store } = fresh();
		const id = idOf(note(store, { ...BASE, body: "The old fact." }));
		const other = idOf(
			note(store, {
				...BASE,
				scope: "p:other" as ScopeKey,
				body: "A fact in another scope.",
			}),
		);
		const before = row(store, id);
		const rev = store.rev();
		assert.throws(
			() => amendWithSupersedes(store, { id, body: "The new fact." }, [other]),
			{
				code: "CrossScopeSupersede",
				message: "A supersede target belongs to another scope.",
			},
		);
		assert.deepEqual(row(store, id), before);
		assert.equal(store.rev(), rev);
	});

	it("takes targets of the destination scope when the note moves", () => {
		const { store } = fresh();
		const id = idOf(note(store, { ...BASE, body: "The moved fact." }));
		const target = idOf(
			note(store, {
				...BASE,
				scope: "p:dest" as ScopeKey,
				body: "The replaced fact.",
			}),
		);
		const moved = amendWithSupersedes(
			store,
			{ id, scope: "p:dest" as ScopeKey },
			[target],
		);
		assert.equal(moved.scope, "p:dest");
		assert.equal(row(store, target).state, "hidden");
		assert.equal(row(store, target).superseded_by, id);
	});
});
// #endregion FUNC_test_amendSupersedes

// #region FUNC_test_slotOrder
/**
 * @purpose Prove that the note time places no note, and that a new note takes the last slot.
 */
describe("slot order", () => {
	it("takes the last slot for a note with a past date", () => {
		const { store } = fresh();
		const jan = note(store, {
			...BASE,
			body: "The first fact.",
			ts: "2026-01-01T00:00:00.000Z",
		});
		const mar = note(store, {
			...BASE,
			body: "The third fact.",
			ts: "2026-03-01T00:00:00.000Z",
		});
		const apr = note(store, {
			...BASE,
			body: "The fourth fact.",
			ts: "2026-04-01T00:00:00.000Z",
		});
		const feb = note(store, {
			...BASE,
			body: "The second fact.",
			ts: "2026-02-01T00:00:00.000Z",
		});
		assert.equal(feb.value.pos, 3);
		assert.deepEqual(order(store, BASE.scope), [
			idOf(jan),
			idOf(mar),
			idOf(apr),
			idOf(feb),
		]);
		assert.deepEqual(slots(store, BASE.scope), [0, 1, 2, 3]);
	});

	it("changes no order for a note with a future date at a later write", () => {
		const { store } = fresh();
		const future = note(store, {
			...BASE,
			body: "A fact of a future date.",
			ts: "2999-01-01T00:00:00.000Z",
		});
		assert.equal(future.value.pos, 0);
		const today = note(store, { ...BASE, body: "A fact of today." });
		assert.equal(today.value.pos, 1);
		assert.equal(row(store, idOf(future)).pos, 0);
		assert.deepEqual(order(store, BASE.scope), [idOf(future), idOf(today)]);
	});

	it("keeps the write order of two notes of one millisecond", () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
		const { store } = fresh();
		const first = note(store, {
			...BASE,
			body: "The first fact of one moment.",
			ts: "2026-01-01T00:00:00.000Z",
		});
		const second = note(store, {
			...BASE,
			body: "The second fact of one moment.",
			ts: "2026-01-01T00:00:00.000Z",
		});
		vi.useRealTimers();
		// The clock does not move, so the counter of the id sets the order.
		assert.equal(uuidTime(idOf(first)), Date.parse("2026-01-01T00:00:00.000Z"));
		assert.equal(uuidTime(idOf(first)), uuidTime(idOf(second)));
		assert.ok(idOf(first) < idOf(second));
		assert.equal(second.value.pos, 1);
		assert.deepEqual(order(store, BASE.scope), [idOf(first), idOf(second)]);
	});
});
// #endregion FUNC_test_slotOrder

// #region FUNC_test_amend
/**
 * @purpose Prove that a scope move puts the note at its key rank in the destination scope.
 */
describe("amend", () => {
	it("moves a note to its rank in the destination scope", () => {
		const { store } = fresh();
		const older = note(store, {
			...BASE,
			scope: "p:old" as ScopeKey,
			body: "A fact that changes scope.",
			ts: "2026-01-01T00:00:00.000Z",
		});
		const later = note(store, {
			...BASE,
			scope: "p:next" as ScopeKey,
			body: "A later fact.",
			ts: "2026-03-01T00:00:00.000Z",
		});
		const id = idOf(older);
		const changed = amend(store, {
			id,
			scope: "p:next" as ScopeKey,
			body: "A moved fact.",
		});
		assert.equal(changed.scope, "p:next");
		assert.equal(changed.pos, 0);
		assert.equal(changed.body, "A moved fact.");
		assert.deepEqual(order(store, "p:next" as ScopeKey), [id, idOf(later)]);
		assert.equal(
			count(store, "SELECT count(*) AS c FROM notes WHERE scope = ?", "p:old"),
			0,
		);
	});

	it("keeps the slot of a note when the scope stays", () => {
		const { store } = fresh();
		const created = note(store, { ...BASE, body: "The first fact." });
		const id = idOf(created);
		const changed = amend(store, { id, body: "The changed fact." });
		assert.equal(changed.pos, 0);
		assert.equal(changed.body, "The changed fact.");
	});
});
// #endregion FUNC_test_amend

// #region FUNC_test_amendMetadata
/**
 * @purpose Prove that an amendment moves a note to its new time rank and changes its links.
 */
describe("amend metadata", () => {
	it.each([0, 1, 2])(
		"keeps every slot when note %i passes no other note",
		(index) => {
			const { store } = fresh();
			const days = [1, 10, 20];
			const ids = days.map((day, i) =>
				idOf(
					note(store, {
						...BASE,
						body: `Fact ${i}.`,
						ts: `2026-01-${String(day).padStart(2, "0")}T00:00:00.000Z`,
					}),
				),
			);
			const slots = ids.map((id) => row(store, id).pos);
			const day = days[index];
			const id = ids[index];
			assert.ok(day !== undefined && id !== undefined);
			for (let offset = 1; offset <= 5; offset++) {
				const ts = `2026-01-${String(day + offset).padStart(2, "0")}T00:00:00.000Z`;
				amend(store, { id, ts });
				assert.equal(row(store, id).ts, ts);
				assert.deepEqual(
					ids.map((id) => row(store, id).pos),
					slots,
				);
			}
		},
	);

	it("keeps the slot when the note time moves earlier", () => {
		const { store } = fresh();
		const jan = idOf(
			note(store, {
				...BASE,
				body: "The first fact.",
				ts: "2026-01-01T00:00:00.000Z",
			}),
		);
		const mar = idOf(
			note(store, {
				...BASE,
				body: "The third fact.",
				ts: "2026-03-01T00:00:00.000Z",
			}),
		);
		const apr = idOf(
			note(store, {
				...BASE,
				body: "The fourth fact.",
				ts: "2026-04-01T00:00:00.000Z",
			}),
		);
		amend(store, { id: apr, ts: "2026-02-01T00:00:00.000Z" });
		assert.deepEqual(order(store, BASE.scope), [jan, mar, apr]);
		assert.equal(row(store, apr).ts, "2026-02-01T00:00:00.000Z");
	});

	it("keeps the slot when the note time moves later", () => {
		const { store } = fresh();
		const jan = idOf(
			note(store, {
				...BASE,
				body: "The first fact.",
				ts: "2026-01-01T00:00:00.000Z",
			}),
		);
		const mar = idOf(
			note(store, {
				...BASE,
				body: "The third fact.",
				ts: "2026-03-01T00:00:00.000Z",
			}),
		);
		amend(store, { id: jan, ts: "2026-05-01T00:00:00.000Z" });
		assert.deepEqual(order(store, BASE.scope), [jan, mar]);
		assert.equal(row(store, jan).ts, "2026-05-01T00:00:00.000Z");
	});

	it("keeps the slot of a note with a hidden neighbor", () => {
		const { store } = fresh();
		const jan = idOf(
			note(store, {
				...BASE,
				body: "The first fact.",
				ts: "2026-01-01T00:00:00.000Z",
			}),
		);
		const mar = idOf(
			note(store, {
				...BASE,
				body: "The third fact.",
				ts: "2026-03-01T00:00:00.000Z",
			}),
		);
		hide(store, mar);
		const before = row(store, jan).pos;
		amend(store, { id: jan, ts: "2026-05-01T00:00:00.000Z" });
		assert.equal(row(store, jan).pos, before);
		assert.equal(row(store, mar).pos, 1);
	});

	it("deletes the nodes over the old slot of a retimed note", () => {
		const { store } = fresh();
		const id = idOf(
			note(store, {
				...BASE,
				body: "One fact.",
				ts: "2026-01-01T00:00:00.000Z",
			}),
		);
		addNode(store.handle(), "pair");
		amend(store, { id, ts: "2026-03-01T00:00:00.000Z" });
		assert.equal(
			count(
				store,
				"SELECT count(*) AS c FROM nodes WHERE scope = ?",
				BASE.scope,
			),
			0,
		);
	});

	it("keeps the stored time text of the same instant", () => {
		const { store } = fresh();
		const id = idOf(
			note(store, {
				...BASE,
				body: "One fact.",
				ts: "2026-01-01T09:30:00.000Z",
			}),
		);
		const pos = row(store, id).pos;
		amend(store, { id, ts: "2026-01-01T12:30:00.000+03:00" });
		assert.equal(row(store, id).ts, "2026-01-01T09:30:00.000Z");
		assert.equal(row(store, id).pos, pos);
	});

	it("refuses a malformed time and changes no row", () => {
		const { store } = fresh();
		const id = idOf(
			note(store, {
				...BASE,
				body: "One fact.",
				ts: "2026-01-01T09:30:00.000Z",
			}),
		);
		const before = row(store, id);
		const revision = store.rev();
		assert.throws(() => amend(store, { id, ts: "not a time" }), {
			code: "Data",
			message: "The time must be an ISO 8601 time.",
		});
		assert.deepEqual(row(store, id), before);
		assert.equal(store.rev(), revision);
	});

	it("stores the normalized text of a new time that another form gives", () => {
		const { store } = fresh();
		const id = idOf(
			note(store, {
				...BASE,
				body: "One fact.",
				ts: "2026-01-01T09:30:00.000Z",
			}),
		);
		amend(store, { id, ts: "2026-01-02T12:30:00.000+03:00" });
		assert.equal(row(store, id).ts, "2026-01-02T09:30:00.000Z");
	});

	it("changes the links of a note, and an absent field keeps them", () => {
		const { store } = fresh();
		const id = idOf(
			note(store, { ...BASE, body: "One fact.", refs: ["doc:one"] }),
		);
		assert.deepEqual(row(store, id).refs, '["doc:one"]');
		amend(store, { id, refs: ["doc:two", "doc:three"] });
		assert.deepEqual(JSON.parse(String(row(store, id).refs)), [
			"doc:two",
			"doc:three",
		]);
		amend(store, { id, body: "The changed fact." });
		assert.deepEqual(JSON.parse(String(row(store, id).refs)), [
			"doc:two",
			"doc:three",
		]);
	});

	it("clears the links of a note", () => {
		const { store } = fresh();
		const id = idOf(
			note(store, { ...BASE, body: "One fact.", refs: ["doc:one"] }),
		);
		amend(store, { id, refs: [] });
		assert.equal(row(store, id).refs, "[]");
	});
});
// #endregion FUNC_test_amendMetadata

// #region FUNC_test_hide
/**
 * @purpose Prove that a hide removes the index row and keeps the content row.
 */
describe("hide", () => {
	it("removes the index row", () => {
		const { store } = fresh();
		const created = note(store, { ...BASE, body: "hidecanaryzzq" });
		const id = idOf(created);
		assert.equal(ftsCount(store, "hidecanaryzzq"), 1);
		assert.equal(count(store, "SELECT count(*) AS c FROM fts_docsize"), 1);
		const hidden = hide(store, id, "No longer true.");
		assert.equal(hidden.state, "hidden");
		// The external-content table counts content rows, so a scan of fts stays one. The shadow table counts index rows.
		assert.equal(count(store, "SELECT count(*) AS c FROM fts"), 1);
		assert.equal(count(store, "SELECT count(*) AS c FROM fts_docsize"), 0);
		assert.equal(ftsCount(store, "hidecanaryzzq"), 0);
		assert.equal(row(store, id).state, "hidden");
	});
});
// #endregion FUNC_test_hide

// #region FUNC_test_restore
/**
 * @purpose Prove that a restore returns a hidden note to the view and refuses each other state.
 */
describe("restore", () => {
	it("returns a hidden note with its slot, content, index, and one journal entry", () => {
		const { store } = fresh();
		const created = note(store, {
			...BASE,
			body: "restorecanaryzzq",
			review_at: "2026-12-01",
			ts: "2026-01-01T00:00:00.000Z",
		});
		const id = idOf(created);
		note(store, {
			...BASE,
			body: "A later fact.",
			ts: "2026-02-01T00:00:00.000Z",
		});
		hide(store, id, "No longer true.");
		addNode(store.handle(), "A stale summary of the first slot.");
		assert.equal(ftsCount(store, "restorecanaryzzq"), 0);
		const before = row(store, id);
		vi.setSystemTime(new Date("2026-01-03T00:00:00.000Z"));
		const restored = restore(store, id, "Operator request.");
		vi.useRealTimers();
		assert.equal(restored.state, "live");
		assert.equal(restored.pos, 0);
		assert.equal(restored.body, "restorecanaryzzq");
		assert.equal(restored.review_at, "2026-12-01");
		assert.equal(restored.reviewed_at, null);
		assert.notEqual(restored.v, before.v);
		assert.equal(restored.modified_at, "2026-01-03T00:00:00.000Z");
		assert.equal(ftsCount(store, "restorecanaryzzq"), 1);
		assert.equal(count(store, "SELECT count(*) AS c FROM fts_docsize"), 2);
		assert.equal(count(store, "SELECT count(*) AS c FROM nodes"), 0);
		assert.deepEqual(slots(store, BASE.scope), [0, 1]);
		const entry = store
			.handle()
			.prepare(
				"SELECT op, target, scope, reason FROM journal ORDER BY seq DESC LIMIT 1",
			)
			.get();
		assert.deepEqual(
			{ ...entry },
			{
				op: "restore",
				target: id,
				scope: BASE.scope,
				reason: "Operator request.",
			},
		);
		assert.deepEqual(check(store), []);
	});

	it("keeps the supersede link and the content of the restored note", () => {
		const { store } = fresh();
		const older = note(store, { ...BASE, body: "restorecanaryzzq" });
		const next = note(store, {
			...BASE,
			body: "The replacing fact.",
			supersedes: [idOf(older)],
		});
		const restored = restore(store, idOf(older), "Operator request.");
		assert.equal(restored.state, "live");
		assert.equal(restored.superseded_by, idOf(next));
		assert.equal(restored.body, "restorecanaryzzq");
		assert.equal(ftsCount(store, "restorecanaryzzq"), 1);
	});

	it("keeps one index text after a rebuild and an amend of the hidden note", () => {
		const dir = mkdtempSync(join(tmpdir(), "memlens-notes-"));
		dirs.push(dir);
		const first = new Store(dir, "en");
		const id = idOf(note(first, { ...BASE, body: "oldword fact" }));
		hide(first, id, "No longer true.");
		first.close();
		// The rebuild must skip the hidden row because a restore inserts the current text
		// with no check. A leftover entry keeps the old words of the row.
		const second = new Store(dir, "zh");
		stores.push(second);
		amend(second, { id, body: "newword fact" });
		const restored = restore(second, id, "Operator request.");
		assert.equal(restored.state, "live");
		assert.equal(restored.body, "newword fact");
		assert.equal(ftsCount(second, "newword"), 1);
		assert.equal(ftsCount(second, "oldword"), 0);
	});

	it("refuses each target that is not hidden and moves no clock", () => {
		const { store } = fresh();
		const live = idOf(note(store, { ...BASE, body: "A live fact." }));
		const deleted = idOf(note(store, { ...BASE, body: "A deleted fact." }));
		hide(store, deleted, "No longer true.");
		store
			.handle()
			.prepare("UPDATE notes SET state = 'deleted' WHERE id = ?")
			.run(deleted);
		const cleared = idOf(note(store, { ...BASE, body: "A cleared fact." }));
		redact(store, cleared, "Operator request.");
		const rev = store.rev();
		for (const id of [live, deleted, cleared, "01J0Z0000000000000000000Z"])
			assert.throws(() => restore(store, id, "Operator request."), isData);
		assert.equal(store.rev(), rev);
		assert.equal(
			count(store, "SELECT count(*) AS c FROM notes WHERE state = 'live'"),
			1,
		);
		assert.equal(
			count(store, "SELECT count(*) AS c FROM journal WHERE op = 'restore'"),
			0,
		);
	});

	it("rolls back a failed restore and keeps the clock", () => {
		const { store } = fresh();
		const created = note(store, { ...BASE, body: "restorecanaryzzq" });
		const id = idOf(created);
		hide(store, id, "No longer true.");
		addNode(store.handle(), "A summary of the first slot.");
		const rev = store.rev();
		store
			.handle()
			.exec(
				`CREATE TRIGGER restore_stop BEFORE UPDATE OF state ON notes WHEN NEW.id = '${id}' BEGIN SELECT RAISE(ABORT, 'restore stop'); END`,
			);
		assert.throws(
			() => restore(store, id, "Operator request."),
			/restore stop/,
		);
		assert.equal(row(store, id).state, "hidden");
		assert.equal(ftsCount(store, "restorecanaryzzq"), 0);
		assert.equal(count(store, "SELECT count(*) AS c FROM nodes"), 1);
		assert.equal(
			count(store, "SELECT count(*) AS c FROM journal WHERE op = 'restore'"),
			0,
		);
		assert.equal(store.rev(), rev);
	});
});

/** Tell a Data refusal from another error. */
function isData(error: unknown): boolean {
	return error instanceof Error && "code" in error && error.code === "Data";
}
// #endregion FUNC_test_restore

// #region FUNC_test_redact
/**
 * @purpose Prove that a redact clears the content, the nodes, and the proposals.
 */
describe("redact", () => {
	it("clears content, nodes, and proposals", () => {
		const { store } = fresh();
		const marker = "redactcanaryzzq42";
		const created = note(store, { ...BASE, body: `A fact with ${marker}.` });
		const id = idOf(created);
		const db = store.handle();
		addNode(db, `A summary with ${marker}.`);
		db.prepare(
			"INSERT INTO proposals (id, scope, op, target, payload, created_at) VALUES (?, 'p:test', 'amend', ?, ?, ?)",
		).run(
			uuidV7Text(Date.now()),
			id,
			`{"body":"${marker}"}`,
			"2026-01-01T00:00:00.000Z",
		);
		assert.equal(count(store, "SELECT count(*) AS c FROM nodes"), 1);
		assert.equal(count(store, "SELECT count(*) AS c FROM proposals"), 1);
		const cleared = redact(store, id, "Operator request.");
		assert.equal(cleared.state, "deleted");
		assert.equal(cleared.cleared, true);
		assert.equal(cleared.body, "");
		assert.equal(cleared.longform, null);
		assert.equal(count(store, "SELECT count(*) AS c FROM nodes"), 0);
		assert.equal(count(store, "SELECT count(*) AS c FROM proposals"), 0);
		assert.equal(ftsCount(store, marker), 0);
	});

	it.each(["note", "scope"])(
		"clears content bytes from the database and log after a %s redaction",
		(target) => {
			const { store, dir } = fresh();
			const markers = [
				"redactbodycanaryzz77",
				"redactlongformcanaryzz77",
				"redactsummarycanaryzz77",
				"redactproposalcanaryzz77",
			];
			const created = note(store, {
				...BASE,
				body: `A fact with ${markers[0]}.`,
				longform: `${markers[1]} `.repeat(512),
			});
			const id = idOf(created);
			const db = store.handle();
			addNode(db, `${markers[2]} `.repeat(512));
			db.prepare(
				"INSERT INTO proposals (id, scope, op, target, payload, created_at) VALUES (?, 'p:test', 'amend', ?, ?, ?)",
			).run(
				uuidV7Text(Date.now()),
				id,
				JSON.stringify({ body: `${markers[3]} `.repeat(512) }),
				"2026-01-01T00:00:00.000Z",
			);
			assert.equal(store.truncate(), true);
			const path = join(dir, "memlens.db");
			const before = readFileSync(path);
			for (const marker of markers) assert.equal(before.includes(marker), true);
			if (target === "note") {
				assert.equal(redact(store, id, "Operator request.").cleared, true);
			} else {
				assert.equal(
					scopeAction(store, BASE.scope, "redact", "Operator request."),
					1,
				);
			}
			assert.ok(
				Number(db.prepare("PRAGMA freelist_count").get()?.freelist_count) > 0,
			);
			const wal = join(dir, "memlens.db-wal");
			assert.equal(statSync(wal).size, 0);
			for (const file of [path, wal]) {
				const bytes = readFileSync(file);
				for (const marker of markers) {
					assert.equal(bytes.includes(marker), false, `${file}: ${marker}`);
				}
			}
		},
	);
});
// #endregion FUNC_test_redact

// #region FUNC_test_scopeAction
/**
 * @purpose Prove that one scope action changes the whole set in one transaction and empties the log.
 */
describe("scope action", () => {
	it("redacts each row that is not deleted and truncates the log", () => {
		const { store, dir } = fresh();
		const marker = "sweepecanaryzzq42";
		const live = note(store, { ...BASE, body: `A live fact ${marker}.` });
		const hidden = note(store, { ...BASE, body: "A hidden fact." });
		hide(store, idOf(hidden), "No longer true.");
		const gone = note(store, { ...BASE, body: "A deleted fact." });
		redact(store, idOf(gone), "Operator request.");
		const changed = scopeAction(store, "p:test", "redact", "Operator request.");
		assert.equal(changed, 2);
		for (const created of [live, hidden, gone]) {
			const cleared = row(store, idOf(created));
			assert.equal(field(cleared, "state"), "deleted");
			assert.equal(Number(field(cleared, "cleared")), 1);
			assert.equal(field(cleared, "body"), "");
		}
		assert.equal(ftsCount(store, marker), 0);
		assert.equal(
			count(store, "SELECT count(*) AS c FROM journal WHERE op = 'redact'"),
			3,
		);
		assert.equal(statSync(join(dir, "memlens.db-wal")).size, 0);
	});

	it("hides live rows only", () => {
		const { store } = fresh();
		const live = note(store, { ...BASE, body: "A live fact." });
		const hidden = note(store, { ...BASE, body: "A hidden fact." });
		hide(store, idOf(hidden), "No longer true.");
		const cleared = note(store, { ...BASE, body: "A cleared fact." });
		redact(store, idOf(cleared), "Operator request.");
		const changed = scopeAction(store, "p:test", "hide", "Operator request.");
		assert.equal(changed, 1);
		assert.equal(field(row(store, idOf(live)), "state"), "hidden");
		assert.equal(field(row(store, idOf(live)), "body"), "A live fact.");
		assert.equal(field(row(store, idOf(hidden)), "state"), "hidden");
		assert.equal(field(row(store, idOf(cleared)), "state"), "deleted");
		assert.equal(
			count(store, "SELECT count(*) AS c FROM journal WHERE op = 'hide'"),
			2,
		);
	});

	it("rolls back the whole set when one row fails", () => {
		const { store } = fresh();
		const first = idOf(note(store, { ...BASE, body: "First fact." }));
		const second = idOf(note(store, { ...BASE, body: "Second fact." }));
		addNode(store.handle(), "A summary of the first slot.");
		const rev = store.rev();
		store
			.handle()
			.exec(
				`CREATE TRIGGER scope_stop BEFORE UPDATE OF state ON notes WHEN NEW.id = '${second}' BEGIN SELECT RAISE(ABORT, 'scope stop'); END`,
			);
		assert.throws(
			() => scopeAction(store, "p:test", "hide", "Operator request."),
			/scope stop/,
		);
		assert.equal(field(row(store, first), "state"), "live");
		assert.equal(field(row(store, second), "state"), "live");
		assert.equal(count(store, "SELECT count(*) AS c FROM nodes"), 1);
		assert.equal(
			count(store, "SELECT count(*) AS c FROM journal WHERE op = 'hide'"),
			0,
		);
		assert.equal(store.rev(), rev);
	});
});
// #endregion FUNC_test_scopeAction

// #region FUNC_test_review
/**
 * @purpose Prove that a review changes the review fields and leaves the content and the nodes.
 */
describe("review", () => {
	it("keeps modified_at and the node rows", () => {
		const { store } = fresh();
		const created = note(store, { ...BASE, body: "reviewcanary" });
		const id = idOf(created);
		addNode(store.handle(), "A summary.");
		const before = row(store, id);
		const reviewed = review(store, id, "2026-12-01");
		assert.equal(reviewed.review_at, "2026-12-01");
		assert.notEqual(reviewed.reviewed_at, null);
		assert.equal(reviewed.v_review, reviewed.v);
		assert.equal(reviewed.modified_at, before.modified_at);
		assert.equal(field(row(store, id), "modified_at"), before.modified_at);
		assert.equal(count(store, "SELECT count(*) AS c FROM nodes"), 1);
		assert.equal(ftsCount(store, "reviewcanary"), 1);
	});
});
// #endregion FUNC_test_review

// #region FUNC_test_move
/**
 * @purpose Prove that one bulk move keeps the key order, the fields, the index, the nodes, and the clock.
 * @invariants A failed row rolls back each moved row of the same call.
 */
describe("move", () => {
	const src = "p:src" as ScopeKey;
	const dst = "p:dst" as ScopeKey;

	it("places each moved note by its id, whatever its note time", () => {
		const { store } = fresh();
		const january = note(store, {
			...BASE,
			scope: src,
			body: "A fact of January.",
			id: "01JAN0000000000000000000A",
			ts: "2026-01-01T00:00:00.000Z",
		});
		const local = note(store, {
			...BASE,
			scope: dst,
			body: "A fact of the destination.",
			id: "01MID0000000000000000000B",
			ts: "2026-01-15T00:00:00.000Z",
		});
		const late = note(store, {
			...BASE,
			scope: src,
			body: "A fact of a later moment.",
			id: "01LAT0000000000000000000C",
			ts: "2026-02-01T00:00:00.000Z",
		});
		const result = move(store, src, dst);
		assert.equal(result.moved, 2);
		assert.deepEqual(result.skipped, []);
		// The moved rows stand by their id, so the older note time takes no place.
		assert.deepEqual(order(store, dst), [
			idOf(january),
			idOf(late),
			idOf(local),
		]);
		assert.deepEqual(slots(store, dst), [0, 1, 2]);
		assert.equal(
			count(store, "SELECT count(*) AS c FROM notes WHERE scope = ?", src),
			0,
		);
	});

	it("keeps the state and the fields outside the move", () => {
		const { store } = fresh();
		const live = note(store, {
			...BASE,
			scope: src,
			body: "A live fact.",
			ts: "2026-03-01T00:00:00.000Z",
			review_at: "2026-12-01",
			refs: ["p:src#0"],
		});
		const hidden = note(store, {
			...BASE,
			scope: src,
			body: "A hidden fact.",
			ts: "2026-04-01T00:00:00.000Z",
		});
		const deleted = note(store, {
			...BASE,
			scope: src,
			body: "A deleted fact with its content.",
			ts: "2026-05-01T00:00:00.000Z",
		});
		hide(store, idOf(hidden), "No longer true.");
		// The schema allows a deleted row that still holds its content.
		store
			.handle()
			.prepare("UPDATE notes SET state = 'deleted' WHERE id = ?")
			.run(idOf(deleted));
		const before = row(store, idOf(live));
		const result = move(store, src, dst);
		assert.equal(result.moved, 3);
		assert.equal(row(store, idOf(live)).scope, dst);
		assert.deepEqual(stable(row(store, idOf(live))), stable(before));
		assert.equal(row(store, idOf(hidden)).state, "hidden");
		const clearedState = row(store, idOf(deleted));
		assert.equal(clearedState.state, "deleted");
		assert.equal(clearedState.cleared, 0);
		assert.equal(clearedState.body, "A deleted fact with its content.");
		const versions = [idOf(live), idOf(hidden), idOf(deleted)].map((id) =>
			field(row(store, id), "v"),
		);
		assert.equal(new Set(versions).size, 1);
		assert.notEqual(versions[0], field(before, "v"));
		assert.equal(field(row(store, idOf(live)), "v_content"), versions[0]);
	});

	it("finds each moved note in the new scope only, with a clean store", () => {
		const { store } = fresh();
		const created = note(store, {
			...BASE,
			scope: src,
			body: "A movecanary fact.",
		});
		assert.equal(
			search(store, { query: "movecanary", scopes: [src] }, nowIso()).length,
			1,
		);
		move(store, src, dst);
		assert.deepEqual(
			search(store, { query: "movecanary", scopes: [src] }, nowIso()),
			[],
		);
		const found = search(
			store,
			{ query: "movecanary", scopes: [dst] },
			nowIso(),
		);
		assert.deepEqual(
			found.map((hit) => hit.id),
			[idOf(created)],
		);
		assert.equal(found[0]?.scope, dst);
		assert.deepEqual(
			search(store, { query: "movecanary" }, nowIso()).map((hit) => hit.id),
			[idOf(created)],
		);
		assert.deepEqual(check(store), []);
	});

	it("drops the covered nodes of both scopes and writes one move entry per row", () => {
		const { store } = fresh();
		const db = store.handle();
		const first = note(store, {
			...BASE,
			scope: src,
			body: "The first fact.",
			ts: "2026-01-01T00:00:00.000Z",
		});
		const second = note(store, {
			...BASE,
			scope: src,
			body: "The second fact.",
			ts: "2026-02-01T00:00:00.000Z",
		});
		const third = note(store, {
			...BASE,
			scope: src,
			body: "The third fact.",
			ts: "2026-03-01T00:00:00.000Z",
		});
		note(store, {
			...BASE,
			scope: dst,
			body: "A settled fact of the destination.",
			ts: "2026-09-01T00:00:00.000Z",
		});
		addNode(db, "A summary of the source head.", src, 0);
		addNode(db, "A summary of the source tail.", src, 2);
		addNode(db, "A summary of the destination.", dst, 0);
		assert.equal(count(store, "SELECT count(*) AS c FROM nodes"), 3);
		assert.equal(move(store, src, dst).moved, 3);
		assert.equal(count(store, "SELECT count(*) AS c FROM nodes"), 0);
		const entries = store
			.handle()
			.prepare(
				"SELECT target, scope FROM journal WHERE op = 'move' ORDER BY seq",
			)
			.all();
		assert.deepEqual(
			entries.map((entry) => [String(entry.target), String(entry.scope)]),
			[
				[idOf(first), dst],
				[idOf(second), dst],
				[idOf(third), dst],
			],
		);
		assert.equal(
			count(store, "SELECT count(*) AS c FROM journal WHERE op = 'amend'"),
			0,
		);
	});

	it("drops a covering node when the destination has no notes", () => {
		const { store } = fresh();
		note(store, { ...BASE, scope: src, body: "A fact to move." });
		addNode(store.handle(), "A stale summary of the destination.", dst);
		assert.equal(move(store, src, dst).moved, 1);
		assert.equal(count(store, "SELECT count(*) AS c FROM nodes"), 0);
		assert.deepEqual(check(store), []);
	});

	it("keeps each cleared note at its address and reports its position", () => {
		const { store } = fresh();
		const head = note(store, {
			...BASE,
			scope: src,
			body: "A fact of January.",
			ts: "2026-01-01T00:00:00.000Z",
		});
		const cleared = note(store, {
			...BASE,
			scope: src,
			body: "A fact to clear.",
			ts: "2026-02-01T00:00:00.000Z",
		});
		const tail = note(store, {
			...BASE,
			scope: src,
			body: "A fact of March.",
			ts: "2026-03-01T00:00:00.000Z",
		});
		redact(store, idOf(cleared), "Operator request.");
		const result = move(store, src, dst);
		assert.equal(result.moved, 2);
		assert.deepEqual(result.skipped, [1]);
		assert.deepEqual(order(store, dst), [idOf(head), idOf(tail)]);
		assert.deepEqual(order(store, src), [idOf(cleared)]);
		const kept = row(store, idOf(cleared));
		assert.equal(kept.scope, src);
		// The reported address is the source address before the move. The row is now the only
		// row of the source, so its slot is 0.
		assert.equal(kept.pos, 0);
		assert.equal(kept.cleared, 1);
		assert.equal(kept.body, "");
	});

	it("counts the candidates of a dry run and writes no row", () => {
		const { store } = fresh();
		const head = note(store, {
			...BASE,
			scope: src,
			body: "A fact to move.",
			ts: "2026-01-01T00:00:00.000Z",
		});
		const cleared = note(store, {
			...BASE,
			scope: src,
			body: "A fact to clear.",
			ts: "2026-02-01T00:00:00.000Z",
		});
		const tail = note(store, {
			...BASE,
			scope: src,
			body: "A fact to move too.",
			ts: "2026-03-01T00:00:00.000Z",
		});
		redact(store, idOf(cleared), "Operator request.");
		const rev = store.rev();
		const result = move(store, src, dst, { dryRun: true });
		assert.equal(result.moved, 2);
		assert.deepEqual(result.skipped, [1]);
		assert.equal(store.rev(), rev);
		assert.deepEqual(order(store, src), [
			idOf(head),
			idOf(cleared),
			idOf(tail),
		]);
		assert.equal(
			count(store, "SELECT count(*) AS c FROM notes WHERE scope = ?", dst),
			0,
		);
		assert.equal(
			count(store, "SELECT count(*) AS c FROM journal WHERE op = 'move'"),
			0,
		);
	});

	it("writes nothing for the same scope, an empty source, or a second move", () => {
		const { store } = fresh();
		note(store, { ...BASE, scope: src, body: "A fact that stays for now." });
		const rev = store.rev();
		assert.deepEqual(move(store, src, src), { moved: 0, skipped: [] });
		assert.deepEqual(move(store, "p:empty" as ScopeKey, dst), {
			moved: 0,
			skipped: [],
		});
		assert.equal(store.rev(), rev);
		assert.deepEqual(move(store, src, dst), { moved: 1, skipped: [] });
		const after = store.rev();
		assert.deepEqual(move(store, src, dst), { moved: 0, skipped: [] });
		assert.equal(store.rev(), after);
	});

	it("rolls back each moved row when one row fails", () => {
		const { store } = fresh();
		const first = note(store, {
			...BASE,
			scope: src,
			body: "The first fact.",
			ts: "2026-01-01T00:00:00.000Z",
		});
		const second = note(store, {
			...BASE,
			scope: src,
			body: "The second fact.",
			ts: "2026-02-01T00:00:00.000Z",
		});
		const rev = store.rev();
		store
			.handle()
			.exec(
				`CREATE TRIGGER move_stop BEFORE UPDATE OF scope ON notes WHEN NEW.id = '${idOf(second)}' BEGIN SELECT RAISE(ABORT, 'move stop'); END`,
			);
		assert.throws(() => move(store, src, dst), /move stop/);
		assert.deepEqual(order(store, src), [idOf(first), idOf(second)]);
		assert.deepEqual(slots(store, src), [0, 1]);
		assert.equal(
			count(store, "SELECT count(*) AS c FROM notes WHERE scope = ?", dst),
			0,
		);
		assert.equal(
			count(store, "SELECT count(*) AS c FROM journal WHERE op = 'move'"),
			0,
		);
		assert.equal(store.rev(), rev);
	});

	it("stands by id in an occupied scope", () => {
		const { store } = fresh();
		const december = note(store, {
			...BASE,
			scope: dst,
			body: "A fact of December.",
			id: "01DEC0000000000000000000A",
			ts: "2025-12-01T00:00:00.000Z",
		});
		const january = note(store, {
			...BASE,
			scope: dst,
			body: "A fact of January.",
			id: "01JAN0000000000000000000B",
			ts: "2026-01-01T00:00:00.000Z",
		});
		const february = note(store, {
			...BASE,
			scope: src,
			body: "A fact of February.",
			id: "01FEB0000000000000000000C",
			ts: "2026-02-01T00:00:00.000Z",
		});
		assert.equal(move(store, src, dst).moved, 1);
		// The incoming id sorts between the two local ids, so no write appends it.
		assert.deepEqual(order(store, dst), [
			idOf(december),
			idOf(february),
			idOf(january),
		]);
		assert.deepEqual(slots(store, dst), [0, 1, 2]);
	});

	it("deletes each node from the lowest slot that a moved row takes", () => {
		const { store } = fresh();
		const db = store.handle();
		const first = note(store, {
			...BASE,
			scope: dst,
			body: "A fact of the destination.",
			id: "01AAA0000000000000000000A",
			ts: "2026-01-01T00:00:00.000Z",
		});
		const second = note(store, {
			...BASE,
			scope: dst,
			body: "A second fact of the destination.",
			id: "01CCC0000000000000000000C",
			ts: "2026-03-01T00:00:00.000Z",
		});
		note(store, {
			...BASE,
			scope: src,
			body: "A fact of the source.",
			id: "01BBB0000000000000000000B",
			ts: "2026-02-01T00:00:00.000Z",
		});
		addNode(db, "A summary of the destination.", dst, 0);
		assert.equal(move(store, src, dst).moved, 1);
		// The incoming id sorts between the two local ids, so the change starts at slot 1.
		assert.deepEqual(order(store, dst), [
			idOf(first),
			"01BBB0000000000000000000B",
			idOf(second),
		]);
		// The node over the changed slots goes, and the store stays valid.
		assert.equal(
			count(store, "SELECT count(*) AS c FROM nodes WHERE scope = ?", dst),
			0,
		);
	});
});
// #endregion FUNC_test_move

function field(item: Record<string, unknown>, key: string): string {
	return String(item[key]);
}
