/**
 * #region moduleContract
 * @modulecontract
 * @purpose Name the canonical UUIDv7 form of one id, so the store and the import check one shape in one place.
 * @scope The canonical text of a version 7 UUID, and its minting time.
 *  NOT: the mint of an id, and the legacy id.
 * @invariants The canonical form is lowercase, so the text order of two ids equals their bit order.
 * @keywords uuid, id, version 7, form, time
 * #endregion moduleContract
 */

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
