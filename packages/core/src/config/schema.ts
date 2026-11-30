/**
 * #region moduleContract
 * @modulecontract
 * @purpose Validate the three configuration layers against their types, so a type drift fails the
 *   build and a wrong file value fails at load.
 * @scope The zod schemas of the base, the patch, and the preset layers, with one builder per
 *   section. NOT: reading a file, filling the default store path, and merging the layers.
 * @invariants
 *  - An absent section or field of the base gives its default value. The patch and the preset keep
 *    each key absent when the row gives none.
 *  - A key outside the layer type is an error. A count is a whole number above 0.
 *  - The {repo} placeholder stays inside a git_remote rule.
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

const count = () => z.number().int().min(1);

/** The {repo} placeholder is legal only inside a git_remote rule. */
function scopeKey(allowRepo: boolean) {
	return z
		.string()
		.superRefine((key, ctx) => {
			if (!allowRepo && key.includes("{repo}")) {
				ctx.addIssue({
					code: "custom",
					message: `holds the {repo} placeholder outside a git_remote rule: ${key}`,
				});
			}
			const probe = allowRepo ? key.replaceAll("{repo}", "x") : key;
			if (!validateScopeKey(probe)) {
				ctx.addIssue({ code: "custom", message: `is not a scope key: ${key}` });
			}
		})
		.transform((key) => key as ScopeKey);
}

const nudgeLine = () =>
	z.string().superRefine((line, ctx) => {
		if (!line.includes("{n}")) {
			ctx.addIssue({ code: "custom", message: "holds no {n}" });
		}
	});

function storeSection(defaultPath: Path) {
	return z.strictObject({
		path: z.string().default(defaultPath),
		idle: count().default(300),
	}) satisfies z.ZodType<StoreConfig>;
}

function patchStoreSection() {
	return z.strictObject({
		path: z.string().exactOptional(),
		idle: count().exactOptional(),
	});
}

function budgetPartial() {
	return z.strictObject({
		here: count().exactOptional(),
		directions: count().exactOptional(),
	});
}

function budgetFull() {
	return z.strictObject({
		here: count().default(DEFAULT_BUDGET.here),
		directions: count().default(DEFAULT_BUDGET.directions),
	}) satisfies z.ZodType<Budget>;
}

function profileEntry() {
	return z.strictObject({
		scopes: z.array(z.string()).default(["*"]),
		budget: budgetFull().default(DEFAULT_BUDGET),
		subagents: z.enum(["propose", "read", "off"]).exactOptional(),
	});
}

function ruleSection() {
	return z.discriminatedUnion("match", [
		z.strictObject({
			match: z.literal("git_remote"),
			glob: z.string(),
			key: scopeKey(true),
		}),
		z.strictObject({
			match: z.literal("path"),
			glob: z.string(),
			key: scopeKey(false),
		}),
		z.strictObject({
			match: z.literal("workspace"),
			id: z.string(),
			key: scopeKey(false),
		}),
	]);
}

function scopeDefaultSection() {
	return z.strictObject({
		rules: z.array(ruleSection()).default([]),
		default: scopeKey(false).default(DEFAULT_SCOPE_DEFAULT.default),
	});
}

function nudgeTextSection() {
	return z.strictObject({
		tool_calls: nudgeLine().default(NUDGE_TEXTS.tool_calls),
		turns: nudgeLine().default(NUDGE_TEXTS.turns),
	}) satisfies z.ZodType<NudgeConfig["text"]>;
}

function nudgeFull() {
	return z.strictObject({
		tool_calls: count().default(10),
		turns: count().default(10),
		text: nudgeTextSection().default(NUDGE_TEXTS),
	}) satisfies z.ZodType<NudgeConfig>;
}

function nudgePartial() {
	return z.strictObject({
		tool_calls: count().exactOptional(),
		turns: count().exactOptional(),
		text: nudgeTextSection().exactOptional(),
	});
}

function compactionFull() {
	return z.strictObject({
		provider: z.string().default(DEFAULT_COMPACTION.provider),
		model: z.string().default(DEFAULT_COMPACTION.model),
		effort: z.string().default(DEFAULT_COMPACTION.effort),
		batch: count().default(DEFAULT_COMPACTION.batch),
		maxCallsPerHour: count().default(DEFAULT_COMPACTION.maxCallsPerHour),
	}) satisfies z.ZodType<CompactionConfig>;
}

/** The compaction fields of a patch layer, so the preset holds no route. */
function compactionPartial() {
	return z.strictObject({
		provider: z.string().exactOptional(),
		model: z.string().exactOptional(),
		effort: z.string().exactOptional(),
		batch: count().exactOptional(),
		maxCallsPerHour: count().exactOptional(),
	});
}

function reviewSection() {
	return z.strictObject({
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
 */
export function baseSchema(defaultStorePath: Path): z.ZodType<BaseConfig> {
	return z.strictObject({
		language: z.string().default("en"),
		defaultProfile: z.string().default("default"),
		store: storeSection(defaultStorePath).prefault({}),
		profile: z.record(z.string(), profileEntry()).prefault({}),
		scope_default: scopeDefaultSection().prefault({}),
		nudge: nudgeFull().prefault({}),
		compaction: compactionFull().prefault({}),
		review: reviewSection().prefault({}),
	});
}
// #endregion FUNC_baseSchema

export const patchSchema = z.strictObject({
	store: patchStoreSection().exactOptional(),
	defaultProfile: z.string().exactOptional(),
	budget: budgetPartial().exactOptional(),
	compaction: compactionPartial().exactOptional(),
	nudge: nudgePartial().exactOptional(),
	customPrompt: z.string().exactOptional(),
	customPromptAppend: z.string().exactOptional(),
}) satisfies z.ZodType<PatchConfig>;

export const presetSchema = z.strictObject({
	profile: z.string().exactOptional(),
	budget: budgetPartial().exactOptional(),
	nudge: nudgePartial().exactOptional(),
	customPrompt: z.string().exactOptional(),
	customPromptAppend: z.string().exactOptional(),
}) satisfies z.ZodType<PresetConfig>;
