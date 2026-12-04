/**
 * #region moduleContract
 * @modulecontract
 * @purpose Prove the UUIDv7 copy of one legacy id: the time, the order, and the refusal of another text.
 * #endregion moduleContract
 */
import { describe, expect, it } from "vitest";
import { isUuid7, uuidTime } from "../src/domain/uuid.js";
import { ulidToUuid } from "../src/store/legacy-id.js";

/** One legacy id of a real store. */
const FIRST = "01M7BG8C2B17RAMWF1HSCVTNBC";

/** One legacy id of a later time. */
const LATER = "01M7BG9PEEXTGFJD7S0X4E04NF";

/** One legacy id of the same time as FIRST, with a greater random part. */
const SAME_TIME = "01M7BG8C2B97RAMWF1HSCVTNBC";

/** Decode the time of one legacy id straight from its text, with no shared code. */
function legacyTime(id: string): number {
	const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
	let time = 0;
	for (const character of id.slice(0, 10))
		time = time * 32 + ALPHABET.indexOf(character);
	return time;
}

describe("the UUIDv7 copy of one legacy id", () => {
	it("keeps the exact ids from the former uuid library", () => {
		expect(ulidToUuid(FIRST)).toBe("01a1d704-304b-709f-82a9-c7863966f555");
		expect(ulidToUuid(LATER)).toBe("01a1d704-d9ce-7eea-83e4-d3e41d23804a");
	});

	it("gives the canonical UUIDv7 form", () => {
		expect(isUuid7(ulidToUuid(FIRST) ?? "")).toBe(true);
	});

	it("keeps the time of its source", () => {
		expect(uuidTime(ulidToUuid(FIRST) ?? "")).toBe(legacyTime(FIRST));
		expect(uuidTime(ulidToUuid(LATER) ?? "")).toBe(legacyTime(LATER));
	});

	it("keeps the order inside one millisecond", () => {
		const first = ulidToUuid(FIRST) ?? "";
		const same = ulidToUuid(SAME_TIME) ?? "";
		expect(uuidTime(first)).toBe(uuidTime(same));
		expect(first < same).toBe(true);
	});

	it("keeps the order across two milliseconds", () => {
		expect((ulidToUuid(FIRST) ?? "") < (ulidToUuid(LATER) ?? "")).toBe(true);
	});

	it("gives the same id for the same source", () => {
		expect(ulidToUuid(FIRST)).toBe(ulidToUuid(FIRST));
	});

	it("gives no copy for another text", () => {
		expect(ulidToUuid("note-1")).toBeNull();
		expect(ulidToUuid("")).toBeNull();
		expect(ulidToUuid(FIRST.toLowerCase())).toBeNull();
	});
});
