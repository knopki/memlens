/**
 * #region moduleContract
 * @modulecontract
 * @purpose Build clean summaries for dirty tree ranges, so the view holds text without waiting.
 * @scope The retry pacing, the model call limit, one compaction pass, the mechanical rounds, and the
 * job that a human or an agent answers without a model.
 *  NOT: the line text, the prompts, the triggers, the timers, the model service, and the
 *  transports of one host.
 * @invariants Failed attempts wait 10, 60, then 300 seconds.
 * @invariants A partial, malformed, or rejected batch answer keeps its good lines and retries each
 * unresolved range in a batch half the size, down to one range. A range that still fails stays dirty.
 * @invariants A job publishes each copy and each fitting join with no model call. The answer of a
 * job names one range of the job, and the store checks the input of that range under the write lock.
 * @keywords compaction, merge, batch, retry, rate, pass, node, job, answer
 * #endregion moduleContract
 */

import { debuglog } from "node:util";
import {
	type BuildRead,
	buildInput,
	captureRound,
	insertNode,
	publishJoin,
	publishNode,
	type RoundEntry,
	readRound,
} from "../store/build.js";
import type { Store } from "../store/store.js";
import { joinText, loadView, nodeAt, nodeValid } from "../store/view.js";
import { MemlensError } from "../types/errors.js";
import type { ScopeKey } from "../types/primitives.js";
import type { BuildInput } from "../types/tree.js";
import { DEFAULT_COMPACTION_BATCH } from "./config-types.js";
import {
	address,
	answerLine,
	batchTask,
	copyBuild,
	finalizeLine,
	joinBuild,
	type LineBuild,
	MERGE_SYSTEM_BATCH,
	type MergeModel,
	NODE_TARGET,
	parseBatchAnswer,
} from "./merge-line.js";

const debug = debuglog("memlens:compaction");

/** The local waits between failed compaction attempts, in seconds. A restart clears them. */
export const RETRY_WAITS: readonly number[] = [10, 60, 300];

export const DEFAULT_JOB_INPUTS = 50;

/** The counts of one compaction pass. */
export interface PassResult {
	readonly built: number;
	readonly rejected: number;

	/** The ranges that no attempt built. Each such range counts once. */
	readonly failed: number;
	readonly failures: readonly ("no_answer" | "not_shorter" | "invalid_batch")[];

	/** Each model call of the pass, the retries included. */
	readonly calls: number;
}

// #region FUNC_retryDelay
/** @purpose Give the local wait after the given count of failed attempts. */
export function retryDelay(failures: number): number {
	return (
		RETRY_WAITS[Math.min(Math.max(failures, 1), RETRY_WAITS.length) - 1] ?? 300
	);
}
// #endregion FUNC_retryDelay

// #region CLASS_RateWindow
/**
 * @purpose Keep one hour of model call times, so a compaction at the limit defers its calls.
 * @invariants A pass calls the model at most max times in one hour. A pass at the limit defers
 * its calls, while the affected ranges stay dirty.
 */
export class RateWindow {
	private calls: number[] = [];
	private limit: number;

	constructor(max: number) {
		this.limit = max;
	}

	/** The call limit of one hour. */
	get max(): number {
		return this.limit;
	}

	// #region METHOD_setLimit
	/**
	 * @purpose Apply a new call limit without a lost count of the calls of this hour.
	 */
	setLimit(max: number): void {
		this.limit = max;
		debug("Rate limit set", { max, used: this.calls.length });
	}
	// #endregion METHOD_setLimit

	tryAcquire(now: number): boolean {
		this.calls = this.calls.filter((time) => now - time < 3_600_000);
		if (this.calls.length >= this.limit) {
			debug("Rate limit reached", { used: this.calls.length, max: this.limit });
			return false;
		}
		this.calls.push(now);
		return true;
	}
}
// #endregion CLASS_RateWindow

export interface CompactionRun {
	readonly batch: number;
}

// #region FUNC_compactionPass
/**
 * @purpose Build and publish the next batch of dirty lines of one tree.
 * @invariants A pass takes at most `batch` ready inputs, and the batch is a whole number above 0.
 * @invariants Inputs without a longform publish a copy or fitting join with no model call. Each
 * result checks its captured keys under the write lock. A pass starts no timers.
 */
