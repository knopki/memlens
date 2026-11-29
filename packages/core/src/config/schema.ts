/**
 * #region moduleContract
 * @modulecontract
 * @purpose Validate the three configuration layers against their types, so a type drift fails the
 *   build and a wrong file value fails at load.
 * @scope
 *  - The zod schemas of the base, the patch, and the preset layers, with one builder per section.
 *  - NOT: reading a file, filling the default store path, and merging the layers.
 * @invariants
 *  - Each layer schema produces one complete layer: an absent section or field gives its default
 *    value, and the patch and the preset keep each key absent when the row gives none.
 *  - A key outside the layer type is an error. A count is a whole number above 0.
 *  - A scope key follows the grammar, and the {repo} placeholder stays inside a git_remote rule.
 *  - Each nudge text holds the part {n}.
 * @dependencies USES API: zod
 * @keywords config, schema, zod, layer, base, patch, preset, validate
 * #endregion moduleContract
 */

import { z } from "zod";
import {
	type BaseConfig,
	type Budget,
	type CompactionConfig,
	DEFAULT_BUDGET,
	DEFAULT_COMPACTION,
	DEFAULT_REVIEW_DAYS,
	DEFAULT_SCOPE_DEFAULT,
	NUDGE_TEXTS,
	type NudgeConfig,
	type PatchConfig,
	type Path,
	type PresetConfig,
	type StoreConfig,
} from "../domain/config-types.js";
import { validateScopeKey } from "../domain/scope.js";
import type { ScopeKey } from "../types/primitives.js";

/** One issue of a failed parse, as far as the error texts read it. */
type Issue = { readonly path?: readonly PropertyKey[] | undefined };

/** The dotted field path of one issue, so each error text names its field. */
function dotted(issue: Issue): string {
	return (issue.path ?? []).map(String).join(".");
}

/** One count: a whole number above 0. */
function count() {
	const notCount = (issue: Issue) =>
		`${dotted(issue)} is not a whole number above 0`;
	return z
		.number({ error: notCount })
		.int({ error: notCount })
		.min(1, { error: notCount });
}

/** One text field. */
function text() {
	return z.string({
		error: (issue: Issue) => `${dotted(issue)} is not a string`,
	});
}

/**
 * One section with fixed keys: a wrong shape is not a table, and a key outside the shape is
 * unknown. The root sections pass their layer name, because their path holds no key.
 */
function table<T extends z.ZodRawShape>(shape: T, root?: string) {
	return z.strictObject(shape, {
		error: (issue) => {
			const where = root ?? dotted(issue);
			if (issue.code === "unrecognized_keys") {
				return `${where} holds the unknown key ${(issue as { keys: string[] }).keys[0]}`;
			}
			return `${where} is not a table`;
		},
	});
}

/** One list, with the text of the old readers. */
function list<T extends z.ZodType>(element: T) {
	return z.array(element, {
		error: (issue) => `${dotted(issue)} is not a list`,
	});
}

/** One scope key. The {repo} placeholder is legal only inside a git_remote rule. */
function scopeKey(allowRepo: boolean) {
	return text()
		.superRefine((key, ctx) => {
			if (!allowRepo && key.includes("{repo}")) {
				ctx.addIssue({
					code: "custom",
					message: `${key} holds the {repo} placeholder outside a git_remote rule`,
				});
			}
			const probe = allowRepo ? key.replaceAll("{repo}", "x") : key;
			if (!validateScopeKey(probe)) {
				ctx.addIssue({ code: "custom", message: `${key} is not a scope key` });
			}
		})
		.transform((key) => key as ScopeKey);
}

/** One nudge line. The text must hold the part {n}. */
function nudgeLine(counter: "tool_calls" | "turns") {
	return text().superRefine((line, ctx) => {
		if (!line.includes("{n}")) {
			ctx.addIssue({
				code: "custom",
				message: `nudge.text.${counter} holds no {n}`,
			});
		}
	});
}

/** The store section of the base layer. */
function storeSection(defaultPath: Path) {
	return table({
		path: text().default(defaultPath),
		idle: count().default(300),
	}) satisfies z.ZodType<StoreConfig>;
}

/** The store section of a patch layer. Each key stays absent when the row gives none. */
function patchStoreSection() {
	return table({
		path: text().exactOptional(),
		idle: count().exactOptional(),
	});
}

/** The budget fields of a patch or a preset layer. */
function budgetPartial() {
	return table({
		here: count().exactOptional(),
		directions: count().exactOptional(),
	});
}

/** The complete budget of one profile. */
function budgetFull() {
	return table({
		here: count().default(DEFAULT_BUDGET.here),
		directions: count().default(DEFAULT_BUDGET.directions),
	}) satisfies z.ZodType<Budget>;
}

