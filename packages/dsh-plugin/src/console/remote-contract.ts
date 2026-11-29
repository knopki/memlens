/**
 * #region moduleContract
 * @purpose Give both faces of the console Remote one method table, one strict schema for each
 *   input and result, and one descriptor list, so the host dispatch and the client mount cannot
 *   drift.
 * @scope
 *  - The method names, the wire input objects, the result shapes, and the invocation descriptors.
 *  - NOT: the service class, the registration, the client port, and the console operations.
 * @invariants Each input object is strict, so its codec rejects an unknown field.
 * @invariants Each result schema satisfies the core type of its answer, so a drift fails the build
 *   and no browser tab.
 * @invariants Both faces read the same descriptors, so the descriptor ids and the wire names are
 *   equal.
 * @invariants The wire carries a text field as text, so the console operations keep their rules.
 * @invariants A view input names one screen. The view result holds the fields of that screen only,
 *   so a screen answer carries no document of another screen.
 * @invariants The wire input of each method holds the surface identity, because the transport
 *   carries no query string.
 * @usecases
 *  - Mount: client => mounts the contribution => gets `remote.memlens` with six methods
 * @dependencies USES API: @deepseek-ai/dsh-typert-protocol, zod
 * @keywords remote, typert, descriptor, schema, strict, console, method, table
 * #endregion moduleContract
 */

import type {
	InvocationDescriptor,
	TypertCodec,
	TypertRemoteContribution,
} from "@deepseek-ai/dsh-typert-protocol";
import type {
	BuildChild,
	BuildInput,
	ConsoleActionAnswer,
	ConsoleChildren,
	ConsoleEntry,
	ConsoleHostFacts,
	ConsoleModel,
	ConsoleViewAnswer,
	DueRecord,
	IndexHit,
	Proposal,
	Range,
	ScopeKey,
	SliceLine,
} from "@memlens/core";
import { CONSOLE_SCREENS, NOTE_KINDS } from "@memlens/core/view";
import { z } from "zod";
import type { StatusAnswer } from "./status.js";

/** The npm package that owns the console methods. */
export const CONSOLE_PACKAGE = "@memlens/dsh-plugin";

/** The Cordis service key of the console Remote service. The memory service holds `memlens`. */
export const CONSOLE_SERVICE = "memlensRemote";

/** The wire namespace of the console methods. */
export const CONSOLE_NAMESPACE = "memlens";

/** The name of the one wire parameter of each method. */
const INPUT = "input";

/**
 * The wire view of one core type: an optional field may also carry an explicit undefined, because
 * the output of one optional schema field says `| undefined`.
 */
type Wire<T> = T extends readonly unknown[]
	? { [K in keyof T]: Wire<T[K]> }
	: T extends object
		? { [K in keyof T]: Wire<T[K]> | undefined }
		: T;

/** The note kinds of the store. */
const noteKind = z.enum(NOTE_KINDS);

/** A note kind or the empty text that the console sends when no kind narrows the read. */
const anyKind = z.union([noteKind, z.literal("")]);

/** The screen of one view request. The host defaults to the overview when the input names none. */
const screen = z.enum(CONSOLE_SCREENS);

/** A scope key. The console operations check the key against the profile of the request. */
const scopeKey = z.string<ScopeKey>();

/** One range of positions of a store tree. */
const range = z.strictObject({
	start: z.number(),
	level: z.number(),
}) satisfies z.ZodType<Range>;

/** The values of one non-empty child of a build input. */
const buildChild = z.discriminatedUnion("kind", [
	z.strictObject({
		kind: z.literal("record"),
		id: z.string(),
		pos: z.number(),
		body: z.string(),
		preview: z.string(),
		ts: z.string(),
	}),
	z.strictObject({
		kind: z.literal("node"),
		id: z.string(),
		range,
		summary: z.string(),
		ts_from: z.string(),
		ts_to: z.string(),
		pos: z.number().optional(),
	}),
]) satisfies z.ZodType<Wire<BuildChild>>;

/** One build input of a compaction job. A null child is an empty half. */
const buildInput = z.strictObject({
	range,
	children: z.tuple([buildChild.nullable(), buildChild.nullable()]),
}) satisfies z.ZodType<Wire<BuildInput>>;

// #region TYPE_ConsoleMethod
/** @purpose Name each console method that the host answers and the client calls. */
export type ConsoleMethod =
	| "view"
	| "search"
	| "open"
	| "catalog"
	| "status"
	| "action";
// #endregion TYPE_ConsoleMethod

/** Each console method, in the table order. */
export const CONSOLE_METHODS: readonly ConsoleMethod[] = [
	"view",
	"search",
	"open",
	"catalog",
	"status",
	"action",
];

