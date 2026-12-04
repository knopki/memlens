/**
 * #region moduleContract
 * @modulecontract
 * @purpose Prove the canonical UUIDv7 form: the shape check, the time, and the order of the mint.
 * #endregion moduleContract
 */

import { v7 } from "uuid";
import { describe, expect, it } from "vitest";
import { isUuid7, uuidTime } from "../src/domain/uuid.js";

describe("the canonical form of one UUIDv7 id", () => {
	it("accepts the id that the library mints from a given time and sequence", () => {
		const id = v7({ msecs: 1_760_000_000_000, seq: 4 });
		expect(isUuid7(id)).toBe(true);
		expect(uuidTime(id)).toBe(1_760_000_000_000);
	});

	it("keeps the sequence order inside one millisecond", () => {
		const time = 1_760_000_000_000;
		const low = v7({ msecs: time, seq: 3, random: new Uint8Array(16) });
		const high = v7({ msecs: time, seq: 4, random: new Uint8Array(16) });
		expect(low < high).toBe(true);
	});

	it("sorts by time across two milliseconds", () => {
		expect(
			v7({ msecs: 999, seq: 0xffff_ffff }) < v7({ msecs: 1000, seq: 0 }),
		).toBe(true);
	});

	it("refuses an uppercase copy, another version, and a plain text", () => {
		expect(isUuid7(v7({ msecs: 5, seq: 0 }).toUpperCase())).toBe(false);
		expect(isUuid7("00000000-0000-4000-8000-000000000000")).toBe(false);
		expect(isUuid7("not-an-id")).toBe(false);
		expect(uuidTime("not-an-id")).toBeNull();
	});
});
