/**
 * Error codes and error types.
 *
 * #region moduleContract
 * @modulecontract
 * @purpose Define every named error of the library, so the CLI and the plugin map codes to exit codes.
 * @scope The error codes and the MemlensError class. NOT: error handling of the store backends, OS
 *   errors, and model errors.
 * @keywords errors, ErrorCode, NotAllowed, CrossScopeSupersede, Usage, Data
 * #endregion moduleContract
 */

import { debuglog } from "node:util";

const debug = debuglog("memlens:errors");

/** The named error codes of the library. */
export type ErrorCode = "NotAllowed" | "CrossScopeSupersede" | "Usage" | "Data";

export class MemlensError extends Error {
	readonly code: ErrorCode;

	constructor(code: ErrorCode, message: string) {
		super(message);
		this.name = "MemlensError";
		this.code = code;
		debug("Error created", { code, message });
	}
}
