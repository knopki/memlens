/**
 * #region moduleContract
 * @purpose Give the tab one compaction job and write its answers, so a user compacts the memory
 *   from the console.
 * @scope
 *  - The actions compact and compact-answer, and the scope keys of a catalog job.
 *  - NOT: the job preparation, the answer parse, the answer apply, and the store transactions.
 *   The core owns them, and each host shares them.
 * @usecases
 *  - Job: tab => presses compact => gets the merge inputs of one scope
 * @invariants The store checks the input under the write lock, and a changed input counts as
 *   rejected.
 * @dependencies USES API: @memlens/core
 * @keywords console, compact, merge, answer, node, job
 * #endregion moduleContract
 */

import type { BuildInput } from "@memlens/core";
import {
	applyAnswers,
	MemlensError,
	parseAnswerText,
	prepareJob,
	text,
} from "@memlens/core";
import { visibleScopeList } from "../tools/shared.js";
import type { ConsoleRequest } from "./scope.js";

// #region FUNC_compactAction
/**
 * @purpose Give one job, or write one answer.
 * @invariants The answer applies only to a copy input of its job. A stale input counts as
 *   rejected.
 * @param request - The resolved console request with the action fields.
 */
export function compactAction(request: ConsoleRequest): unknown {
	const { memory, scope, fields } = request;
	if (fields.action === "compact") {
		const job = prepareJob(memory.store, scope, {
			scopeKeys: visibleScopeList(memory),
		});
		return {
			inputs: job.inputs,
			job: job.job,
			copies: job.published - job.joined,
			joins: job.joined,
		};
	}
	const answers = parseAnswerText(text(fields, "answers"));
	const copied = Array.isArray(fields.inputs)
		? (fields.inputs as readonly BuildInput[])
		: null;
	if (!copied)
		throw new MemlensError("Usage", "The answer needs copied inputs.");
	const { built, rejected } = applyAnswers(
		memory.store,
		scope,
		answers,
		copied,
	);
	return {
		built,
		rejected: rejected.length,
		rejectedRanges: rejected.map((item) => item.addr),
	};
}
// #endregion FUNC_compactAction
