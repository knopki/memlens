/**
 * #region moduleContract
 * @modulecontract
 * @purpose Check the ULID generation and its timestamp limits.
 * #endregion moduleContract
 */
import { describe, expect, it } from "vitest";
import { ulid, ulidAt, ulidTime } from "../src/domain/ulid.js";

const CROCKFORD = /^[0-9A-HJKMNP-TV-Z]{26}$/;

describe("ulid", () => {
	it("generates a 26-character string", () => {
		expect(ulid(Date.now())).toHaveLength(26);
	});

	it("uses only Crockford base32 characters", () => {
		expect(ulid(Date.now())).toMatch(CROCKFORD);
	});

	it("sorts by time when generated at different times", () => {
		expect(ulid(1000) < ulid(2000)).toBe(true);
	});

	it("generates different ids at the same time", () => {
		const t = Date.now();
		expect(ulid(t)).not.toBe(ulid(t));
	});

	it("rejects negative timestamps", () => {
		expect(() => ulid(-1)).toThrow();
	});

	it("rejects non-finite timestamps", () => {
		expect(() => ulid(Number.NaN)).toThrow();
		expect(() => ulid(Number.POSITIVE_INFINITY)).toThrow();
	});
});

describe("the id of one clock state", () => {
	it("keeps the counter order inside one millisecond", () => {
		const time = 1_760_000_000_000;
		const first = ulidAt(time, 0);
		const second = ulidAt(time, 1);
		expect(first < second).toBe(true);
		expect(ulidTime(first)).toBe(time);
		expect(ulidTime(second)).toBe(time);
		expect(first).toMatch(CROCKFORD);
	});

	it("sorts by time across two milliseconds", () => {
		expect(ulidAt(1_760_000_000_000, 999) < ulidAt(1_760_000_000_001, 0)).toBe(
			true,
		);
	});

	it("rejects a counter that does not fit three characters", () => {
		expect(() => ulidAt(1_760_000_000_000, 32768)).toThrow(/counter/);
	});

	it("gives no time for a text that is not a ULID", () => {
		expect(ulidTime("note-1")).toBe(null);
		expect(ulidTime("01j0z0000000000000000000b")).toBe(null);
	});
});
