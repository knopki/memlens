/**
 * #region moduleContract
 * @vitest-environment happy-dom
 * @purpose Hold the key and value rows to one row for each position when two rows carry one label.
 * @scope The `KeyValue` block with the store error row and the worker error row of the maintenance
 *   screen. NOT: the screen itself and its style.
 * @invariants Each test mounts the component on a fresh root and reads the text of its rows.
 * #endregion moduleContract
 */

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { KeyValue } from "../../src/components/primitives.js";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

/** One mounted block of a test, for the cleanup and the read. */
interface Mounted {
	readonly root: Root;
	readonly host: HTMLElement;
}

/** The block of each mounted test, for the cleanup. */
const mounted: Mounted[] = [];

afterEach(() => {
	for (const block of mounted.splice(0)) {
		act(() => block.root.unmount());
		block.host.remove();
	}
	vi.restoreAllMocks();
});

// #region FUNC_mount
/**
 * @purpose Put one row list on a fresh root and give the block back.
 * @param rows - The key and value rows of the block.
 */
async function mount(
	rows: readonly (readonly [string, string])[],
): Promise<Mounted> {
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	const block = { root, host };
	mounted.push(block);
	await act(async () => {
		root.render(<KeyValue rows={rows} />);
	});
	return block;
}
// #endregion FUNC_mount

// #region FUNC_values
/**
 * @purpose Give the values of the rows that the block holds, in the order of the page.
 * @param block - A block with a value text in each row.
 */
function values({ host }: Mounted): string[] {
	return [...host.querySelectorAll(".kv span")].map(
		(span) => span.textContent ?? "",
	);
}
// #endregion FUNC_values

describe("key and value rows", () => {
	it("renders both rows when two rows hold one label", async () => {
		const report = vi
			.spyOn(console, "error")
			.mockImplementation(() => undefined);
		const block = await mount([
			["Store", "not open"],
			["Last error", "The store is busy."],
			["Last error", "The merge call failed."],
		]);
		expect(values(block)).toEqual([
			"not open",
			"The store is busy.",
			"The merge call failed.",
		]);
		expect(report.mock.calls.flat().join(" ")).not.toContain("same key");
	});
});
