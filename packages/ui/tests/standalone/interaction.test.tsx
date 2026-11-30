/**
 * #region moduleContract
 * @vitest-environment happy-dom
 * @purpose Hold the shell to the browser wiring that a server render cannot show: a click, a pick,
 * a key, and a typed field reach the controller, and the page redraws from the new state.
 * @scope The rail, the header pickers, the number keys, the failed read and its retry, the theme,
 * the record form, and the inspector actions.
 * @invariants Each test mounts the real shell on a real controller with a fake port.
 * @invariants Each test sends DOM events as a browser sends them, and no state goes in by hand.
 * @dependencies USES: React, the shell, the controller harness of the model tests, and happy-dom.
 * @keywords test, interaction, click, select, keyboard, form, theme, happy-dom
 * #endregion moduleContract
 */

import type { IndexHit, SliceLine } from "@memlens/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { fill, messages } from "../../src/i18n.js";
import type { ConsoleApi, Translate } from "../../src/model/console.js";
import { App } from "../../src/standalone/app.js";
import {
	deferred,
	entryOf,
	type Harness,
	harness,
	viewOf,
} from "../model/helpers.js";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

/** The console api of each mounted test, for the cleanup. */
const mounted: Root[] = [];

// #region FUNC_apiOf
/**
 * @purpose Build one console api on the harness, with the text of the state language.
 * @invariants The text function reads the live state, so a language choice changes the page.
 */
function apiOf(h: Harness): ConsoleApi {
	const t: Translate = (key, values = {}) =>
		fill(messages(h.state().lang)[key], values);
	return {
		get state() {
			return h.state();
		},
		subscribe: h.store.subscribe,
		t,
		call: h.call,
	};
}
// #endregion FUNC_apiOf

// #region FUNC_mount
/**
 * @purpose Mount the shell on one harness and give the test its container.
 */
async function mount(h: Harness): Promise<HTMLElement> {
	const container = document.createElement("div");
	document.body.append(container);
	const root = createRoot(container);
	mounted.push(root);
	const api = apiOf(h);
	await act(async () => {
		root.render(<App api={api} />);
	});
	return container;
}
// #endregion FUNC_mount

// #region FUNC_need
/**
 * @purpose Give one element of the page, and fail the test when the page holds none.
 */
function need(container: ParentNode, selector: string): Element {
	const element = container.querySelector(selector);
	if (!element) throw new Error(`The page holds no ${selector}.`);
	return element;
}
// #endregion FUNC_need

// #region FUNC_setNative
/**
 * @purpose Write one value through the native setter, so React sees the change that a browser makes.
 */
function setNative(element: Element, value: string): void {
	const target = element as
		| HTMLInputElement
		| HTMLTextAreaElement
		| HTMLSelectElement;
	const proto =
		target instanceof HTMLSelectElement
			? HTMLSelectElement.prototype
			: target instanceof HTMLTextAreaElement
				? HTMLTextAreaElement.prototype
				: HTMLInputElement.prototype;
	Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(target, value);
}
// #endregion FUNC_setNative

// #region FUNC_click
/**
 * @purpose Send one click to one element of the page.
 */
async function click(container: ParentNode, selector: string): Promise<void> {
	const element = need(container, selector);
	await act(async () => {
		element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
	});
}
// #endregion FUNC_click

// #region FUNC_pick
/**
 * @purpose Choose one option of one select, as a browser sends the change.
 */
async function pick(
	container: ParentNode,
	selector: string,
	value: string,
): Promise<void> {
	const element = need(container, selector);
	await act(async () => {
		setNative(element, value);
		element.dispatchEvent(new Event("change", { bubbles: true }));
	});
}
// #endregion FUNC_pick

// #region FUNC_type
/**
 * @purpose Type one text into one field, as a browser sends the input.
 */
async function type(
	container: ParentNode,
	selector: string,
	value: string,
): Promise<void> {
	const element = need(container, selector);
	await act(async () => {
		setNative(element, value);
		element.dispatchEvent(new Event("input", { bubbles: true }));
	});
}
// #endregion FUNC_type

