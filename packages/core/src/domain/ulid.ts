/**
 * ULID generation and comparison.
 *
 * #region moduleContract
 * @modulecontract
 * @purpose Generate unique time-sortable identifiers for stored notes and proposals.
 * @invariants
 *  - Two ULIDs generated at the same time sort by their random suffix.
 *  - A ULID minted from the store clock holds the clock time and the clock counter, so two ids of
 *    one millisecond keep their order.
 * @keywords ulid, id, identifier, sortable, time, counter
 * #endregion moduleContract
 */

import { randomBytes } from "node:crypto";
import { debuglog } from "node:util";

const debug = debuglog("memlens:ulid");

// Crockford base32 alphabet
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

const TIME_LEN = 10;

const RAND_LEN = 16;

/** The count of characters that the counter of the store clock takes. */
const COUNTER_LEN = 3;

/** The greatest counter value that the counter characters hold. */
const COUNTER_MAX = 32 ** COUNTER_LEN - 1;

/** The count of random characters after the counter of a minted ULID. */
const MINT_RAND_LEN = RAND_LEN - COUNTER_LEN;

/** The shape of one ULID: ten time characters and sixteen random characters. */
const ULID_PATTERN = /^[0-9A-HJKMNP-TV-Z]{10}[0-9A-HJKMNP-TV-Z]{16}$/;

// #region FUNC_ulid
/**
 * @purpose Generate a time-sortable ULID from the given timestamp.
 */
export function ulid(timestampMs: number): string {
	const result = timePart(timestampMs) + randomCharacters(RAND_LEN);
	debug("ULID generated", { event: "generated", len: result.length });
	return result;
}
// #endregion FUNC_ulid

// #region FUNC_ulidAt
/**
 * @purpose Mint the identifier of one note from the state of the store clock.
 * @invariants The time part holds the physical milliseconds of the clock.
 * @invariants The counter takes three characters at a fixed width, so two ids of one millisecond
 *   sort by their counter.
 * @throws Error when the counter does not fit three characters.
 */
export function ulidAt(physical: number, counter: number): string {
	if (!Number.isInteger(counter) || counter < 0 || counter > COUNTER_MAX)
		throw new Error(`The clock counter does not fit the note id: ${counter}`);
	const result =
		timePart(physical) +
		base32(counter, COUNTER_LEN) +
		randomCharacters(MINT_RAND_LEN);
	debug("ULID minted", { event: "minted", physical, counter });
	return result;
}
// #endregion FUNC_ulidAt

// #region FUNC_ulidTime
/**
 * @purpose Give the millisecond time of one ULID, or null for a text that is not a ULID.
 */
export function ulidTime(id: string): number | null {
	if (!ULID_PATTERN.test(id)) return null;
	let time = 0;
	for (const character of id.slice(0, TIME_LEN))
		time = time * 32 + ALPHABET.indexOf(character);
	return time;
}
// #endregion FUNC_ulidTime

/** Give the ten character time part of one millisecond timestamp. */
function timePart(timestampMs: number): string {
	const time = Math.floor(timestampMs);
	if (!Number.isFinite(time) || time < 0 || time > 2 ** 48 - 1)
		throw new Error(`Invalid timestamp for ULID: ${timestampMs}`);
	return base32(time, TIME_LEN);
}

// #region FUNC_base32
/**
 * @purpose Render one number in Crockford base32 at a fixed width, so text order equals number order.
 */
function base32(value: number, width: number): string {
	if (!Number.isFinite(value) || value < 0 || value >= 32 ** width)
		throw new Error(
			`The value does not fit ${width} base32 characters: ${value}`,
		);
	let text = "";
	let rest = Math.floor(value);
	for (let index = 0; index < width; index++) {
		text = ALPHABET[rest % 32] + text;
		rest = Math.floor(rest / 32);
	}
	return text;
}
// #endregion FUNC_base32

/** Give a random text of the given length in Crockford base32. */
function randomCharacters(length: number): string {
	const bytes = randomBytes(Math.ceil((length * 5) / 8));
	let bits = 0n;
	for (const byte of bytes) bits = (bits << 8n) | BigInt(byte);
	let text = "";
	for (let index = 0; index < length; index++) {
		text = ALPHABET[Number(bits % 32n)] + text;
		bits = bits / 32n;
	}
	return text;
}