// #region FUNC_inputs
/**
 * @purpose Give the strict wire input of each console method, so the Gateway rejects a request of
 *   another shape before the operation runs.
 * @invariants Each input names its surface: the session id of a session surface, or the profile
 *   name of a profile surface.
 * @invariants A field that the console carries as text on the wire stays text, so the operations
 *   keep their parse rules.
 */
const inputs = {
	view: z.strictObject({
		session: z.string().optional(),
		profile: z.string().optional(),
		scope: z.string().optional(),
		kind: anyKind.optional(),
		screen: screen.optional(),
	}),
	search: z.strictObject({
		session: z.string().optional(),
		profile: z.string().optional(),
		query: z.string().optional(),
		scopes: z.string().optional(),
		kinds: z.string().optional(),
		since: z.string().optional(),
		until: z.string().optional(),
		due: z.string().optional(),
		limit: z.string().optional(),
	}),
	open: z.strictObject({
		session: z.string().optional(),
		profile: z.string().optional(),
		scope: z.string().optional(),
		target: z.string(),
		offset: z.string().optional(),
	}),
	catalog: z.strictObject({
		session: z.string().optional(),
		profile: z.string().optional(),
		scope: z.string().optional(),
		start: z.string(),
		level: z.string().optional(),
		budget: z.string().optional(),
	}),
	status: z.strictObject({
		session: z.string().optional(),
		profile: z.string().optional(),
		scope: z.string().optional(),
	}),
	action: z.strictObject({
		session: z.string().optional(),
		profile: z.string().optional(),
		scope: z.string().optional(),
		action: z.enum([
			"note",
			"accept",
			"dismiss",
			"amend",
			"review",
			"forget",
			"delete",
			"scope-forget",
			"scope-delete",
			"compact",
			"compact-answer",
		]),
		target: z.string().optional(),
		dest: z.string().optional(),
		body: z.string().optional(),
		longform: z.string().optional(),
		kind: anyKind.optional(),
		ts: z.string().optional(),
		refs: z.string().optional(),
		review_at: z.string().optional(),
		supersedes: z.string().optional(),
		confirm: z.boolean().optional(),
		answers: z.string().optional(),
		inputs: z.array(buildInput).optional(),
	}),
} as const;
// #endregion FUNC_inputs

// #region FUNC_results
/**
 * @purpose Give the strict result of each console method, so the host encodes only a value of the
 *   declared shape and the client decodes the same shape.
 * @invariants The view result holds the console model and the host fields of the plugin.
 * @invariants The action result is the union of the answer of each action.
 */
const proposal = z.strictObject({
	id: z.string(),
	scope: scopeKey,
	op: z.string(),
	target: z.string().nullable(),
	payload: z.string(),
	created_at: z.string(),
	expires_at: z.string(),
	status: z.enum(["open", "accepted", "dismissed", "expired"]),
}) satisfies z.ZodType<Proposal>;

/** One note of the review list. */
const dueRecord = z.strictObject({
	addr: z.string(),
	scope: scopeKey,
	pos: z.number(),
	ts: z.string(),
	kind: noteKind,
	body: z.string(),
	review_at: z.string().nullable(),
}) satisfies z.ZodType<DueRecord>;

/** One line of a slice. */
const sliceLine = z.discriminatedUnion("kind", [
	z.strictObject({
		kind: z.literal("record"),
		pos: z.number(),
		from: z.string(),
		to: z.string(),
		body: z.string(),
	}),
	z.strictObject({
		kind: z.literal("summary"),
		range,
		from: z.string(),
		to: z.string(),
		summary: z.string(),
	}),
	z.strictObject({
		kind: z.literal("temporary"),
		range,
		from: z.string(),
		to: z.string(),
		text: z.string(),
	}),
]) satisfies z.ZodType<SliceLine>;

/** One catalog line. The catalog adds the picked range to the top line, even to a record line. */
const catalogLine = z.discriminatedUnion("kind", [
	z.strictObject({
		kind: z.literal("record"),
		pos: z.number(),
		from: z.string(),
		to: z.string(),
		body: z.string(),
		range: range.optional(),
	}),
	z.strictObject({
		kind: z.literal("summary"),
		range,
		from: z.string(),
		to: z.string(),
		summary: z.string(),
	}),
	z.strictObject({
		kind: z.literal("temporary"),
		range,
		from: z.string(),
		to: z.string(),
		text: z.string(),
	}),
]) satisfies z.ZodType<SliceLine>;

/** One scope panel of the console. It holds the counts of the scope and no line of it. */
const scopePanel = z.strictObject({
	key: scopeKey,
	total: z.number(),
	live: z.number(),
	hidden: z.number(),
	deleted: z.number(),
}) satisfies z.ZodType<ConsoleModel["scopes"][number]>;