// #region FUNC_key
/**
 * @purpose Press one number key on one element, as a browser sends the keydown.
 */
async function key(
	target: EventTarget,
	text: string,
	init: KeyboardEventInit = {},
): Promise<void> {
	await act(async () => {
		target.dispatchEvent(
			new KeyboardEvent("keydown", { key: text, bubbles: true, ...init }),
		);
	});
}
// #endregion FUNC_key

// #region FUNC_settle
/**
 * @purpose Let one submitted action end, so a test reads the page after the answer.
 */
async function settle(): Promise<void> {
	await act(async () => {
		await new Promise<void>((resolve) => {
			setTimeout(resolve, 0);
		});
	});
}
// #endregion FUNC_settle

// #region FUNC_limitField
/**
 * @purpose Give the limit field of the search screen as an input, so a test reads its value.
 */
function limitField(container: ParentNode): HTMLInputElement {
	return need(container, '.filters input[type="number"]') as HTMLInputElement;
}
// #endregion FUNC_limitField

// #region FUNC_headingOf
/**
 * @purpose Give the heading of the live screen.
 */
function headingOf(container: ParentNode): string {
	return need(container, "main h1").textContent ?? "";
}
// #endregion FUNC_headingOf

afterEach(async () => {
	for (const root of mounted) {
		await act(async () => {
			root.unmount();
		});
	}
	mounted.length = 0;
	document.body.replaceChildren();
	delete document.documentElement.dataset.theme;
});

