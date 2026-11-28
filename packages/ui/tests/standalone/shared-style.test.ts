/**
 * #region moduleContract
 * @purpose Hold the shared stylesheet to the surface scope, so no rule of a console reaches the
 * page of a host and no page rule reaches a console control.
 * @scope The selector scope, the colour values, the page elements, the filter fieldset, and the
 *   filter checkbox of the shared source.
 * @invariants Each test reads the shared source from the package, as the build reads it.
 * @dependencies READS: the shared stylesheet
 * @keywords test, style, css, scope, selector, colour, page element, shared
 * #endregion moduleContract
 */

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/** The path of the shared stylesheet of the console. */
const SOURCE = new URL("../../src/console.css", import.meta.url);

// #region FUNC_source
/**
 * @purpose Give the rules of the shared stylesheet, without its contract comment.
 * @invariants A comment holds no rule, so no guard reads one.
 */
function source(): string {
	return readFileSync(SOURCE, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
}
// #endregion FUNC_source

// #region FUNC_rule
/**
 * @purpose Give the declarations of one rule of the shared stylesheet.
 * @invariants A missing selector fails the guard, so a renamed rule cannot pass.
 */
function rule(css: string, selector: string): string {
	const at = css.indexOf(selector);
	expect(at).toBeGreaterThan(-1);
	return css.slice(at, css.indexOf("}", at));
}
// #endregion FUNC_rule

describe("shared stylesheet", () => {
	it("keeps every selector under the surface root", () => {
		const selectors = source()
			.split("\n")
			.map((line) => line.trim())
			.filter((line) => line.endsWith("{") || line.endsWith(","))
			.filter((line) => !line.startsWith("@"));
		expect(selectors.length).toBeGreaterThan(40);
		for (const selector of selectors)
			expect(selector.startsWith(".ml-console")).toBe(true);
	});

	it("holds no literal colour", () => {
		const css = source();
		expect(css).not.toMatch(/#[0-9a-f]{3,8}\b/i);
		expect(css).not.toMatch(/\b(rgb|rgba|hsl|hsla)\(/i);
	});

	it("reaches no page element", () => {
		expect(source()).not.toMatch(/(^|[\s,{])(:root|html|body|\*)/m);
	});

	it("resets the filter fieldset and its caption for the flex row", () => {
		const css = source();
		const fieldset = rule(css, ".ml-console .filters fieldset {");
		expect(fieldset).toMatch(/border:\s*0/);
		expect(fieldset).toMatch(/margin:\s*0/);
		expect(fieldset).toMatch(/padding:\s*0/);
		expect(rule(css, ".ml-console .filters legend {")).toMatch(/padding:\s*0/);
	});

	it("gives the filter checkbox one explicit style for both hosts", () => {
		const css = source();
		const check = rule(css, ".ml-console .filters .check {");
		expect(check).toMatch(/display:\s*block/);
		expect(check).toMatch(/width:\s*16px/);
		expect(check).toMatch(/height:\s*16px/);
		expect(rule(css, ".ml-console .filters .check input {")).toMatch(
			/appearance:\s*none/,
		);
		expect(
			rule(css, ".ml-console .filters .check input:checked + .box {"),
		).toMatch(/background:\s*var\(--ml-accent\)/);
		expect(
			rule(css, ".ml-console .filters .check input:checked + .box::after"),
		).toMatch(/clip-path:\s*polygon/);
		expect(
			rule(css, ".ml-console .filters .check input:focus-visible + .box {"),
		).toMatch(/outline:\s*2px solid var\(--ml-accent\)/);
	});
});
