/**
 * #region moduleContract
 * @modulecontract
 * @purpose Convert one legacy ULID id into its UUIDv7 copy, so an old row and an old file keep their identity.
 * @scope The base32 text of one legacy id, and the UUIDv7 bits of its copy.
 *  NOT: the mint of a new id, and the form and the time of a UUIDv7 id.
 * @invariants A legacy id holds 48 bits of milliseconds and 80 random bits. Its copy holds the same
 *   milliseconds, the top 32 random bits as its sequence, the next 42 random bits as its random
 *   tail, and drops the last 6 bits.
 * @invariants The copy is deterministic, so two stores that hold one row produce one id. Two copies
 *   of one millisecond keep the order of the top 74 random bits of their sources.
 * @invariants A text that is not a legacy id gives no copy.
 * @invariants The uuid library builds the copy, so this module lives in the store and not in the
 *   domain, which imports no package.
 * @keywords ulid, uuid, id, convert, base32, legacy
 * #endregion moduleContract
 */

import { v7 } from "uuid";

/** The shape of one legacy id: 26 characters of Crockford base32. */
const ULID_PATTERN = /^[0-9A-HJKMNP-TV-Z]{26}$/;

/** The base32 alphabet of one legacy id. */
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** The value of each character of the alphabet. */
const VALUE_OF = new Map(
	[...ALPHABET].map((character, index) => [character, index] as const),
);

/** The count of random bits of one legacy id. */
const RANDOM_BITS = 80n;

// #region FUNC_ulidToUuid
/**
 * @purpose Give the UUIDv7 copy of one legacy id, or null for a text that is not one.
 * @invariants The copy holds the time and the order of its source.
 */
export function ulidToUuid(id: string): string | null {
	if (!ULID_PATTERN.test(id)) return null;
	let value = 0n;
	for (const character of id) {
		const digit = VALUE_OF.get(character);
		if (digit === undefined) return null;
		value = (value << 5n) | BigInt(digit);
	}
	const random = value & ((1n << RANDOM_BITS) - 1n);
	const bytes = new Uint8Array(16);
	bytes[10] = Number((random >> 46n) & 0x03n);
	let tail = random >> 6n;
	for (let index = 15; index >= 11; index--) {
		bytes[index] = Number(tail & 0xffn);
		tail >>= 8n;
	}
	return v7({
		msecs: Number(value >> RANDOM_BITS),
		seq: Number(random >> 48n),
		random: bytes,
	});
}
// #endregion FUNC_ulidToUuid
