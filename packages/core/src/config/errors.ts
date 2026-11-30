/**
 * #region moduleContract
 * @modulecontract
 * @purpose Route one failed layer parse to the data error of the library, so the CLI maps it to
 *   an exit code and the operator reads the field.
 * @scope The parse wrapper and the error route of the layer schemas. NOT: the schemas.
 * @keywords config, error, parse, data, path
 * #endregion moduleContract
 */

import { z } from "zod";
import { MemlensError } from "../types/errors.js";

// #region FUNC_parseLayer
/** @purpose Parse one layer value, so a wrong value raises the data error instead of a raw zod error. */
export function parseLayer<T>(schema: z.ZodType<T>, value: unknown): T {
	try {
		return schema.parse(value);
	} catch (cause) {
		if (!(cause instanceof z.ZodError)) throw cause;
		throw configError(cause);
	}
}
// #endregion FUNC_parseLayer

/** The first issue, with its dotted path in front of the zod message. */
function configError(error: z.ZodError): MemlensError {
	const issue = error.issues[0];
	if (issue === undefined) {
		return new MemlensError("Data", "The configuration is invalid.");
	}
	const path = issue.path.map(String).join(".");
	return new MemlensError(
		"Data",
		path.length === 0 ? issue.message : `${path}: ${issue.message}`,
	);
}
