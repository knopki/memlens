/**
 * #region moduleContract
 * @modulecontract
 * @purpose Name each configuration layer and its default values, so the readers and the merge share one shape.
 * @scope The layer types, the rule types, the resolved shape, and the default texts and periods.
 *  NOT: reading a layer and merging the layers.
 * @keywords config, type, layer, rule, budget, review, nudge, defaults
 * #endregion moduleContract
 */

import type { NoteKind, ScopeKey } from "../types/primitives.js";
import type { Lines } from "../types/tree.js";

/** A count of days. */
export type Days = number;

/** A path on the machine. A leading tilde is the home directory. */
export type Path = string;

/** A glob over the whole text. */
export type Glob = string;

export type SubagentMode = "propose" | "read" | "off";

export interface StoreConfig {
	path: Path;

	/** The idle time that starts the background compaction, in seconds. */
	idle: number;
}

export interface Budget {
	/** The line limit of the tree of the active scope. */
	here: Lines;

	/** The line limit of the tree of the catalog. */
	directions: Lines;
}

export interface ProfileConfig {
	scopes: Glob[];
	budget: Budget;
	subagents?: SubagentMode;
}

export interface RuleGitRemote {
	match: "git_remote";
	glob: Glob;

	/** The key of the active scope. `{repo}` takes the repository name of the remote. */
	key: ScopeKey;
}

export interface RulePath {
	match: "path";
	glob: Glob;
	key: ScopeKey;
}

export interface RuleWorkspace {
	match: "workspace";
	id: string;
	key: ScopeKey;
}

/** One rule of the active scope. */
export type Rule = RuleGitRemote | RulePath | RuleWorkspace;

export interface ScopeDefault {
	rules: Rule[];

	/** The fallback key for a profile without a session. */
	default: ScopeKey;
}

export interface NudgeConfig {
	tool_calls: number;
	turns: number;

	/** The line of each counter. `{n}` takes the count of that counter. */
	text: Record<"tool_calls" | "turns", string>;
}

export interface CompactionConfig {
	provider: string;
	model: string;
	effort: string;

	/** The input limit of one pass. */
	batch: number;
	maxCallsPerHour: number;
}

/** The review period of each kind of a note, in days. */
export type ReviewConfig = Record<NoteKind, Days>;

/** The base layer. */
export interface BaseConfig {
	language: string;
	defaultProfile: string;
	store: StoreConfig;
	profile: Record<string, ProfileConfig>;
	scope_default: ScopeDefault;
	nudge: NudgeConfig;
	compaction: CompactionConfig;
	review: ReviewConfig;
}

/** The row `memlens` of `cordis.patch.yml`. */
export interface PatchConfig {
	store?: Partial<StoreConfig>;
	defaultProfile?: string;
	budget?: Partial<Budget>;
	compaction?: Partial<CompactionConfig>;
	nudge?: Partial<NudgeConfig>;
	customPrompt?: string;
	customPromptAppend?: string;
}

/**
 * The agent preset. An absent `profile` selects the default profile of the base layer.
 * The preset holds no compaction section.
 */
export interface PresetConfig {
	profile?: string;
	budget?: Partial<Budget>;
	nudge?: Partial<NudgeConfig>;
	customPrompt?: string;
	customPromptAppend?: string;
}

export interface ResolvedConfig extends Omit<BaseConfig, "profile"> {
	profile: ProfileConfig;
	budget: Budget;
	customPrompt: string | null;
	customPromptAppend: string | null;
}

export const NUDGE_TEXTS: Record<"tool_calls" | "turns", string> = {
	tool_calls:
		"[memory] {n} tool calls passed. Write a note only for what a later session needs and cannot find in one minute. If nothing qualifies, ignore this reminder.",
	turns:
		"[memory] {n} turns passed. Write a note only for what a later session needs and cannot find in one minute. If nothing qualifies, ignore this reminder.",
};

export const DEFAULT_REVIEW_DAYS: ReviewConfig = {
	decision: 90,
	preference: 180,
	fact: 30,
	gotcha: 90,
	task: 7,
	note: 180,
};

export const DEFAULT_BUDGET: Budget = { here: 20, directions: 10 };

export const DEFAULT_COMPACTION_BATCH = 10;

export const DEFAULT_COMPACTION: CompactionConfig = {
	provider: "",
	model: "",
	effort: "",
	batch: DEFAULT_COMPACTION_BATCH,
	maxCallsPerHour: 120,
};

export const DEFAULT_SCOPE_DEFAULT: ScopeDefault = {
	rules: [],
	default: "project:misc",
};
