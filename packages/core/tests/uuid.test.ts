/**
 * #region moduleContract
 * @modulecontract
 * @purpose Prove the UUIDv7 encoder, the shape check, the time, and the order of the mint.
 * #endregion moduleContract
 */

import { describe, expect, it } from "vitest";
import { isUuid7, uuidTime, uuidV7Text } from "../src/domain/uuid.js";

describe("the canonical form of one UUIDv7 id", () => {
	it("keeps the byte layout of the former uuid library", () => {
		expect(uuidV7Text(0, 0, new Uint8Array(6))).toBe(
			"00000000-0000-7000-8000-000000000000",
		);
		expect(
			uuidV7Text(0xffffffffffff, 0xffffffff, new Uint8Array(6).fill(255)),
		).toBe("ffffffff-ffff-7fff-bfff-ffffffffffff");
		expect(
			uuidV7Text(
				1_760_000_000_000,
				0x89abcdef,
				Buffer.from("0123456789ab", "hex"),
			),
		).toBe("0199c82c-c000-789a-af37-bd23456789ab");
	});

	it("accepts the id from a given time and sequence", () => {
		const id = uuidV7Text(1_760_000_000_000, 4);
		expect(isUuid7(id)).toBe(true);
		expect(uuidTime(id)).toBe(1_760_000_000_000);
	});

	it("keeps the sequence order across each byte boundary", () => {
		const time = 1_760_000_000_000;
		for (const seq of [
			0, 63, 16383, 0xfffff, 0xfffffff, 0x7fffffff, 0xfffffffe,
		]) {
			const low = uuidV7Text(time, seq, new Uint8Array(6).fill(255));
			const high = uuidV7Text(time, seq + 1, new Uint8Array(6));
			expect(low < high).toBe(true);
		}
	});

	it("sorts by time across two milliseconds", () => {
		expect(uuidV7Text(999, 0xffff_ffff) < uuidV7Text(1000, 0)).toBe(true);
	});

	it("uses the given time without generator state when the sequence is omitted", () => {
		for (const time of [1000, 1000, 999]) {
			const id = uuidV7Text(time);
			expect(isUuid7(id)).toBe(true);
			expect(uuidTime(id)).toBe(time);
		}
	});

	it("refuses an uppercase copy, another version, and a plain text", () => {
		expect(
			isUuid7(uuidV7Text(5, 0, new Uint8Array(6).fill(255)).toUpperCase()),
		).toBe(false);
		expect(isUuid7("00000000-0000-4000-8000-000000000000")).toBe(false);
		expect(isUuid7("not-an-id")).toBe(false);
		expect(uuidTime("not-an-id")).toBeNull();
	});
});
