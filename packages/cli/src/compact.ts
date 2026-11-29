/**
 * Compaction command.
 *
 * #region moduleContract
 * @modulecontract
 * @purpose Start the tree build from the terminal and write one answer file, so the memory
 *   compacts without the harness and without a model call.
 * @scope
 *  - The command compact, the flags, the answer file, and the output text.
 *  - NOT: the copy and join publication, the answer parse, and the answer apply. The core owns
 *    them, and the console hosts share them.
 * @usecases
 *  - Job: user => runs compact => gets the merge inputs of the dirty ranges
 *  - Answer: user => gives one answer file => gets the built nodes
 * @dependencies USES API: @memlens/core; WRITES: the store directory
 * @keywords compact, tree, merge, join, answer, node, cli
 * #endregion moduleContract
 */

import { debuglog } from "node:util";
import type { Answer, AnswerReject, ScopeKey } from "@memlens/core";
import {
	applyAnswers,
	MemlensError,
	normalizeScopeKey,
	parseAnswerText,
	prepareJob,
} from "@memlens/core";
import type { Command } from "commander";
import {
	type CommandIo,
	command,
	DRY_RUN,
	openCommandRuntime,
	type Run,
	readInputText,
	reply,
	SCOPE,
	STORE,
	whole,
} from "./commands.js";
import { cliActiveScope, loadCliBaseConfig, type Runtime } from "./runtime.js";

const debug = debuglog("memlens:compact");

/** The input of the command compact. */
interface CompactInput {
	scope?: string;
	max: number;
	dryRun?: boolean;
	answer?: string;
	store?: string;
}

// #region FUNC_commands
/**
 * @purpose Declare the signature and the flags of the command once, so the help comes from the
 *   same place as the parse.
 */
export function commands(run: Run): Command[] {
	return [
		command("compact", "Start a tree build, or apply one answer file.")
			.addOption(SCOPE)
			.option("--max <n>", "The most merge inputs of one job.", whole, 50)
			.addOption(DRY_RUN)
			.option(
				"--answer <path>",
				"The path of one answer file. The command applies the file and starts no job.",
			)
			.addOption(STORE)
			.action((options) => reply(run, compactCommand(options, run.io))),
	];
}
// #endregion FUNC_commands

function compactScope(input: CompactInput, io: CommandIo): ScopeKey {
	const base = loadCliBaseConfig(io.env);
	const raw = input.scope ?? cliActiveScope(base, io.cwd);
	return normalizeScopeKey(raw) as ScopeKey;
}

// #region FUNC_compactRuntime
/** Open the runtime for the compaction of one scope, with the profile check. */
async function compactRuntime(
	io: CommandIo,
	store: string | undefined,
	scope: ScopeKey,
): Promise<Runtime> {
	const runtime = await openCommandRuntime(io, store);
	if (!runtime.scopes.includes(scope))
		throw new MemlensError("NotAllowed", `The scope ${scope} is not visible.`);
	return runtime;
}
// #endregion FUNC_compactRuntime

// #region FUNC_compactCommand
/**
 * Give the next compaction job of one scope, or apply one answer file.
 *
 * @purpose Start the tree build from the terminal, so the memory compacts without a model call.
 * @invariants The flag --answer applies one answer file. With no --answer, the command publishes
 *   each copy input and prints the job of the merge inputs.
 */
export async function compactCommand(
	input: CompactInput,
	io: CommandIo,
): Promise<string> {
	const scope = compactScope(input, io);
	const answer = input.answer;
	debug("Compact start", {
		event: "start",
		scope,
		answer: answer !== undefined,
	});
	const result =
		answer === undefined
			? await compactJob(input, io, scope)
			: await compactAnswer(input, io, scope, answer);
	debug("Compact done", { event: "end", scope });
	return result;
}
// #endregion FUNC_compactCommand

// #region FUNC_compactJob
/**
 * Print the job of the merge inputs.
 *
 * @purpose Give a human or an agent the exact merge tasks of the dirty ranges, so the answers
 *   need no model.
 * @invariants The command publishes no copy with --dry-run. The job lists at most --max merge
 * inputs.
 */
async function compactJob(
	input: CompactInput,
	io: CommandIo,
	scope: ScopeKey,
): Promise<string> {
	const runtime = await compactRuntime(io, input.store, scope);
	try {
		const dryRun = input.dryRun === true;
		const job = prepareJob(runtime.store, scope, {
			dryRun,
			max: input.max,
		});
		const head = [
			`scope: ${scope}`,
			dryRun
				? `would publish ${job.found} copies and joins`
				: `published ${job.published - job.joined} copies, ${job.joined} joins`,
		];
		const body = job.job
			? [
					`Then run: memlens compact --answer <path> --scope ${scope}`,
					"",
					job.job,
				].join("\n")
			: "no merge inputs";
		debug("Job listed", { event: "job", merges: job.inputs.length });
		return [...head, body].join("\n");
	} finally {
		await runtime.close();
	}
}
// #endregion FUNC_compactJob

// #region FUNC_compactAnswer
/**
 * Apply one answer file as node rows.
 *
 * @purpose Write the answers of a job into the store, so the tree holds the built nodes.
 * @invariants Each answer names one aligned range with "#a-b: text". A rejected answer counts and
 *   stays for the next job.
 */
async function compactAnswer(
	input: CompactInput,
	io: CommandIo,
	scope: ScopeKey,
	answerPath: string,
): Promise<string> {
	const runtime = await compactRuntime(io, input.store, scope);
	try {
		const answers = parseAnswerFile(answerPath);
		const dryRun = input.dryRun === true;
		const { built, rejected } = applyAnswers(
			runtime.store,
			scope,
			answers,
			null,
			dryRun,
		);
		const hints = answerHints(rejected);
		return `${dryRun ? "would build" : "built"} ${built} nodes, rejected ${rejected.length}${hints}`;
	} finally {
		await runtime.close();
	}
}
// #endregion FUNC_compactAnswer

// #region FUNC_answerHints
/**
 * @purpose Name each rejected range with the action the user takes next, so a hint fits its cause.
 * @invariants A stale range asks for one new job. A built range needs no answer.
 */
function answerHints(rejected: readonly AnswerReject[]): string {
	const stale = rejected
		.filter((item) => item.reason === "stale")
		.map((item) => item.addr);
	const built = rejected
		.filter((item) => item.reason === "built")
		.map((item) => item.addr);
	const hints: string[] = [];
	if (stale.length)
		hints.push(
			`run memlens compact again for the rejected ranges: ${stale.join(", ")}`,
		);
	if (built.length)
		hints.push(
			`ranges that already hold a node, no answer needed: ${built.join(", ")}`,
		);
	return hints.length ? `\n${hints.join("\n")}` : "";
}
// #endregion FUNC_answerHints

// #region FUNC_parseAnswerFile
/** Read one answer file and check the form of each line. */
function parseAnswerFile(path: string): readonly Answer[] {
	const text = readInputText(path);
	try {
		return parseAnswerText(text);
	} catch (error) {
		throw error instanceof MemlensError
			? new MemlensError("Data", `The file ${path}: ${error.message}`)
			: error;
	}
}
// #endregion FUNC_parseAnswerFile
