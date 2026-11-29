/**
 * #region moduleContract
 * @modulecontract
 * @purpose Route one failed layer parse to the data error of the library, so the CLI maps it to
 *   an exit code and the frontends show one clear message.
 * @scope
 *  - The parse wrapper and the error route of the layer schemas.
 *  - NOT: the schemas and the message texts.
 * @invariants A failed parse raises MemlensError with the code Data and the text of the first
 *   issue. A foreign error passes through unchanged.
 * @keywords config, error, parse, memlens error, data
 * #endregion moduleContract
 */

import { z } from "zod";
import { MemlensError } from "../types/errors.js";

// #region FUNC_parseLayer
/**
 * @purpose Parse one layer value through its schema, so a wrong value raises the data error of
 *   the library instead of a raw zod error.
 * @param schema - The layer schema.
 * @param value - The parsed file or row value.
 * @returns The complete layer.
 */
export function parseLayer<T>(schema: z.ZodType<T>, value: unknown): T {
	try {
		return schema.parse(value);
	} catch (cause) {
		if (!(cause instanceof z.ZodError)) throw cause;
		const text = cause.issues[0]?.message ?? "The configuration is invalid.";
		throw new MemlensError("Data", text);
	}
}
// #endregion FUNC_parseLayer
