/**
 * #region moduleContract
 * @purpose Hold the console controller to its visible behaviour: one action at a time, the newest
 * answer, the status time, the failed read and its retry, the stored choices, the dialog path, the
 * runtime watch, and the reset rules.
 * @scope The controller actions and the state snapshots. NOT: the markup and the transport.
 * #endregion moduleContract
 */

import type {
	BuildInput,
	IndexHit,
	NoteKind,
	ScopeKey,
	SliceLine,
} from "@memlens/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConsoleRuntime, OpenedTarget } from "../../src/model/console.js";
import { DEFAULT_ROUTE, routeOf } from "../../src/route.js";
import type { View } from "../../src/types.js";
import {
	deferred,
	entryOf,
	type Harness,
	harness,
	routeOfState,
	stateOf,
	viewOf,
} from "./helpers.js";

/** The calls of one port method. */
const callsOf = (h: Harness, method: string) =>
	h.calls.filter((call) => call.method === method);

beforeEach(() => {
	vi.useFakeTimers();
	vi.spyOn(console, "debug").mockImplementation(() => undefined);
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe("console controller guard", () => {
	it("holds one action at a time", async () => {
		const gate = deferred<unknown>();
		const h = harness({ action: () => gate.promise });
		const first = h.call.action("review", { target: "project:alpha#1" });
		expect(h.state().busy).toBe(true);
		await h.call.action("forget", { target: "project:alpha#2" });
		expect(h.state().status).toEqual({ text: "busyAction", error: true });
		expect(callsOf(h, "action")).toHaveLength(1);
		gate.resolve({ ok: true });
		await first;
		expect(h.state().busy).toBe(false);
	});

	it("keeps the place that a save crosses", async () => {
		const gate = deferred<unknown>();
		const h = harness({ action: () => gate.promise });
		const saving = h.call.action("review", { target: "project:alpha#1" });
		await h.call.restore({
			...DEFAULT_ROUTE,
			profile: "default",
			scope: "project:alpha",
			target: "project:alpha#4",
		});
		const writes = h.writes.length;
		gate.resolve({ ok: true });
		await saving;
		expect(h.state().selection?.target).toBe("project:alpha#4");
		expect(h.writes).toHaveLength(writes);
		expect(callsOf(h, "view")).toHaveLength(1);
	});

	it("keeps the view of the newest generation", async () => {
		const older = deferred<View>();
		const newer = deferred<View>();
		let index = 0;
		const h = harness({
			view: () => (index++ === 0 ? older.promise : newer.promise),
		});
		const first = h.call.reload();
		const second = h.call.reload();
		newer.resolve(viewOf("default", "project:beta"));
		await second;
		older.resolve(viewOf("default", "project:alpha"));
		await first;
		expect(h.state().scope).toBe("project:beta");
		expect(h.state().model?.scope).toBe("project:beta");
	});

	it("drops an open answer of an older generation", async () => {
		const gate = deferred<OpenedTarget>();
		const h = harness({ open: () => gate.promise });
		const open = h.call.openTarget("project:alpha#1");
		await h.call.reload();
		gate.resolve(entryOf("project:alpha", 1));
		await open;
		expect(h.state().selection).toBeUndefined();
	});

	it.each(["catalog", "edit"] as const)(
		"drops a stale %s answer after a newer open",
		async (kind) => {
			const entry = deferred<OpenedTarget>();
			const children = deferred<readonly SliceLine[]>();
			const h = harness({
				open: () => entry.promise,
				catalog: () => children.promise,
			});
			const first =
				kind === "catalog"
					? h.call.openCatalog({ start: 0, level: 1 })
					: h.call.editNote("project:alpha#1", false);
			entry.resolve(entryOf("project:alpha", 2));
			await h.call.openTarget("project:alpha#2");
			const writes = h.writes.length;
			children.resolve([]);
			await first;
			expect(h.state().selection?.target).toBe("project:alpha#2");
			expect(h.state().dialog).toBeNull();
			expect(h.writes).toHaveLength(writes);
		},
	);

	it.each(["catalog", "edit", "search"] as const)(
		"drops a stale %s answer after a view load",
		async (kind) => {
			const entry = deferred<OpenedTarget>();
			const children = deferred<readonly SliceLine[]>();
			const found = deferred<readonly IndexHit[]>();
			const h = harness({
				open: () => entry.promise,
				catalog: () => children.promise,
				search: () => found.promise,
			});
			const first =
				kind === "catalog"
					? h.call.openCatalog({ start: 0, level: 1 })
					: kind === "edit"
						? h.call.editNote("project:alpha#1", false)
						: h.call.search({
								query: "old",
								kinds: [],
								since: "",
								until: "",
								due: false,
								limit: "10",
								searchScope: null,
							});
			await h.call.reload();
			const writes = h.writes.length;
			entry.resolve(entryOf("project:alpha", 1));
			children.resolve([]);
			found.resolve([
				{
					addr: "project:alpha#1",
					scope: "project:alpha",
					pos: 1,
					id: "id",
					ts: "2026-11-14",
					kind: "fact",
					body: "old",
					longformChars: 0,
					review_at: null,
				},
			]);
			await first;
			expect(h.state().selection).toBeUndefined();
			expect(h.state().dialog).toBeNull();
			expect(h.state().hits).toEqual([]);
			expect(h.writes).toHaveLength(writes);
		},
	);

	it("keeps an open current across a search", async () => {
		const gate = deferred<OpenedTarget>();
		const h = harness({ open: () => gate.promise });
		const open = h.call.openTarget("project:alpha#1");
		await h.call.search({
			query: "words",
			kinds: [],
			since: "",
			until: "",
			due: false,
			limit: "10",
			searchScope: null,
		});
		gate.resolve(entryOf("project:alpha", 1));
		await open;
		expect(h.state().selection?.target).toBe("project:alpha#1");
	});

	it("reports the error of a failed action and stays ready", async () => {
		const h = harness({
			action: async () => {
				throw new Error("The note does not exist.");
			},
		});
		await h.call.action("review", { target: "project:alpha#9" });
		expect(h.state().status).toEqual({
			text: "The note does not exist.",
			error: true,
		});
		expect(h.state().busy).toBe(false);
	});
});

describe("console controller status", () => {
	it("clears a success message after 2.5 seconds", async () => {
		const h = harness();
		await h.call.action("review", { target: "project:alpha#1" });
		expect(h.state().status).toEqual({ text: "saved", error: false });
		vi.advanceTimersByTime(2499);
		expect(h.state().status.text).toBe("saved");
		vi.advanceTimersByTime(1);
		expect(h.state().status).toEqual({ text: "", error: false });
	});

	it("keeps an error message for 8 seconds", async () => {
		const h = harness({
			action: async () => {
				throw new Error("broken");
			},
		});
		await h.call.action("review", { target: "project:alpha#1" });
		expect(h.state().status).toEqual({ text: "broken", error: true });
		vi.advanceTimersByTime(7999);
		expect(h.state().status.text).toBe("broken");
		vi.advanceTimersByTime(1);
		expect(h.state().status).toEqual({ text: "", error: false });
	});

	it("cancels the timer of an older message", async () => {
		const h = harness();
		await h.call.action("review", { target: "project:alpha#1" });
		vi.advanceTimersByTime(1000);
		h.call.clearStatus();
		expect(h.state().status).toEqual({ text: "", error: false });
		vi.advanceTimersByTime(5000);
		expect(h.state().status).toEqual({ text: "", error: false });
	});

	it("shows the loading message until the view answers", async () => {
		const gate = deferred<View>();
		const h = harness({ view: () => gate.promise });
		const reload = h.call.reload();
		expect(h.state().status.text).toBe("loading");
		gate.resolve(viewOf());
		await reload;
		expect(h.state().status).toEqual({ text: "", error: false });
	});

	it("keeps the text of a failed read until a retry answers", async () => {
		let index = 0;
		const h = harness({
			view: async () => {
				if (index++ === 0) throw new Error("The host is closed.");
				return viewOf();
			},
		});

		await h.call.reload();
		expect(h.state().loadError).toBe("The host is closed.");
		expect(h.state().status.error).toBe(true);
		expect(h.state().model).toBeUndefined();

		await h.call.reload();
		expect(h.state().loadError).toBe("");
		expect(h.state().model?.screen).toBe("overview");
	});
});

describe("console controller choices", () => {
	it("keeps the language and gives English to an unknown code", () => {
		const h = harness();
		h.call.setLanguage("ru");
		expect(h.state().lang).toBe("ru");
		expect(h.storage.data["memlens.lang"]).toBe("ru");
		h.call.setLanguage("xx");
		expect(h.state().lang).toBe("en");
		expect(h.storage.data["memlens.lang"]).toBe("en");
	});

	it("keeps the theme and gives the system setting to an unknown code", () => {
		const h = harness();
		h.call.setTheme("dark");
		expect(h.state().theme).toBe("dark");
		expect(h.storage.data["memlens.theme"]).toBe("dark");
		h.call.setTheme("purple");
		expect(h.state().theme).toBe("system");
		expect(h.storage.data["memlens.theme"]).toBe("system");
	});
});

describe("console controller dialog", () => {
	it("opens the create form on the current scope and closes it", () => {
		const h = harness();
		h.call.newNote();
		expect(h.state().dialog).toEqual({
			mode: "create",
			target: "",
			body: "",
			longform: "",
			scope: "project:alpha",
			kind: "note",
			supersedes: "",
			links: [],
			id: "",
			supersededBy: "",
			ts: "",
			refs: "",
		});
		h.call.closeDialog();
		expect(h.state().dialog).toBeNull();
	});

	it("sends a new note with the scope of the form", async () => {
		const h = harness();
		h.call.newNote();
		await h.call.saveDialog({
			body: "one line",
			longform: "document",
			scope: "team:beta",
			kind: "task",
			supersedes: "",
		});
		expect(callsOf(h, "action")[0]?.name).toBe("note");
		expect(callsOf(h, "action")[0]?.fields).toEqual({
			profile: "default",
			scope: "team:beta",
			body: "one line",
			longform: "document",
			kind: "task",
			supersedes: "",
		});
		expect(h.state().dialog).toBeNull();
	});

	it("opens the amend form from the open answer and sends the target", async () => {
		const h = harness({
			open: async () => entryOf("project:alpha", 3, { noteKind: "fact" }),
		});
		await h.call.editNote("project:alpha#3", false);
		expect(h.state().dialog).toEqual({
			mode: "amend",
			target: "project:alpha#3",
			body: "body",
			longform: "",
			scope: "project:alpha",
			kind: "fact",
			supersedes: "",
			links: [],
			id: "project:alpha#3",
			supersededBy: "",
			ts: "2026-11-14T10:00:00.000Z",
			refs: "",
			review_at: "",
		});
		await h.call.saveDialog({
			body: "new body",
			longform: "doc",
			scope: "team:beta",
			kind: "fact",
			supersedes: "",
		});
		expect(callsOf(h, "action")[0]?.name).toBe("amend");
		expect(callsOf(h, "action")[0]?.fields).toEqual({
			profile: "default",
			scope: "project:alpha",
			body: "new body",
			longform: "doc",
			kind: "fact",
			supersedes: "",
			target: "project:alpha#3",
			dest: "team:beta",
		});
	});

	it("opens the stored metadata only for an amendment", async () => {
		const h = harness({
			open: async () =>
				entryOf("project:alpha", 3, {
					id: "01M8FBJVXRX1AHQD3BN4NMZJVG",
					ts: "2026-11-27T10:15:23.123Z",
					refs: ["https://example.com/a", "https://example.com/b"],
					review_at: "2027-11-27T11:30:00.000Z",
					superseded_by: "project:alpha#9",
				}),
		});
		await h.call.editNote("project:alpha#3", false);
		expect(h.state().dialog).toMatchObject({
			id: "01M8FBJVXRX1AHQD3BN4NMZJVG",
			ts: "2026-11-27T10:15:23.123Z",
			refs: "https://example.com/a\nhttps://example.com/b",
			review_at: "2027-11-27T11:30:00.000Z",
			supersededBy: "project:alpha#9",
		});
		await h.call.editNote("project:alpha#3", true);
		expect(h.state().dialog).toMatchObject({
			id: "",
			ts: "",
			supersededBy: "",
		});
		expect(h.state().dialog?.review_at).toBeUndefined();
	});

	it("refreshes search addresses after an amendment changes the time", async () => {
		const h = harness(
			{
				open: async () => entryOf("project:alpha", 0),
				search: async () => [
					{
						addr: "project:alpha#1",
						scope: "project:alpha",
						pos: 1,
						id: "note-id",
						ts: "2026-11-28T09:00:00.000Z",
						kind: "fact",
						body: "body",
						longformChars: 0,
						review_at: null,
					},
				],
			},
			{ screen: "search" },
		);
		await h.call.editNote("project:alpha#0", false);
		const dialog = h.state().dialog;
		if (!dialog) throw new Error("The dialog is absent.");
		await h.call.saveDialog({ ...dialog, ts: "2026-11-28T09:00:00.000Z" });
		expect(h.state().hits.map((hit) => hit.addr)).toEqual(["project:alpha#1"]);
	});

	it.each([null, "2027-11-27T09:00:00.000Z"])(
		"keeps unchanged links and review state (%s)",
		async (reviewAt) => {
			const h = harness({
				open: async () =>
					entryOf("project:alpha", 3, {
						refs: ["https://example.com/a,b"],
						review_at: reviewAt,
					}),
			});
			await h.call.editNote("project:alpha#3", false);
			const dialog = h.state().dialog;
			if (!dialog) throw new Error("The dialog is absent.");
			await h.call.saveDialog({ ...dialog, body: "changed" });
			expect(callsOf(h, "action")[0]?.fields).not.toHaveProperty("refs");
			expect(callsOf(h, "action")[0]?.fields).not.toHaveProperty("review_at");
			await h.call.editNote("project:alpha#3", false);
			await h.call.saveDialog({ ...dialog, review_at: "" });
			expect(callsOf(h, "action")[1]?.fields).not.toHaveProperty("review_at");
		},
	);

	it.each([
		["project:alpha#1, project:alpha#2", ""],
		["", ""],
		[
			"  project:alpha#2 , project:alpha#4, , project:alpha#5  ",
			"project:alpha#4, project:alpha#5",
		],
	])("sends only new supersede targets from %s", async (supersedes, added) => {
		const h = harness({
			open: async () =>
				entryOf("project:alpha", 3, {
					supersedes: ["project:alpha#1", "project:alpha#2"],
				}),
		});
		await h.call.editNote("project:alpha#3", false);
		expect(h.state().dialog).toMatchObject({
			mode: "amend",
			supersedes: "project:alpha#1, project:alpha#2",
			links: ["project:alpha#1", "project:alpha#2"],
		});
		await h.call.saveDialog({
			body: "body",
			longform: "",
			scope: "project:alpha",
			kind: "fact",
			supersedes,
		});
		expect(callsOf(h, "action")[0]?.fields).toMatchObject({
			supersedes: added,
		});
	});

	it("opens the supersede form with the record address", async () => {
		const h = harness({ open: async () => entryOf("project:alpha", 3) });
		await h.call.editNote("project:alpha#3", true);
		expect(h.state().dialog).toMatchObject({
			mode: "supersede",
			target: "project:alpha#3",
			supersedes: "project:alpha#3",
		});
		await h.call.saveDialog({
			body: "next",
			longform: "",
			scope: "project:alpha",
			kind: "fact",
			supersedes: "project:alpha#3",
		});
		expect(callsOf(h, "action")[0]?.name).toBe("note");
		expect(callsOf(h, "action")[0]?.fields).toMatchObject({
			scope: "project:alpha",
			supersedes: "project:alpha#3",
		});
	});

	it("opens the record of another scope with its note kind", async () => {
		const h = harness({
			open: async () => entryOf("team:beta", 1, { noteKind: "task" }),
		});
		await h.call.editNote("team:beta#1", false);
		expect(h.state().dialog?.kind).toBe("task");
		expect(h.state().dialog?.scope).toBe("team:beta");
	});
});

describe("console controller reset", () => {
	it("clears the selection, the hits, the job, and the search scope", async () => {
		const h = harness();
		h.store.set({
			selection: {
				target: "x",
				result: { kind: "children", children: [], text: "" },
			},
			hits: [],
			searchScope: "team:beta",
			job: { inputs: [], job: "task", profile: "default", scope: "x" },
			jobError: "failed",
		});
		await h.call.reset("project:beta");
		const state = h.state();
		expect(state.scope).toBe("project:beta");
		expect(state.selection).toBeUndefined();
		expect(state.hits).toEqual([]);
		expect(state.searchScope).toBeNull();
		expect(state.job).toBeUndefined();
		expect(state.jobError).toBe("");
		expect(callsOf(h, "view")[0]?.fields).toMatchObject({
			scope: "project:beta",
		});
	});

	it("closes the record dialog of the left place", async () => {
		const h = harness({ open: async () => entryOf("project:alpha", 3) });
		await h.call.editNote("project:alpha#3", false);
		expect(h.state().dialog?.target).toBe("project:alpha#3");
		await h.call.restore({
			...DEFAULT_ROUTE,
			profile: "default",
			scope: "project:beta",
		});
		expect(h.state().scope).toBe("project:beta");
		expect(h.state().dialog).toBeNull();
	});

	it("loads the view before the search of a place", async () => {
		const h = harness();
		await h.call.restore({
			...DEFAULT_ROUTE,
			screen: "search",
			profile: "default",
			scope: "project:alpha",
			query: "words",
		});
		expect(h.calls.map((call) => call.method)).toEqual(["view", "search"]);
		expect(h.state().query).toBe("words");
		expect(h.writes.at(-1)?.step).toBe("replace");
	});

	it("stops a replaced place before its search and its open", async () => {
		const gate = deferred<View>();
		let index = 0;
		const h = harness({
			view: () => (index++ === 0 ? gate.promise : Promise.resolve(viewOf())),
		});
		const restoring = h.call.restore({
			...DEFAULT_ROUTE,
			screen: "search",
			profile: "default",
			scope: "project:alpha",
			target: "project:alpha#1",
			query: "words",
		});
		await h.call.navigate("tree");
		gate.resolve(viewOf("default", "project:alpha", { screen: "search" }));
		await restoring;
		expect(callsOf(h, "search")).toHaveLength(0);
		expect(callsOf(h, "open")).toHaveLength(0);
		expect(h.state().screen).toBe("tree");
	});

	it("falls back to the first place when the host rejects the place", async () => {
		const h = harness({
			view: async (fields) => {
				if (fields.profile === "gone") throw new Error("The scope is absent.");
				return viewOf(
					fields.profile || "default",
					(fields.scope || "project:alpha") as ScopeKey,
				);
			},
		});
		await h.call.restore({ ...DEFAULT_ROUTE, profile: "gone" });
		const views = callsOf(h, "view");
		expect(views).toHaveLength(2);
		expect(views[0]?.fields).toMatchObject({ profile: "gone" });
		expect(views[1]?.fields).toMatchObject({ profile: "" });
		expect(h.state().profile).toBe("default");
	});
});

describe("console controller open", () => {
	it("opens a target and keeps the selection", async () => {
		const entry = entryOf("project:alpha", 2);
		const h = harness({ open: async () => entry });
		await h.call.openTarget("project:alpha#2");
		expect(h.state().selection).toEqual({
			target: "project:alpha#2",
			result: entry,
		});
		expect(h.writes.at(-1)?.route.target).toBe("project:alpha#2");
	});

	it("keeps the selection of the latest open", async () => {
		const older = deferred<OpenedTarget>();
		const newer = deferred<OpenedTarget>();
		let index = 0;
		const h = harness({
			open: () => (index++ === 0 ? older.promise : newer.promise),
		});
		const first = h.call.openTarget("project:alpha#1");
		const second = h.call.openTarget("project:alpha#2");
		newer.resolve(entryOf("project:alpha", 2));
		await second;
		older.resolve(entryOf("project:alpha", 1));
		await first;
		expect(h.state().selection?.target).toBe("project:alpha#2");
	});

	it("opens a catalog range with its range id", async () => {
		const h = harness({ catalog: async () => [] });
		await h.call.openCatalog({ start: 0, level: 1 });
		expect(h.state().selection).toEqual({
			target: "#0-1",
			result: { kind: "catalog", children: [] },
		});
		expect(callsOf(h, "catalog")[0]?.fields).toMatchObject({
			start: 0,
			level: 1,
		});
	});

	it("opens a target in the tree screen and reads the tree", async () => {
		const h = harness({
			open: async () => ({ kind: "children", children: [], text: "" }),
		});
		await h.call.openInTree("project:alpha#1");
		expect(h.state().screen).toBe("tree");
		expect(h.state().selection?.target).toBe("project:alpha#1");
		expect(callsOf(h, "view")[0]?.fields).toMatchObject({ screen: "tree" });
	});

	it("takes the scope of the opened record in the tree", async () => {
		const h = harness({ open: async () => entryOf("team:beta", 3) });
		await h.call.openInTree("team:beta#3");
		expect(h.state().screen).toBe("tree");
		expect(h.state().scope).toBe("team:beta");
		expect(h.state().model?.scope).toBe("team:beta");
		expect(callsOf(h, "view")[0]?.fields).toMatchObject({
			screen: "tree",
			scope: "team:beta",
		});
		expect(h.writes.at(-1)?.route).toMatchObject({
			screen: "tree",
			scope: "team:beta",
			target: "team:beta#3",
		});
	});

	it("keeps the scope of the state when the open gives a range", async () => {
		const h = harness({
			open: async () => ({ kind: "children", children: [], text: "" }),
		});
		await h.call.openInTree("#0-1");
		expect(h.state().scope).toBe("project:alpha");
		expect(callsOf(h, "view")[0]?.fields).toMatchObject({
			scope: "project:alpha",
		});
	});

	it("opens the tree of one scope with no selection", async () => {
		const h = harness();
		h.store.set({
			selection: {
				target: "x",
				result: { kind: "children", children: [], text: "" },
			},
		});
		await h.call.openScopeTree("team:beta");
		expect(h.state().screen).toBe("tree");
		expect(h.state().scope).toBe("team:beta");
		expect(h.state().selection).toBeUndefined();
	});
});

describe("console controller search", () => {
	it("keeps the filters of the search and the hits", async () => {
		const h = harness({
			search: async () => [
				{
					addr: "project:alpha#1",
					scope: "project:alpha",
					pos: 1,
					id: "id",
					ts: "2026-11-14T10:00:00.000Z",
					kind: "fact",
					body: "words",
					longformChars: 0,
					review_at: null,
				},
			],
		});
		await h.call.search({
			query: "  words  ",
			kinds: ["task"],
			since: "2026-11-01",
			until: "",
			due: false,
			limit: "5",
			searchScope: "",
		});
		expect(h.state().query).toBe("words");
		expect(h.state().hits).toHaveLength(1);
		expect(callsOf(h, "search")[0]?.fields).toEqual({
			profile: "default",
			query: "words",
			scopes: "",
			kinds: "task",
			since: "2026-11-01",
			until: "",
			due: "",
			limit: "5",
		});
	});

	it("runs the search for an empty query and sends each filter as text", async () => {
		const h = harness();
		await h.call.search({
			query: "   ",
			kinds: ["task", "fact"],
			since: "",
			until: "2026-11-30",
			due: true,
			limit: "10",
			searchScope: null,
		});
		expect(h.state().query).toBe("");
		expect(h.state().kinds).toEqual(["task", "fact"]);
		expect(h.state().status).toEqual({ text: "", error: false });
		expect(callsOf(h, "search")).toHaveLength(1);
		expect(callsOf(h, "search")[0]?.fields).toEqual({
			profile: "default",
			query: "",
			scopes: "project:alpha",
			kinds: "task,fact",
			since: "",
			until: "2026-11-30",
			due: "1",
			limit: "10",
		});
	});

	it("sends the selected scope for a null search scope", async () => {
		const h = harness({}, { model: viewOf() });
		await h.call.search({
			query: "words",
			kinds: [],
			since: "",
			until: "",
			due: false,
			limit: "10",
			searchScope: null,
		});
		expect(h.state().searchScope).toBeNull();
		expect(callsOf(h, "search")[0]?.fields).toMatchObject({
			scopes: "project:alpha",
		});
	});

	it("keeps the scope null when it equals the scope of the model", async () => {
		const h = harness({}, { model: viewOf() });
		await h.call.search({
			query: "words",
			kinds: [],
			since: "",
			until: "",
			due: false,
			limit: "10",
			searchScope: "project:alpha",
		});
		expect(h.state().searchScope).toBeNull();
		expect(routeOf(h.writes.at(-1)?.route ?? DEFAULT_ROUTE)).not.toContain(
			"s=",
		);
		expect(callsOf(h, "search")[0]?.fields).toMatchObject({
			scopes: "project:alpha",
		});
	});

	it("keeps an explicit scope that differs from the scope of the model", async () => {
		const h = harness({}, { model: viewOf() });
		await h.call.search({
			query: "words",
			kinds: [],
			since: "",
			until: "",
			due: false,
			limit: "10",
			searchScope: "team:beta",
		});
		expect(h.state().searchScope).toBe("team:beta");
		expect(callsOf(h, "search")[0]?.fields).toMatchObject({
			scopes: "team:beta",
		});
	});

	it("runs the search again for a restored search screen or a search filter", async () => {
		const h = harness();
		const base = routeOfState(stateOf());
		await h.call.restore(base);
		expect(callsOf(h, "search")).toHaveLength(0);
		await h.call.restore({ ...base, screen: "search" });
		await h.call.restore({ ...base, kinds: ["task"] });
		expect(callsOf(h, "search")).toHaveLength(2);
	});

	it("keeps the hits of the newest search", async () => {
		const older = deferred<readonly IndexHit[]>();
		const newer = deferred<readonly IndexHit[]>();
		let index = 0;
		const h = harness({
			search: () => (index++ === 0 ? older.promise : newer.promise),
		});
		const hit = (pos: number): IndexHit => ({
			addr: `project:alpha#${pos}`,
			scope: "project:alpha",
			pos,
			id: `01JAZ5S0V0S9Z3H7Y8F4W6Q2P${pos}`,
			ts: "2026-11-01T10:00:00Z",
			kind: "fact",
			body: "note",
			longformChars: 0,
			review_at: null,
		});
		const filters = {
			kinds: [] as NoteKind[],
			since: "",
			until: "",
			due: false,
			limit: "10",
			searchScope: null as string | null,
		};
		const first = h.call.search({ ...filters, query: "a" });
		const second = h.call.search({ ...filters, query: "b" });
		newer.resolve([hit(2)]);
		await second;
		older.resolve([hit(1)]);
		await first;
		expect(h.state().hits).toEqual([hit(2)]);
	});

	it("clamps the limit of one search to the bounds of the field", async () => {
		const h = harness();
		await h.call.search({
			query: "words",
			kinds: [],
			since: "",
			until: "",
			due: false,
			limit: "100000",
			searchScope: "",
		});
		expect(h.state().limit).toBe("50");
		expect(callsOf(h, "search")[0]?.fields).toMatchObject({ limit: "50" });
	});

	it("gives the default limit for a limit that no whole number reads", async () => {
		const h = harness();
		await h.call.search({
			query: "words",
			kinds: [],
			since: "",
			until: "",
			due: false,
			limit: "five",
			searchScope: "",
		});
		expect(h.state().limit).toBe(DEFAULT_ROUTE.limit);
		expect(callsOf(h, "search")[0]?.fields).toMatchObject({
			limit: DEFAULT_ROUTE.limit,
		});
	});
});

describe("console controller address", () => {
	it("writes the route after a screen change and skips a repeated route", async () => {
		const h = harness();
		await h.call.navigate("tree");
		expect(h.writes).toHaveLength(1);
		expect(h.writes[0]?.step).toBe("push");
		expect(h.writes[0]?.route).toEqual({
			...DEFAULT_ROUTE,
			screen: "tree",
			profile: "default",
			scope: "project:alpha",
		});
		await h.call.navigate("tree");
		expect(h.writes).toHaveLength(1);
	});

	it("reads the screen of each navigation and clears the selection", async () => {
		const h = harness();
		h.store.set({
			selection: {
				target: "project:alpha#1",
				result: { kind: "children", children: [], text: "" },
			},
		});
		await h.call.navigate("tree");
		await h.call.navigate("catalog");
		const views = callsOf(h, "view");
		expect(views.map((call) => call.fields)).toMatchObject([
			{ screen: "tree" },
			{ screen: "catalog" },
		]);
		expect(h.state().selection).toBeUndefined();
	});

	it("keeps the screen of the newest navigation", async () => {
		const older = deferred<View>();
		const newer = deferred<View>();
		let index = 0;
		const h = harness({
			view: () => (index++ === 0 ? older.promise : newer.promise),
		});
		const first = h.call.navigate("tree");
		const second = h.call.navigate("catalog");
		newer.resolve(viewOf("default", "project:alpha", { screen: "catalog" }));
		await second;
		older.resolve(viewOf("default", "project:alpha", { screen: "tree" }));
		await first;
		expect(h.state().screen).toBe("catalog");
		expect(h.state().model?.screen).toBe("catalog");
	});

	it("loads the current screen after an action", async () => {
		const h = harness();
		await h.call.navigate("review");
		await h.call.action("review", { target: "project:alpha#1" });
		expect(callsOf(h, "view").at(-1)?.fields).toMatchObject({
			screen: "review",
		});
	});
});

describe("console controller compaction", () => {
	it("keeps the job of the prepared scope", async () => {
		const h = harness({ action: async () => ({ inputs: [], job: "task-1" }) });
		await h.call.prepareCompaction();
		expect(h.state().job).toEqual({
			inputs: [],
			job: "task-1",
			profile: "default",
			scope: "project:alpha",
		});
		expect(h.state().jobError).toBe("");
	});

	it("stamps the job with the scope that asked for it", async () => {
		const gate = deferred<{ inputs: []; job: string }>();
		const h = harness({ action: () => gate.promise });
		const pending = h.call.prepareCompaction();
		h.store.set({ scope: "project:beta" });
		gate.resolve({ inputs: [], job: "task-1" });
		await pending;
		expect(h.state().job).toEqual({
			inputs: [],
			job: "task-1",
			profile: "default",
			scope: "project:alpha",
		});
	});

	it("rejects an answer outside the job before the host call", async () => {
		const input: BuildInput = {
			range: { start: 0, level: 1 },
			children: [null, null],
		};
		const h = harness({
			action: async () => ({ inputs: [input], job: "task-1" }),
		});
		await h.call.prepareCompaction();
		const actionCalls = callsOf(h, "action").length;
		await h.call.applyCompaction("#4-5: a line");
		expect(h.state().jobError).toBe("unknownInput");
		expect(callsOf(h, "action")).toHaveLength(actionCalls);
	});

	it("clears the job after the host builds the range", async () => {
		const input: BuildInput = {
			range: { start: 0, level: 1 },
			children: [null, null],
		};
		const h = harness({
			action: async (name) =>
				name === "compact"
					? { inputs: [input], job: "task-1" }
					: { built: 1, rejected: 0, rejectedRanges: [] },
		});
		await h.call.prepareCompaction();
		await h.call.applyCompaction("#0-1: a line");
		expect(h.state().job).toBeUndefined();
		expect(h.state().status).toEqual({ text: "built", error: false });
	});
});

describe("console controller clipboard", () => {
	it("puts one text into the clipboard and states the result", async () => {
		const h = harness();
		h.call.copy("project:alpha#3");
		await vi.advanceTimersByTimeAsync(0);
		expect(h.clipboard).toEqual(["project:alpha#3"]);
		expect(h.state().status).toEqual({ text: "copied", error: false });
		vi.advanceTimersByTime(2500);
		expect(h.state().status).toEqual({ text: "", error: false });
	});

	it("states a refused clipboard in the status line", async () => {
		const h = harness({}, {}, true);
		h.call.copy("project:alpha#3");
		await vi.advanceTimersByTimeAsync(0);
		expect(h.clipboard).toEqual([]);
		expect(h.state().status).toEqual({ text: "denied", error: true });
	});
});

describe("console controller runtime watch", () => {
	/** One host runtime state with the given count of dirty ranges. */
	const runtimeOf = (dirty = 0): ConsoleRuntime => ({
		compaction: {
			attempts: 1,
			active: 0,
			backoffMs: 0,
			failures: 0,
			dirty,
			provider: "test",
			model: "merge-model",
			lastRunAt: null,
			nextRunAt: null,
			lastError: null,
			events: [
				{
					at: "2026-11-14T10:00:00.000Z",
					kind: "call",
					text: "compaction call",
				},
			],
		},
	});

	it("writes the runtime state and reads no view", async () => {
		const h = harness({ runtime: async () => runtimeOf(2) });
		const views = callsOf(h, "view").length;
		h.call.watchRuntime(true);
		await vi.advanceTimersByTimeAsync(0);
		expect(h.state().runtime?.compaction?.dirty).toBe(2);
		expect(callsOf(h, "view")).toHaveLength(views);
		h.call.watchRuntime(false);
	});

	it("reads the runtime state again after five seconds", async () => {
		let dirty = 0;
		const h = harness({ runtime: async () => runtimeOf(dirty) });
		h.call.watchRuntime(true);
		await vi.advanceTimersByTimeAsync(0);
		expect(callsOf(h, "runtime")).toHaveLength(1);
		dirty = 3;
		await vi.advanceTimersByTimeAsync(5000);
		expect(callsOf(h, "runtime")).toHaveLength(2);
		expect(h.state().runtime?.compaction?.dirty).toBe(3);
		h.call.watchRuntime(false);
	});

	it("keeps one timer for a repeated start", async () => {
		const h = harness({ runtime: async () => runtimeOf() });
		h.call.watchRuntime(true);
		h.call.watchRuntime(true);
		await vi.advanceTimersByTimeAsync(0);
		expect(callsOf(h, "runtime")).toHaveLength(1);
		await vi.advanceTimersByTimeAsync(5000);
		expect(callsOf(h, "runtime")).toHaveLength(2);
		h.call.watchRuntime(false);
	});

	it("stops the timer and drops a late answer", async () => {
		const gate = deferred<ConsoleRuntime>();
		const h = harness({ runtime: () => gate.promise });
		h.call.watchRuntime(true);
		await vi.advanceTimersByTimeAsync(0);
		h.call.watchRuntime(false);
		gate.resolve(runtimeOf(4));
		await vi.advanceTimersByTimeAsync(0);
		expect(h.state().runtime).toBeUndefined();
		await vi.advanceTimersByTimeAsync(10000);
		expect(callsOf(h, "runtime")).toHaveLength(1);
	});

	it("drops an old answer after the screen is reopened", async () => {
		const older = deferred<ConsoleRuntime>();
		let count = 0;
		const h = harness({
			runtime: () =>
				count++ === 0 ? older.promise : Promise.resolve(runtimeOf(2)),
		});
		h.call.watchRuntime(true);
		h.call.watchRuntime(false);
		h.call.watchRuntime(true);
		await vi.advanceTimersByTimeAsync(0);
		expect(h.state().runtime?.compaction?.dirty).toBe(2);
		older.resolve(runtimeOf(9));
		await vi.advanceTimersByTimeAsync(0);
		expect(h.state().runtime?.compaction?.dirty).toBe(2);
		h.call.watchRuntime(false);
	});

	it("holds no timer without a runtime method", async () => {
		const h = harness();
		h.call.watchRuntime(true);
		await vi.advanceTimersByTimeAsync(10000);
		expect(callsOf(h, "runtime")).toHaveLength(0);
		h.call.watchRuntime(false);
	});

	it("keeps the earlier state after a failed read", async () => {
		let broken = false;
		const h = harness({
			runtime: async () => {
				if (broken) throw new Error("down");
				return runtimeOf(1);
			},
		});
		h.call.watchRuntime(true);
		await vi.advanceTimersByTimeAsync(0);
		broken = true;
		await vi.advanceTimersByTimeAsync(5000);
		expect(h.state().runtime?.compaction?.dirty).toBe(1);
		h.call.watchRuntime(false);
	});

	it("leaves the status line and the busy flag alone", async () => {
		const h = harness({ runtime: async () => runtimeOf(1) });
		await h.call.action("review", { target: "project:alpha#1" });
		h.call.watchRuntime(true);
		await vi.advanceTimersByTimeAsync(0);
		expect(h.state().status).toEqual({ text: "saved", error: false });
		expect(h.state().busy).toBe(false);
		h.call.watchRuntime(false);
	});
});

describe("console controller refresh probe", () => {
	/** One runtime answer of a store that does not open. */
	const closed = (): ConsoleRuntime => ({
		store: { ready: false, error: "EACCES: permission denied" },
	});

	/** One runtime answer of an open store. */
	const opened = (): ConsoleRuntime => ({
		store: { ready: true, error: null },
	});

	it("reads the runtime quietly and loads no view while the store stays closed", async () => {
		const h = harness({
			runtime: async () => closed(),
			view: async () => {
				throw new Error("The store is not open.");
			},
		});
		await h.call.refresh();
		expect(callsOf(h, "runtime")).toHaveLength(1);
		expect(callsOf(h, "view")).toHaveLength(0);
		expect(h.state().status).toEqual({ text: "", error: false });
		expect(h.state().model).toBeUndefined();
	});

	it("loads the view when the probe finds the store open", async () => {
		const h = harness({ runtime: async () => opened() });
		await h.call.refresh();
		// The probe reads the runtime, and the view load reads it again with the view.
		expect(callsOf(h, "runtime")).toHaveLength(2);
		expect(callsOf(h, "view")).toHaveLength(1);
		expect(h.state().runtime?.store?.ready).toBe(true);
		expect(h.state().model).toBeDefined();
	});
});