describe("standalone interaction", () => {
	it("opens the screen of a rail click", async () => {
		const h = harness({}, { model: viewOf() });
		const container = await mount(h);

		await click(container, "aside nav button:nth-child(4)");

		expect(h.state().screen).toBe("search");
		expect(h.writes).toHaveLength(1);
		expect(h.writes[0]?.step).toBe("push");
		expect(
			need(container, 'aside nav button[aria-current="page"]').textContent,
		).toBe(messages("en").nav3);
		expect(headingOf(container)).toBe(messages("en").nav3);
	});

	it("sends the filters of the search form for an empty query", async () => {
		const h = harness({}, { model: viewOf() });
		const container = await mount(h);
		await click(container, "aside nav button:nth-child(4)");

		// The kind buttons are in the order of the store: fact is the third, and task is the fifth.
		await click(container, ".kinds button:nth-child(3)");
		await click(container, ".kinds button:nth-child(5)");
		// The caption sits outside a label, so a click near it reaches no kind button.
		await click(container, ".filters fieldset:nth-of-type(2) legend");
		await pick(container, '.filters input[aria-label="until"]', "2026-11-30");
		await click(container, ".filters .check-label > span:last-child");
		await key(need(container, ".searchbar input"), "Enter");

		expect(h.calls.find((call) => call.method === "search")?.fields).toEqual({
			profile: "default",
			query: "",
			scopes: "project:alpha",
			kinds: "fact,task",
			since: "",
			until: "2026-11-30",
			due: "1",
			limit: "10",
		});
	});

	it("keeps the focus of the search box after a submit", async () => {
		const h = harness({}, { model: viewOf() });
		const container = await mount(h);
		await click(container, "aside nav button:nth-child(4)");
		const box = need(container, ".searchbar input") as HTMLInputElement;
		box.focus();
		await type(container, ".searchbar input", "words");
		await key(box, "Enter");

		expect(h.state().query).toBe("words");
		expect(h.state().searchScope).toBeNull();
		expect(document.activeElement).toBe(box);
	});

	it("shows the limit of the state in the limit field after a submit", async () => {
		const h = harness({}, { model: viewOf() });
		const container = await mount(h);
		await click(container, "aside nav button:nth-child(4)");
		await type(container, ".searchbar input", "words");
		await type(container, '.filters input[type="number"]', "100000");
		await key(need(container, ".searchbar input"), "Enter");
		await settle();

		expect(h.state().limit).toBe("50");
		expect(limitField(container).value).toBe("50");
	});

	it("keeps a limit draft that changes during the search", async () => {
		const gate = deferred<readonly IndexHit[]>();
		const h = harness({ search: () => gate.promise }, { model: viewOf() });
		const container = await mount(h);
		await click(container, "aside nav button:nth-child(4)");
		await type(container, ".searchbar input", "words");
		await type(container, '.filters input[type="number"]', "100000");
		await key(need(container, ".searchbar input"), "Enter");
		await type(container, '.filters input[type="number"]', "20");
		gate.resolve([]);
		await settle();

		expect(h.state().limit).toBe("50");
		expect(limitField(container).value).toBe("20");
	});

	it("opens the screen of a number key", async () => {
		const h = harness({}, { model: viewOf() });
		const container = await mount(h);

		await key(document, "3");

		expect(h.state().screen).toBe("catalog");
		expect(headingOf(container)).toBe(messages("en").nav2);
	});

	it("leaves a number key with a held modifier to the browser", async () => {
		const h = harness({}, { model: viewOf() });
		const container = await mount(h);

		await key(document, "3", { ctrlKey: true });

		expect(h.state().screen).toBe("overview");
		expect(headingOf(container)).toBe(messages("en").nav0);
	});

	it("states a failed screen read and retries it", async () => {
		let index = 0;
		const h = harness(
			{
				view: async (fields) => {
					if (index++ === 0) throw new Error("The host is closed.");
					return viewOf(fields.profile || "default", "project:alpha", {
						screen: fields.screen ?? "overview",
					});
				},
			},
			{ model: viewOf() },
		);
		const container = await mount(h);

		await click(container, "aside nav button:nth-child(4)");

		expect(h.state().loadError).toBe("The host is closed.");
		expect(need(container, ".failure p").textContent).toBe(
			"The host is closed.",
		);
		expect(need(container, ".failure button").textContent).toBe("Try again");

		await click(container, ".failure button");

		expect(h.state().loadError).toBe("");
		expect(headingOf(container)).toBe(messages("en").nav3);
	});

	it("keeps the screen when a picker holds the focus", async () => {
		const h = harness({}, { model: viewOf() });
		const container = await mount(h);
		const select = need(container, "#profile") as HTMLSelectElement;
		select.focus();

		await key(select, "3");

		expect(h.state().screen).toBe("overview");
	});

	it("takes the language of a header picker", async () => {
		const h = harness({}, { model: viewOf() });
		const container = await mount(h);

		await pick(container, "#lang", "ru");

		expect(h.state().lang).toBe("ru");
		expect(h.storage.data["memlens.lang"]).toBe("ru");
		expect(headingOf(container)).toBe(messages("ru").nav0);
	});

	it("puts the theme of a header picker on the page", async () => {
		const h = harness({}, { model: viewOf() });
		const container = await mount(h);

		await pick(container, "#theme", "dark");

		expect(h.state().theme).toBe("dark");
		expect(h.storage.data["memlens.theme"]).toBe("dark");
		expect(document.documentElement.dataset.theme).toBe("dark");
	});

	it("saves the draft that the record form took", async () => {
		const h = harness({}, { model: viewOf() });
		const container = await mount(h);
		await act(async () => {
			h.call.newNote();
		});

		await type(container, "dialog textarea", "hello");
		await type(container, "#note-time", "2026-11-27");
		await type(container, "#note-review", "2027-11-27");
		await type(container, "#note-refs", "https://example.com/new");
		await act(async () => {
			need(container, "dialog form").dispatchEvent(
				new Event("submit", { bubbles: true, cancelable: true }),
			);
		});

		const saved = h.calls.find(
			(call) => call.method === "action" && call.name === "note",
		);
		expect(saved?.fields).toMatchObject({
			body: "hello",
			kind: "note",
			scope: "project:alpha",
			ts: new Date("2026-11-27T00:00:00").toISOString(),
			review_at: new Date("2027-11-27T00:00:00").toISOString(),
			refs: "https://example.com/new",
		});
		expect(h.state().dialog).toBeNull();
	});

	it("edits note dates and links without removing the review date", async () => {
		const h = harness(
			{
				open: async () =>
					entryOf("project:alpha", 3, {
						ts: "2026-11-27T10:15:23.123Z",
						refs: ["https://example.com/old"],
						review_at: "2027-11-27T11:30:00.000Z",
					}),
			},
			{ model: viewOf() },
		);
		const container = await mount(h);
		await act(async () => {
			await h.call.editNote("project:alpha#3", false);
		});
		expect((need(container, "#note-time") as HTMLInputElement).value).toBe(
			"2026-11-27",
		);
		await type(container, "#note-time", "2026-11-28");
		await type(container, "#note-review", "2027-12-01");
		await type(
			container,
			"#note-refs",
			"https://example.com/new, https://example.com/other",
		);
		await click(container, 'dialog button[type="submit"]');
		expect(
			h.calls.filter((call) => call.name === "amend").at(-1)?.fields,
		).toMatchObject({
			ts: new Date("2026-11-28T00:00:00").toISOString(),
			review_at: new Date("2027-12-01T00:00:00").toISOString(),
			refs: "https://example.com/new, https://example.com/other",
		});
		await act(async () => {
			await h.call.editNote("project:alpha#3", false);
		});
		await type(container, "#note-review", "");
		expect(
			(need(container, "#note-review") as HTMLInputElement).validity
				.valueMissing,
		).toBe(true);
		await type(container, "#note-review", "2027-11-27");
		await type(container, "#note-refs", "");
		await click(container, 'dialog button[type="submit"]');
		expect(
			h.calls.filter((call) => call.name === "amend").at(-1)?.fields,
		).toMatchObject({
			ts: "2026-11-27T10:15:23.123Z",
			review_at: new Date("2027-11-27T00:00:00").toISOString(),
			refs: "",
		});
	});

	it.each([
		["old-one, old-two", ""],
		["", ""],
		[" old-two , new-one, , new-two ", "new-one, new-two"],
	])("submits only new replacements from %s", async (draft, added) => {
		const h = harness(
			{
				open: async () =>
					entryOf("project:alpha", 3, {
						supersedes: ["old-one", "old-two"],
					}),
			},
			{ model: viewOf() },
		);
		const container = await mount(h);
		await act(async () => {
			await h.call.editNote("project:alpha#3", false);
		});
		expect(
			(need(container, "#note-supersedes") as HTMLInputElement).value,
		).toBe("old-one, old-two");
		await type(container, "#note-supersedes", draft);
		await click(container, 'dialog button[type="submit"]');
		expect(h.calls.find((call) => call.name === "amend")?.fields).toMatchObject(
			{
				supersedes: added,
			},
		);
	});

	it("drops the armed confirm when another record opens", async () => {
		const line = (pos: number): SliceLine => ({
			kind: "record",
			pos,
			from: "2026-11-01T00:00:00.000Z",
			to: "2026-11-27T00:00:00.000Z",
			body: `body ${pos}`,
		});
		const h = harness(
			{
				view: async (fields) =>
					viewOf("default", "project:alpha", {
						screen: fields.screen ?? "overview",
						frontier: [line(1), line(2)],
					}),
				open: async (fields) =>
					entryOf("project:alpha", Number(fields.target.split("#")[1])),
			},
			{ model: viewOf() },
		);
		const container = await mount(h);
		await click(container, "aside nav button:nth-child(2)");

		await click(container, ".lines .line:nth-child(1)");
		await click(container, ".ins .actions button:nth-child(4)");
		expect(container.textContent).toContain("Forget project:alpha#1?");

		await click(container, ".lines .line:nth-child(2)");
		expect(h.state().selection?.target).toBe("project:alpha#2");
		expect(container.textContent).not.toContain("?");
	});
});