/** The counts of the whole store for the maintenance screen. */
const totals = z.strictObject({
	records: z.number(),
	nodes: z.number(),
	candidates: z.number(),
}) satisfies z.ZodType<NonNullable<ConsoleModel["totals"]>>;

/** The counts of one level of the store tree for the maintenance screen. */
const levelRow = z.strictObject({
	level: z.number(),
	nodes: z.number(),
	dirty: z.number(),
	candidates: z.number(),
}) satisfies z.ZodType<NonNullable<ConsoleModel["levels"]>[number]>;

/** The fields that each console screen shares, so no host adds its own model. */
const modelFields = {
	profile: z.string(),
	scope: scopeKey,
	scopes: z.array(scopePanel),
	revision: z.string(),
	screen,
} as const;

/** The fields of the screen that the view request names, and no field of another screen. */
const screenFields = {
	text: z.string().optional(),
	budgets: z
		.strictObject({
			here: z.strictObject({ used: z.number(), limit: z.number() }),
			directions: z.strictObject({ used: z.number(), limit: z.number() }),
		})
		.optional(),
	frontier: z.array(sliceLine).optional(),
	catalog: z.array(catalogLine).optional(),
	catalogScopes: z.array(scopeKey).optional(),
	review: z.array(dueRecord).optional(),
	reviewTotal: z.number().optional(),
	reviewNext: z.array(dueRecord).optional(),
	reviewNextTotal: z.number().optional(),
	candidates: z
		.array(
			z.strictObject({ scope: z.string(), range }) satisfies z.ZodType<
				NonNullable<ConsoleModel["candidates"]>[number]
			>,
		)
		.optional(),
	totals: totals.optional(),
	levels: z.array(levelRow).optional(),
} as const;

/** The wire answer of the two compact actions. Core types the compaction answer as unknown. */
type CompactAnswer =
	| {
			readonly inputs: readonly BuildInput[];
			readonly job: string;
			readonly copies: number;
			readonly joins: number;
	  }
	| {
			readonly built: number;
			readonly rejected: number;
			readonly rejectedRanges: readonly string[];
	  };

/** The answer of one action. */
const actionResult = z.union([
	z.strictObject({ id: z.string() }),
	z.strictObject({ duplicate: z.literal(true) }),
	z.strictObject({ ok: z.literal(true) }),
	z.strictObject({ changed: z.number() }),
	z.strictObject({
		inputs: z.array(buildInput),
		job: z.string(),
		copies: z.number(),
		joins: z.number(),
	}),
	z.strictObject({
		built: z.number(),
		rejected: z.number(),
		rejectedRanges: z.array(z.string()),
	}),
]) satisfies z.ZodType<Wire<ConsoleActionAnswer | CompactAnswer>>;

const results = {
	view: z.strictObject({
		...modelFields,
		...screenFields,
		proposals: z.array(proposal).optional(),
		reviewPolicy: z.record(noteKind, z.number()).optional(),
		profiles: z.array(z.string()),
		path: z.string(),
		backend: z.string(),
		allowDelete: z.boolean(),
	}) satisfies z.ZodType<Wire<ConsoleViewAnswer & ConsoleHostFacts>>,
	search: z.array(
		z.strictObject({
			addr: z.string(),
			scope: scopeKey,
			pos: z.number(),
			id: z.string(),
			ts: z.string(),
			kind: noteKind,
			body: z.string(),
			longformChars: z.number(),
			review_at: z.string().nullable(),
		}),
	) satisfies z.ZodType<readonly IndexHit[]>,
	open: z.discriminatedUnion("kind", [
		z.strictObject({
			kind: z.literal("entry"),
			addr: z.string(),
			pos: z.number(),
			id: z.string(),
			ts: z.string(),
			scope: scopeKey,
			body: z.string(),
			longform: z.string().optional(),
			longformChars: z.number(),
			longformOffset: z.number(),
			longformTruncated: z.boolean(),
			review_at: z.string().nullable(),
			modified_at: z.string(),
			refs: z.array(z.string()),
			noteKind,
			state: z.enum(["live", "hidden", "deleted"]),
			session: z.string(),
			preset: z.string(),
			supersedes: z.array(z.string()),
			superseded_by: z.string().nullable(),
		}),
		z.strictObject({
			kind: z.literal("children"),
			children: z.array(
				z.strictObject({
					addr: z.string(),
					ts_from: z.string(),
					ts_to: z.string(),
					text: z.string(),
					built: z.boolean(),
					chars: z.number(),
				}),
			),
			text: z.string(),
		}),
	]) satisfies z.ZodType<Wire<ConsoleEntry | ConsoleChildren>>,
	catalog: z.array(catalogLine) satisfies z.ZodType<readonly SliceLine[]>,
	status: z.strictObject({
		session: z.string().optional(),
		scope: scopeKey,
		snapshot: z
			.strictObject({
				saved: z.boolean(),
				chars: z.number(),
				materializedAt: z.string().nullable(),
			})
			.optional(),
		store: z.strictObject({
			ready: z.boolean(),
			error: z.string().nullable(),
		}),
		compaction: z
			.strictObject({
				attempts: z.number(),
				active: z.number(),
				backoff: z.number(),
				failures: z.number(),
				dirty: z.number(),
				provider: z.string(),
				model: z.string(),
				lastRunAt: z.string().nullable(),
				nextRunAt: z.string().nullable(),
				lastError: z.string().nullable(),
				events: z.array(
					z.strictObject({
						at: z.string(),
						kind: z.enum(["pass", "call", "retry", "error"]),
						text: z.string(),
					}),
				),
			})
			.optional(),
	}) satisfies z.ZodType<Wire<StatusAnswer>>,
	action: actionResult,
} as const;
// #endregion FUNC_results

