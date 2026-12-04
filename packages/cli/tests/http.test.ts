/**
 * #region moduleContract
 * @purpose Verify the console answer path, so a failure that follows an answer cannot write a
 *   second head.
 * @invariants Tests use one response stub and no store.
 * #endregion moduleContract
 */

import type { ServerResponse } from "node:http";
import { MemlensError } from "@memlens/core";
import { describe, expect, it } from "vitest";
import { respondError, send } from "../src/host/http.js";

// #region FUNC_stubResponse
/**
 * @purpose Give one response that fails the way Node fails on a second head.
 * @invariants The head count stays at zero after a sent answer.
 */
function stubResponse(headersSent: boolean) {
	const calls = {
		heads: 0,
		ends: 0,
		status: 0,
		body: undefined as string | undefined,
	};
	const response = {
		headersSent,
		writeHead(status: number) {
			if (headersSent) throw new Error("ERR_HTTP_HEADERS_SENT");
			calls.heads++;
			calls.status = status;
			return response;
		},
		end(body?: string) {
			calls.ends++;
			calls.body = body;
			return response;
		},
	};
	return { response: response as unknown as ServerResponse, calls };
}
// #endregion FUNC_stubResponse

describe("the console answer path", () => {
	it("closes an answer that the host already sent", () => {
		const { response, calls } = stubResponse(true);
		expect(() =>
			respondError(response, new Error("The store did not close.")),
		).not.toThrow();
		expect(calls.heads).toBe(0);
		expect(calls.ends).toBe(1);
	});

	it("answers a failure before the head with its status", () => {
		const { response, calls } = stubResponse(false);
		respondError(response, new MemlensError("Usage", "The body is not JSON."));
		expect(calls.heads).toBe(1);
		expect(calls.status).toBe(400);
		expect(calls.body).toBe('{"error":"The body is not JSON."}');
	});

	it("writes no head when the value holds no JSON text", () => {
		const { response, calls } = stubResponse(false);
		const circular: Record<string, unknown> = {};
		circular.self = circular;
		expect(() => send(response, 200, circular)).toThrow();
		expect(calls.heads).toBe(0);
	});
});