export async function compactionPass(
	store: Store,
	scope: ScopeKey,
	model: MergeModel,
	run: Partial<CompactionRun> = {},
): Promise<PassResult> {
	const batch = run.batch ?? DEFAULT_COMPACTION_BATCH;
	if (!Number.isInteger(batch) || batch < 1)
		throw new RangeError("Invalid compaction batch size");
	const result = {
		built: 0,
		rejected: 0,
		failed: 0,
		calls: 0,
		failures: [] as ("no_answer" | "not_shorter" | "invalid_batch")[],
	};
	const entries = readRound(store, scope).slice(0, batch);
	const captured = new Map<BuildInput, BuildRead>(
		entries.map((entry) => [entry.input, entry.read]),
	);
	const inputs = entries.map((entry) => entry.input);
	const counted: MergeModel = async (system, task) => {
		result.calls += 1;
		return model(system, task);
	};
	const publish = async (input: BuildInput, line: LineBuild): Promise<void> => {
		if (!line.ok) {
			result.failed += 1;
			result.failures.push(line.reason);
			debug("Merge answer failed", {
				start: input.range.start,
				level: input.range.level,
				reason: line.reason,
			});
			return;
		}
		const read = captured.get(input);
		if (!read) throw new Error("Build input is absent.");
		const published = publishNode(
			store,
			scope,
			input.range.level,
			input.range.start,
			line.summary,
			read,
		);
		if (published.ok) result.built += 1;
		else {
			result.rejected += 1;
			debug("Build rejected", {
				scope,
				start: input.range.start,
				level: input.range.level,
				reason: published.reason,
			});
		}
	};
	debug("Compaction pass", { scope, candidates: inputs.length });
	const merges: BuildInput[] = [];
	for (const input of inputs) {
		const read = captured.get(input);
		if (!read) throw new Error("Build input is absent.");
		if (read.fits) {
			const published = publishJoin(
				store,
				scope,
				input.range.level,
				input.range.start,
				read,
			);
			if (published.ok) result.built += 1;
			else {
				result.rejected += 1;
				debug("Build rejected", {
					scope,
					start: input.range.start,
					level: input.range.level,
					reason: published.reason,
				});
			}
		} else merges.push(input);
	}
	if (merges.length) await runBatch(merges, counted, publish);
	debug("Compaction pass complete", { scope, ...result });
	return result;
}
// #endregion FUNC_compactionPass

// #region FUNC_callBatch
/** A rejected call gives an empty answer. */
async function callBatch(
	batch: readonly BuildInput[],
	model: MergeModel,
): Promise<string> {
	try {
		const answer = await model(
			MERGE_SYSTEM_BATCH,
			batchTask(NODE_TARGET, batch),
		);
		return answer.trim();
	} catch (error) {
		debug("Batch call failed", { count: batch.length, error: String(error) });
		return "";
	}
}
// #endregion FUNC_callBatch

// #region FUNC_runBatch
/**
 * Publish the good lines of one batch call, then retry the unresolved ranges in halved batches.
 * @invariants Each range with a good line publishes at once, whatever else the answer holds.
 * A batch of two or more ranges retries its unresolved ranges in batches of half the size, so the
 * retries stop. A batch of one range records the failure of that range; the range stays dirty.
 */
async function runBatch(
	batch: readonly BuildInput[],
	model: MergeModel,
	publish: (input: BuildInput, line: LineBuild) => Promise<void>,
): Promise<void> {
	const answer = await callBatch(batch, model);
	const parsed = parseBatchAnswer(answer, batch);
	const unresolved: BuildInput[] = [];
	for (const input of batch) {
		const text = parsed.get(address(input.range));
		const line = finalizeLine(input, text ?? "");
		if (line.ok) await publish(input, line);
		else if (batch.length === 1)
			await publish(input, {
				ok: false,
				reason: text === undefined && answer ? "invalid_batch" : line.reason,
			});
		else unresolved.push(input);
	}
	if (!unresolved.length) return;
	const size = Math.ceil(batch.length / 2);
	debug("Batch retry", { unresolved: unresolved.length, size });
	for (let index = 0; index < unresolved.length; index += size)
		await runBatch(unresolved.slice(index, index + size), model, publish);
}
// #endregion FUNC_runBatch

