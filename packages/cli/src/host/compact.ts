/**
 * Console compaction action.
 *
 * #region moduleContract
 * @modulecontract
 * @purpose Give the browser one compaction job and write its answers, so a user compacts the
 *   memory from the console.
 * @scope
 *  - The actions compact and compact-answer.
 *  - NOT: the merge rules of the library, the job preparation, and the read routes.
 * @usecases
 *  - Job: user => presses compact => gets the merge inputs of one scope
 * @dependencies USES API: @memlens/core
 * @keywords ui, compact, merge, answer, node, job
 * #endregion moduleContract
 */

import type { BuildInput, Fields, ScopeKey } from "@memlens/core";
import {
	applyAnswers,
	MemlensError,
	parseAnswerText,
	prepareJob,
	text,
} from "@memlens/core";
import type { Runtime } from "../runtime.js";

// #region FUNC_compactAction
/**
 * Give one job, or write one answer.
 *
 * @purpose Use the compaction rules of the core, so each host builds one tree.
 * @invariants The answer applies only to a copy input of its job. A stale input counts as
 *   rejected.
 */
export async function compactAction(
	runtime: Runtime,
	scope: ScopeKey,
	fields: Fields,
): Promise<unknown> {
	if (fields.action === "compact") {
		const job = prepareJob(runtime.store, scope, { scopeKeys: runtime.scopes });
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
		runtime.store,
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
