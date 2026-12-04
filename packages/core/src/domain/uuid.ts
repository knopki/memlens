/**
 * #region moduleContract
 * @modulecontract
 * @purpose Encode and check UUIDv7 ids, so the store and the import share one format.
 * @scope The canonical text of a version 7 UUID, its time, and its encoder.
 *  NOT: the store clock and the legacy id.
 * @invariants The canonical form is lowercase, so the text order of two ids equals their bit order.
 * @invariants The encoder keeps no state. Its caller supplies the time and, for notes, the sequence.
 * #endregion moduleContract
 */

import { randomBytes } from "node:crypto";

// #region FUNC_uuidV7Text
/**
 * @purpose Encode a time and sequence as UUIDv7 text without a separate generator clock.
 * @requires The time is an unsigned 48-bit integer in milliseconds. The sequence is an unsigned 32-bit integer.
 * @requires The tail holds six bytes. Its low 42 bits supply the random tail of the id.
 * @invariants An omitted sequence supplies 32 random bits. An omitted tail supplies 42 random bits.
 */
export function uuidV7Text(
	msecs: number,
	seq = randomBytes(4).readUInt32BE(0),
	tail: Uint8Array = randomBytes(6),
): string {
	const bytes = Buffer.alloc(16);
	bytes.writeUIntBE(msecs, 0, 6);
	bytes[6] = 0x70 | ((seq >>> 28) & 0x0f);
	bytes[7] = (seq >>> 20) & 0xff;
	bytes[8] = 0x80 | ((seq >>> 14) & 0x3f);
	bytes[9] = (seq >>> 6) & 0xff;
	bytes[10] = ((seq << 2) & 0xff) | ((tail[0] ?? 0) & 0x03);
	bytes.set(tail.subarray(1, 6), 11);
	const hex = bytes.toString("hex");
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
// #endregion FUNC_uuidV7Text

/** The canonical lowercase form of a version 7 UUID. */
const UUIDV7_PATTERN =
	/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

// #region FUNC_isUuid7
/** @purpose Report whether one text is the canonical form of a version 7 UUID. */
export function isUuid7(id: string): boolean {
	return UUIDV7_PATTERN.test(id);
}
// #endregion FUNC_isUuid7

// #region FUNC_uuidTime
/**
 * @purpose Give the minting time of one UUIDv7 id, or null for a text that is not one.
 * @invariants The time is the first 48 bits of the id, in milliseconds.
 */
export function uuidTime(id: string): number | null {
	if (!UUIDV7_PATTERN.test(id)) return null;
	const ms = Number.parseInt(`${id.slice(0, 8)}${id.slice(9, 13)}`, 16);
	return Number.isSafeInteger(ms) && ms >= 0 ? ms : null;
}
// #endregion FUNC_uuidTime