// #region FUNC_publishRound
/**
 * @purpose Publish the copies and joins of one round from one view, so a big store compacts
 * without a view load per range.
 * @invariants The write lock holds during the round, so each publish keeps its captured keys.
 */
export function publishRound(
	store: Store,
	scope: ScopeKey,
): {
	readonly pending: readonly RoundEntry[];
	readonly published: number;
	readonly joined: number;
} {
	const result = store.publish((tx) => {
		const entries = captureRound(loadView(tx.db, scope));
		let published = 0;
		let joined = 0;
		for (const { range, read, input } of entries) {
			const [left, right] = input.children;
			const line = left && right ? joinBuild(input) : null;
			let summary: string | null = null;
			if (line !== null && read.fits) {
				summary = joinText(read.aText ?? "", read.bText ?? "").text;
				joined += 1;
			} else if (line === null && (!left || !right) && read.fits) {
				summary = copyBuild(input).summary;
			}
			if (summary === null) continue;
			insertNode(
				tx.db,
				scope,
				range.level,
				range.start,
				summary,
				read,
				tx.version,
				read.aKey,
				read.bKey,
			);
			published += 1;
		}
		debug("Round published", {
			scope,
			found: entries.length,
			published,
			joined,
		});
		return { pending: entries, published, joined };
	});
	return result.value;
}
// #endregion FUNC_publishRound

export interface CompactionJob {
	readonly inputs: readonly BuildInput[];
	readonly job: string;
	readonly found: number;
	readonly published: number;

	/** The joins that the store accepted. `joined` also counts in `published`. */
	readonly joined: number;
}

/** The options of one job preparation. */
export interface JobOptions {
	/** Count the inputs and publish nothing. */
	readonly dryRun?: boolean;

	/** The greatest count of merge inputs of the job. The default is fifty. */
	readonly max?: number;

	/** The scope keys of a catalog job, so each child line names its scope. */
	readonly scopeKeys?: readonly ScopeKey[];
}

// #region FUNC_prepareJob
/**
 * @purpose Publish the copies and joins of one tree and give the merge inputs that remain, so each
 * host starts one job with one rule set.
 * @invariants The rounds repeat until a round publishes nothing, so one run completes each join
 * chain. A dry run reads one round and publishes nothing.
 */
export function prepareJob(
	store: Store,
	scope: ScopeKey,
	options: JobOptions = {},
): CompactionJob {
	let found = 0;
	let published = 0;
	let joined = 0;
	let pending: readonly RoundEntry[] = [];
	if (options.dryRun === true) {
		pending = readRound(store, scope);
		found = pending.length;
	} else {
		for (let round = 1; ; round += 1) {
			const result = publishRound(store, scope);
			if (round === 1) found = result.pending.length;
			published += result.published;
			joined += result.joined;
			pending = result.pending;
			if (!result.published) break;
		}
	}
	const inputs = pending
		.filter(({ read }) => !read.fits)
		.map(({ input }) => input)
		.slice(0, options.max ?? DEFAULT_JOB_INPUTS);
	debug("Job prepared", {
		scope,
		found,
		merges: inputs.length,
		published,
		joined,
		dryRun: options.dryRun === true,
	});
	return {
		inputs,
		job: inputs.length
			? batchTask(NODE_TARGET, inputs, options.scopeKeys).replace(
					/<input id="(#[^"]+)">/g,
					"$1",
				)
			: "",
		found,
		published,
		joined,
	};
}
// #endregion FUNC_prepareJob

export interface Answer {
	readonly addr: string;
	readonly range: { readonly start: number; readonly level: number };
	readonly text: string;
}

// #region FUNC_parseAnswerText
/**
 * @purpose Turn the answer lines of one job into aligned ranges, so each host reads one form.
 * @invariants Each line needs the form "#a-b: text", and the range must be aligned at its level.
 * A duplicate address and an answer with no line give a Data error.
 */
