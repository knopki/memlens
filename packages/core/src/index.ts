/**
 * #region moduleContract
 * @modulecontract
 * @purpose Expose the core contracts, domain functions, and shared scope resolver through one library entry point.
 * @scope The public values and the public types of the library. NOT: the CLI, the plugin, the
 *   harness, and the user interface.
 * @invariants Each name of this file has an import from the CLI, the plugin, or the console.
 * #endregion moduleContract
 */

export const NAME = "memlens";

export {
	activeScope,
	type RuleTrace,
	type RuleVerdict,
	visibleScopes,
	withActiveScope,
} from "./active-scope.js";
export { concreteScopeKey, listed } from "./config/glob.js";
export {
	loadBaseConfig,
	loadPatchConfig,
	loadPresetConfig,
} from "./config/load.js";
export { resolveConfig } from "./config/merge.js";
export { expandTilde, nativeDirs } from "./config/paths.js";
export {
	type ConsoleModel,
	type ConsoleScreen,
	readConsole,
} from "./console.js";
export {
	allowedScope,
	type ConsoleActionAnswer,
	type ConsoleChildren,
	type ConsoleEntry,
	type ConsoleHost,
	type ConsoleHostFacts,
	type ConsoleViewAnswer,
	consoleActionRoute,
	consoleCatalog,
	consoleOpen,
	consoleSearch,
	consoleViewAnswer,
	type Fields,
	text,
} from "./console-backend.js";
export { parseAddress } from "./domain/address.js";
export { renderAddress, renderRange } from "./domain/address-form.js";
export {
	type Answer,
	type AnswerReject,
	applyAnswers,
	compactionPass,
	parseAnswerText,
	prepareJob,
	RateWindow,
	retryDelay,
} from "./domain/compaction.js";
export {
	profileNames,
	storePath,
} from "./domain/config.js";

export type {
	BaseConfig,
	CompactionConfig,
	PatchConfig,
	PresetConfig,
	ResolvedConfig,
	StoreConfig,
	SubagentMode,
} from "./domain/config-types.js";
export {
	type ContextInput,
	renderContext,
} from "./domain/context.js";
export { dayOf, parseDay } from "./domain/day.js";

export type { MergeModel } from "./domain/merge-line.js";
export {
	type DueRecord,
	dueRecords,
	LONGFORM_HEAD,
	loadRangeView,
	type OpenLine,
	openNote,
	openRange,
	scopeLines,
} from "./domain/reads.js";
export {
	normalizeScopeKey,
	validateScopeKey,
} from "./domain/scope.js";
export { resolveTarget } from "./domain/target.js";
export {
	addDaysAtTime,
	MAX_ADD_DAYS,
	nowIso,
	parseNoteTime,
	toIso,
} from "./domain/time.js";
export {
	resolveScopeContext,
	type ScopeContextResult,
} from "./scope-context.js";

export { candidateCounts, candidates } from "./store/build.js";
export { checkedScope } from "./store/note-rows.js";

export {
	amendWithSupersedes,
	hide,
	hideTx,
	move,
	note,
	redact,
	restore,
	review,
	reviewTx,
} from "./store/notes.js";
export {
	pending,
	propose,
	proposeTx,
} from "./store/proposals.js";
export {
	byAddress,
	countDueReviews,
	type DirectionLine,
	directionsData,
	type JournalRow,
	journalRows,
	liveCounts,
	newestScope,
	scopeNotes,
} from "./store/reads.js";
export { check } from "./store/repair.js";
export {
	FIND_DEFAULT_LIMIT,
	type FindFilter,
	search,
} from "./store/search.js";
export { Store } from "./store/store.js";
export {
	exportLines,
	importLines,
} from "./store/transfer.js";

export type {
	IndexHit,
	Note,
	Proposal,
} from "./store/types.js";
export {
	loadView,
	sliceOf,
	textOfLine,
	topLineOf,
} from "./store/view.js";
export { MemlensError } from "./types/errors.js";
export {
	NOTE_KINDS,
	type NoteKind,
	type ScopeKey,
} from "./types/primitives.js";

export type {
	BuildChild,
	BuildInput,
	Range,
	SliceLine,
} from "./types/tree.js";
