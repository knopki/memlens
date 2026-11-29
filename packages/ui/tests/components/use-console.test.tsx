/**
 * #region moduleContract
 * @vitest-environment happy-dom
 * @purpose Hold the console hook to the read of the first state and the redraw after each store
 * change.
 * @scope The probe component, the first render, and the render after a change.
 * @invariants Each test mounts one probe on the real store of the harness.
 * @dependencies USES: React, the console hook, and the harness of the model tests.
 * @keywords test, hook, console, subscribe, rerender, happy-dom
 * #endregion moduleContract
 */

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { useConsole } from "../../src/components/use-console.js";
import type { ConsoleApi } from "../../src/model/console.js";
import { harness } from "../model/helpers.js";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

/** The root of each mounted test, for the cleanup. */
const mounted: Root[] = [];

afterEach(() => {
	for (const root of mounted.splice(0)) {
		root.unmount();
	}
});

// #region FUNC_probe
/**
 * @purpose Show the scope of the state that the hook reads.
 * @param api - The console api of the probe.
 */
function Probe({ api }: { api: ConsoleApi }) {
	const state = useConsole(api);
	return <p>{state.scope}</p>;
}
// #endregion FUNC_probe

// #region FUNC_apiOf
/**
 * @purpose Build one console api on the harness, with a text function that echoes each key.
 */
function apiOf(h: ReturnType<typeof harness>): ConsoleApi {
	return {
		get state() {
			return h.state();
		},
		subscribe: h.store.subscribe,
		t: (key) => key,
		call: h.call,
	};
}
// #endregion FUNC_apiOf

describe("console hook", () => {
	it("reads the first state", async () => {
		const h = harness();
		const container = document.createElement("div");
		document.body.append(container);
		const root = createRoot(container);
		mounted.push(root);
		await act(async () => {
			root.render(<Probe api={apiOf(h)} />);
		});
		expect(container.textContent).toBe("project:alpha");
	});

	it("redraws after each store change", async () => {
		const h = harness();
		const container = document.createElement("div");
		document.body.append(container);
		const root = createRoot(container);
		mounted.push(root);
		await act(async () => {
			root.render(<Probe api={apiOf(h)} />);
		});
		await act(async () => {
			h.store.set({ scope: "team:beta" });
		});
		expect(container.textContent).toBe("team:beta");
	});
});