export function parseAnswerText(text: string): readonly Answer[] {
	const answers: Answer[] = [];
	const seen = new Set<string>();
	for (const raw of text.split("\n")) {
		const line = raw.trim();
		if (!line) continue;
		const match = /^#(\d+)-(\d+): ?(.*)$/.exec(line);
		if (!match?.[1] || !match[2] || match[3] === undefined)
			throw new MemlensError(
				"Data",
				`The answer line "${line}" needs the form "#a-b: text".`,
			);
		const start = Number(match[1]);
		const end = Number(match[2]);
		const size = end - start + 1;
		const level = Math.log2(size);
		if (!Number.isInteger(level) || level < 1 || start % size !== 0)
			throw new MemlensError(
				"Data",
				`The answer address #${match[1]}-${match[2]} is not one aligned range.`,
			);
		const addr = `#${match[1]}-${match[2]}`;
		if (seen.has(addr))
			throw new MemlensError(
				"Data",
				`The input holds two answers for ${addr}.`,
			);
		seen.add(addr);
		answers.push({ addr, range: { start, level }, text: match[3] });
	}
	if (!answers.length)
		throw new MemlensError("Data", "The answer holds no line.");
	return answers;
}
// #endregion FUNC_parseAnswerText

/** Render one build input with sorted keys. */
function canonical(value: unknown): string {
	return JSON.stringify(value, (_key, item) =>
		item !== null && typeof item === "object" && !Array.isArray(item)
			? Object.fromEntries(
					Object.keys(item)
						.sort()
						.map((key) => [key, (item as Record<string, unknown>)[key]]),
				)
			: item,
	);
}

// #region FUNC_builtRange
/** @purpose Tell whether one range already holds a valid node, so a new answer for it is stale. */
function builtRange(
	store: Store,
	scope: ScopeKey,
	range: { level: number; start: number },
): boolean {
	return store.read((db) => {
		const view = loadView(db, scope);
		const node = nodeAt(view, range.level, range.start);
		return node !== undefined && nodeValid(view, node);
	});
}
// #endregion FUNC_builtRange

export interface AnswerReject {
	readonly addr: string;

	/** "built" names a range that already holds a valid node. "stale" names every other cause. */
	readonly reason: "built" | "stale";
}

// #region FUNC_applyAnswers
/**
 * @purpose Turn the answers of one job into built nodes through one rule set for each host.
 * @invariants The store checks the exact input under the write lock. A changed input, an input
 * outside `copied` when the caller gives it, and a range that already holds a valid node count
 * as rejected with its address and its reason. A dry run counts the nodes and writes nothing.
 */
export function applyAnswers(
	store: Store,
	scope: ScopeKey,
	answers: readonly Answer[],
	copied: readonly BuildInput[] | null = null,
	dryRun = false,
): { readonly built: number; readonly rejected: readonly AnswerReject[] } {
	let built = 0;
	const rejected: AnswerReject[] = [];
	for (const answer of answers) {
		const current = buildInput(store, scope, answer.range);
		if (
			current === null ||
			(copied !== null &&
				!copied.some((value) => canonical(value) === canonical(current.input)))
		) {
			rejected.push({ addr: answer.addr, reason: "stale" });
			continue;
		}
		if (builtRange(store, scope, answer.range)) {
			rejected.push({ addr: answer.addr, reason: "built" });
			continue;
		}
		const { input, read } = current;
		const line = answerLine(input, answer.text);
		if (!line.ok)
			throw new MemlensError("Data", `The answer for ${answer.addr} is empty.`);
		if (dryRun) {
			built += 1;
			continue;
		}
		const result = publishNode(
			store,
			scope,
			input.range.level,
			input.range.start,
			line.summary,
			read,
		);
		if (result.ok) built += 1;
		else rejected.push({ addr: answer.addr, reason: "stale" });
	}
	debug("Answers applied", {
		built,
		rejected: rejected.length,
		dryRun,
	});
	return { built, rejected };
}
// #endregion FUNC_applyAnswers