/** One profile of the base layer. */
function profileEntry() {
	return table({
		scopes: list(text()).default(["*"]),
		budget: budgetFull().default(DEFAULT_BUDGET),
		subagents: z
			.enum(["propose", "read", "off"], {
				error: (issue) => `${dotted(issue)} is not one of propose, read, off`,
			})
			.exactOptional(),
	});
}

/** One scope rule of the base layer. */
function ruleSection() {
	return z.discriminatedUnion(
		"match",
		[
			table({
				match: z.literal("git_remote"),
				glob: text(),
				key: scopeKey(true),
			}),
			table({
				match: z.literal("path"),
				glob: text(),
				key: scopeKey(false),
			}),
			table({
				match: z.literal("workspace"),
				id: text(),
				key: scopeKey(false),
			}),
		],
		{
			error: (issue) =>
				`${dotted(issue)} match is not one of git_remote, path, workspace`,
		},
	);
}

/** The scope rules section of the base layer. */
function scopeDefaultSection() {
	return table({
		rules: list(ruleSection()).default([]),
		default: scopeKey(false).default(DEFAULT_SCOPE_DEFAULT.default),
	});
}

/** The nudge text section. An absent counter keeps its default line. */
function nudgeTextSection() {
	return table({
		tool_calls: nudgeLine("tool_calls").default(NUDGE_TEXTS.tool_calls),
		turns: nudgeLine("turns").default(NUDGE_TEXTS.turns),
	}) satisfies z.ZodType<NudgeConfig["text"]>;
}

/** The nudge section of the base layer. */
function nudgeFull() {
	return table({
		tool_calls: count().default(10),
		turns: count().default(10),
		text: nudgeTextSection().default(NUDGE_TEXTS),
	}) satisfies z.ZodType<NudgeConfig>;
}

/** The nudge fields of a patch or a preset layer. */
function nudgePartial() {
	return table({
		tool_calls: count().exactOptional(),
		turns: count().exactOptional(),
		text: nudgeTextSection().exactOptional(),
	});
}

/** The compaction section of the base layer. */
function compactionFull() {
	return table({
		provider: text().default(DEFAULT_COMPACTION.provider),
		model: text().default(DEFAULT_COMPACTION.model),
		effort: text().default(DEFAULT_COMPACTION.effort),
		batch: count().default(DEFAULT_COMPACTION.batch),
		maxCallsPerHour: count().default(DEFAULT_COMPACTION.maxCallsPerHour),
	}) satisfies z.ZodType<CompactionConfig>;
}

/** The compaction fields of a patch layer, so the preset holds no route. */
function compactionPartial() {
	return table({
		provider: text().exactOptional(),
		model: text().exactOptional(),
		effort: text().exactOptional(),
		batch: count().exactOptional(),
		maxCallsPerHour: count().exactOptional(),
	});
}

/** The review section of the base layer. An absent kind keeps its default period. */
function reviewSection() {
	return table({
		decision: count().default(DEFAULT_REVIEW_DAYS.decision),
		preference: count().default(DEFAULT_REVIEW_DAYS.preference),
		fact: count().default(DEFAULT_REVIEW_DAYS.fact),
		gotcha: count().default(DEFAULT_REVIEW_DAYS.gotcha),
		task: count().default(DEFAULT_REVIEW_DAYS.task),
		note: count().default(DEFAULT_REVIEW_DAYS.note),
	});
}

// #region FUNC_baseSchema
/**
 * @purpose Validate the base layer and fill each absent section with its default, so one parse
 *   gives one complete layer.
 * @param defaultStorePath - The store path when the file gives none.
 */
export function baseSchema(defaultStorePath: Path): z.ZodType<BaseConfig> {
	return table(
		{
			language: text().default("en"),
			defaultProfile: text().default("default"),
			store: storeSection(defaultStorePath).prefault({}),
			profile: z.record(z.string(), profileEntry()).prefault({}),
			scope_default: scopeDefaultSection().prefault({}),
			nudge: nudgeFull().prefault({}),
			compaction: compactionFull().prefault({}),
			review: reviewSection().prefault({}),
		},
		"config",
	);
}
// #endregion FUNC_baseSchema

/** The patch layer of the harness row. Each key stays absent when the row gives none. */
export const patchSchema = table(
	{
		store: patchStoreSection().exactOptional(),
		defaultProfile: text().exactOptional(),
		budget: budgetPartial().exactOptional(),
		compaction: compactionPartial().exactOptional(),
		nudge: nudgePartial().exactOptional(),
		customPrompt: text().exactOptional(),
		customPromptAppend: text().exactOptional(),
	},
	"patch",
) satisfies z.ZodType<PatchConfig>;

/** The preset layer of an agent. The preset holds no compaction section. */
export const presetSchema = table(
	{
		profile: text().exactOptional(),
		budget: budgetPartial().exactOptional(),
		nudge: nudgePartial().exactOptional(),
		customPrompt: text().exactOptional(),
		customPromptAppend: text().exactOptional(),
	},
	"preset",
) satisfies z.ZodType<PresetConfig>;