// #region TYPE_ConsoleInputs
/** @purpose Give the host and the client the exact wire input of each console method. */
export type ConsoleInputs = {
	readonly [M in ConsoleMethod]: z.infer<(typeof inputs)[M]>;
};
// #endregion TYPE_ConsoleInputs

// #region TYPE_ConsoleResults
/** @purpose Give the host and the client the exact result of each console method. */
export type ConsoleResults = {
	readonly [M in ConsoleMethod]: z.infer<(typeof results)[M]>;
};
// #endregion TYPE_ConsoleResults

// #region TYPE_ConsoleSchemas
/** @purpose Give the host one input schema for each console method. */
export type ConsoleSchemas = {
	readonly [M in ConsoleMethod]: z.ZodType<ConsoleInputs[M]>;
};
// #endregion TYPE_ConsoleSchemas

// #region CONST_consoleSchemas
/** The strict input schema of each console method, by method name. */
export const consoleSchemas: ConsoleSchemas = inputs;
// #endregion CONST_consoleSchemas

// #region CONST_consoleResultSchemas
/** The strict result schema of each console method, by method name. */
export const consoleResultSchemas: {
	readonly [M in ConsoleMethod]: z.ZodType<ConsoleResults[M]>;
} = results;
// #endregion CONST_consoleResultSchemas

// #region FUNC_inputCodec
/**
 * @purpose Decode one wire input through its strict schema, so the Gateway rejects an unknown
 *   field with `gateway/input-invalid` before the operation runs.
 * @param method - The console method of the codec.
 * @param schema - The strict input schema of that method.
 */
function inputCodec(method: ConsoleMethod, schema: z.ZodType): TypertCodec {
	return {
		mode: "strict",
		typeSymbol: `${CONSOLE_NAMESPACE}.${method}.input`,
		create: () => schema,
	};
}
// #endregion FUNC_inputCodec

// #region FUNC_resultCodec
/**
 * @purpose Validate one result at both faces, so a drifted shape fails as a Remote error and not
 *   as a broken screen.
 * @invariants The Gateway encodes through `encode`, and the client decodes through `decode`.
 * @param method - The console method of the codec.
 * @param schema - The strict result schema of that method.
 */
function resultCodec(method: ConsoleMethod, schema: z.ZodType): TypertCodec {
	const parse = (value: unknown): unknown => schema.parse(value);
	return {
		mode: "strict",
		typeSymbol: `${CONSOLE_NAMESPACE}.${method}.result`,
		create: () => schema,
		decode: parse,
		encode: (value) => parse(value),
	};
}
// #endregion FUNC_resultCodec

// #region FUNC_consoleDescriptors
/**
 * @purpose Give the one descriptor list of the console, so the host dispatch and the client mount
 *   read the same ids and the same wire names.
 * @invariants Each method takes one input object on the wire field `input`.
 * @invariants The descriptor id is `<package>#<namespace>/<method>`.
 */
export function consoleDescriptors(): readonly InvocationDescriptor[] {
	return CONSOLE_METHODS.map((method) => ({
		id: `${CONSOLE_PACKAGE}#${CONSOLE_NAMESPACE}/${method}`,
		service: CONSOLE_SERVICE,
		namespace: CONSOLE_NAMESPACE,
		method,
		invocation: { kind: "direct" as const },
		parameters: [
			{
				name: INPUT,
				wire: INPUT,
				source: "json" as const,
				codec: inputCodec(method, inputs[method]),
			},
		],
		result: resultCodec(method, results[method]),
	}));
}
// #endregion FUNC_consoleDescriptors

// #region FUNC_consoleContribution
/**
 * @purpose Give the client the contribution that it mounts, built from the one descriptor list.
 */
export function consoleContribution(): TypertRemoteContribution {
	return { package: CONSOLE_PACKAGE, descriptors: consoleDescriptors() };
}
// #endregion FUNC_consoleContribution
