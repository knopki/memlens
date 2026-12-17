/**
 * #region moduleContract
 * @modulecontract
 * @purpose Apply each console edit and answer each console read, so both console hosts run one rule
 *   set.
 * @scope
 *  - The action routes, the edit handlers, the compaction action, the view answer with the host
 *    facts, the field text rule, and the scope check.
 *  - NOT: the transports, the scope resolution of one host, the source of the host facts, and
 *    the compaction job preparation.
 * @invariants A delete of one record or of one scope needs the delete permission of the host and
 *   confirmation. An unknown action gives a Usage error.
 * @invariants The one-transaction proposal approval applies an ordinary operation and closes the
 *   proposal together.
 * @dependencies USES API: zod coerces and validates whole-number request fields.
 * #endregion moduleContract
 */

import { debuglog } from "node:util";
import { z } from "zod";
import { concreteScopeKey, listed } from "./config/glob.js";
import type { ConsoleModel } from "./console.js";
import {
	CONSOLE_SCREENS,
	type ConsoleScreen,
	readConsole,
	readConsoleCatalog,
} from "./console.js";
import { parseAddress } from "./domain/address.js";
import {
	applyAnswers,
	parseAnswerText,
	prepareJob,
} from "./domain/compaction.js";
import type { ResolvedConfig } from "./domain/config-types.js";
import { dateSpan } from "./domain/date-span.js";
import {
	type OpenChildren,
	type OpenEntry,
	openNote,
	openRange,
} from "./domain/reads.js";
import { resolveTarget } from "./domain/target.js";
import { addDaysAtTime, nowIso, parseNoteTime } from "./domain/time.js";
import { alignedRangeOf } from "./domain/tree.js";
import {
	amendTx,
	hide,
	hideTx,
	linkSupersedesTx,
	type NoteInput,
	note,
	noteCheckedTx,
	redact,
	review,
	reviewTx,
	scopeAction,
} from "./store/notes.js";
import { accept, dismiss, pending } from "./store/proposals.js";
import { supersedesOf } from "./store/reads.js";
import { search } from "./store/search.js";
import type { Store } from "./store/store.js";
import type { IndexHit, Note, NoteState, Proposal } from "./store/types.js";
import { lineOf, loadView, textOfLine } from "./store/view.js";
import { MemlensError } from "./types/errors.js";
import type { NoteKind, ScopeKey } from "./types/primitives.js";
import { NOTE_KINDS } from "./types/primitives.js";
import type { BuildInput, SliceLine } from "./types/tree.js";

const debug = debuglog("memlens:console");

// #region INTERFACE_ConsoleHostFacts
export interface ConsoleHostFacts {
	readonly profiles: readonly string[];
	readonly path: string;
	readonly allowDelete: boolean;
}
// #endregion INTERFACE_ConsoleHostFacts

// #region INTERFACE_ConsoleHost
export interface ConsoleHost extends ConsoleHostFacts {
	readonly store: Store;
	readonly config: ResolvedConfig;
	readonly scopes: readonly ScopeKey[];
}
// #endregion INTERFACE_ConsoleHost

export type Fields = Record<string, unknown>;

export type ConsoleActionAnswer =
	| { duplicate: true }
	| { id: string }
	| { ok: true }
	| { changed: number };

// #region FUNC_text
/** @purpose Give one text field of the request, so a value of a wrong type gives a Usage error. */
export function text(fields: Fields, key: string): string {
	const value = fields[key];
	if (value === undefined) return "";
	if (typeof value !== "string")
		throw new MemlensError("Usage", `The field ${key} must be text.`);
	return value;
}
// #endregion FUNC_text

function isoField(fields: Fields, key: string): string | undefined {
	const value = text(fields, key);
	if (!value) return undefined;
	const time = parseNoteTime(value);
	if (time === null)
		throw new MemlensError(
			"Usage",
			`The field ${key} must be a day or an ISO 8601 time.`,
		);
	return time;
}

// #region FUNC_allowedScope
/**
 * @purpose Refuse a scope pattern and a scope outside the profile of the host. Thus one request
 *   writes no pattern as a scope and changes no record of another profile.
 */
export function allowedScope(
	host: Pick<ConsoleHost, "config">,
	raw: string,
): ScopeKey {
	if (!concreteScopeKey(raw))
		throw new MemlensError("Usage", "The scope key is invalid.");
	const key = raw as ScopeKey;
	if (!listed(host.config.profile.scopes, key))
		throw new MemlensError("NotAllowed", "The scope is outside this profile.");
	return key;
}
// #endregion FUNC_allowedScope

function noteKind(raw: string): NoteKind {
	if (!(NOTE_KINDS as readonly string[]).includes(raw))
		throw new MemlensError("Usage", "The kind is unknown.");
	return raw as NoteKind;
}

function targetRecord(
	host: ConsoleHost,
	fallback: ScopeKey,
	target: string,
): Note {
	try {
		return resolveTarget(host.store, fallback, target, (raw) =>
			allowedScope(host, raw),
		);
	} catch (error) {
		if (error instanceof MemlensError && error.code === "Data")
			throw new MemlensError("Data", "The note does not exist.");
		throw error;
	}
}

type ProposalTx = Parameters<Parameters<typeof accept>[2]>[1];

interface ProposalPayload {
	readonly body?: string;
	readonly kind?: NoteKind;
	readonly scope?: ScopeKey;
	readonly review_at?: string | null;
	readonly ts?: string;
	readonly longform?: string;
	readonly supersedes?: readonly string[];
	readonly session?: string;
}

// #region FUNC_consoleAction
/** @purpose Send each action to one handler, so no host holds an edit rule. */
export function consoleAction(
	host: ConsoleHost,
	fields: Fields,
	scope: ScopeKey,
): ConsoleActionAnswer {
	const action = text(fields, "action");
	debug("Action start", { event: "action", action, scope });
	if (
		(action === "delete" || action === "scope-delete") &&
		fields.confirm !== true
	)
		throw new MemlensError("NotAllowed", "Delete needs confirmation.");
	if (action === "note") return applyNote(host, scope, fields);
	if (action === "accept" || action === "dismiss")
		return applyProposal(host, fields, action);
	if (action === "scope-forget" || action === "scope-delete")
		return applyScopeAction(host, scope, fields, action);
	return applyRecordAction(host, scope, fields, action);
}
// #endregion FUNC_consoleAction

// #region FUNC_consoleActionRoute
/**
 * @purpose Route one console action of any host, so the compact dispatch and the delete permission
 *   live in one place.
 */
export function consoleActionRoute(
	host: ConsoleHost,
	fields: Fields,
	scope: ScopeKey,
): unknown {
	const action = text(fields, "action");
	if (action === "compact") {
		const job = prepareJob(host.store, scope);
		return {
			inputs: job.inputs,
			job: job.job,
			copies: job.published - job.joined,
			joins: job.joined,
		};
	}
	if (action === "compact-answer") {
		const answers = parseAnswerText(text(fields, "answers"));
		const copied = Array.isArray(fields.inputs)
			? (fields.inputs as readonly BuildInput[])
			: null;
		if (!copied)
			throw new MemlensError("Usage", "The answer needs copied inputs.");
		const { built, rejected } = applyAnswers(
			host.store,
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
	if ((action === "delete" || action === "scope-delete") && !host.allowDelete)
		throw new MemlensError(
			"NotAllowed",
			"Delete needs the delete permission and a confirmation.",
		);
	return consoleAction(host, fields, scope);
}
// #endregion FUNC_consoleActionRoute

// #region FUNC_applyNote
/** @purpose Save one note of the console, so a human writes through the store rules. */
function applyNote(
	host: ConsoleHost,
	scope: ScopeKey,
	fields: Fields,
): ConsoleActionAnswer {
	const kind = noteKind(text(fields, "kind") || "note");
	const supersedes = listField(fields, "supersedes", ",").map(
		(target) => targetRecord(host, scope, target).id,
	);
	const refs =
		fields.refs === undefined ? undefined : listField(fields, "refs", "\n");
	const reviewAt = isoField(fields, "review_at");
	const saved = note(host.store, {
		scope,
		body: text(fields, "body"),
		kind,
		longform: text(fields, "longform"),
		...(supersedes.length ? { supersedes } : {}),
		...(refs === undefined ? {} : { refs }),
		ts: isoField(fields, "ts") ?? nowIso(),
		review_at: reviewAt ?? addDaysAtTime(Date.now(), host.config.review[kind]),
		session: "ui",
		turn: "ui",
		preset: "ui",
	});
	debug("Note saved", { event: "note", scope, kind, duplicate: !saved.ok });
	if (!saved.ok) return { duplicate: true };
	return { id: saved.value.id };
}
// #endregion FUNC_applyNote

// #region FUNC_applyProposal
/**
 * @purpose Accept or dismiss one pending proposal.
 * @invariants An accept applies its operation and closes the proposal in one store transaction.
 */
function applyProposal(
	host: ConsoleHost,
	fields: Fields,
	action: string,
): ConsoleActionAnswer {
	const proposal = pending(host.store).find(
		(item) => item.id === text(fields, "target"),
	);
	if (!proposal)
		throw new MemlensError("Data", "The proposal is no longer pending.");
	if (action === "dismiss") {
		dismiss(host.store, proposal.id);
		return { ok: true };
	}
	accept(
		host.store,
		proposal.id,
		(payload, tx) => applyAccepted(proposal, payload, tx),
		[...host.scopes, proposal.scope],
	);
	debug("Proposal accepted", { event: "accept", op: proposal.op });
	return { ok: true };
}
// #endregion FUNC_applyProposal

// #region FUNC_applyAccepted
/**
 * @purpose Apply the payload of one accepted proposal inside its transaction.
 * @invariants An op with no target writes nothing, so a lost target fails the accept instead of a
 *   silent write.
 */
function applyAccepted(
	proposal: Proposal,
	payload: unknown,
	tx: ProposalTx,
): void {
	const data = payload as ProposalPayload;
	if (proposal.op === "note") {
		noteCheckedTx(tx, acceptedNote(proposal, data));
		return;
	}
	if (!proposal.target) return;
	const target = proposal.target as Note["id"];
	if (proposal.op === "supersede")
		noteCheckedTx(tx, acceptedSupersede(proposal, data));
	else if (proposal.op === "hide") hideTx(tx, { id: target });
	else if (proposal.op === "review")
		reviewTx(tx, { id: target, reviewAt: data.review_at ?? null });
	else if (proposal.op === "amend")
		amendTx(tx, {
			id: target,
			...(data.body ? { body: data.body } : {}),
			...(data.longform ? { longform: data.longform } : {}),
			...(data.scope ? { scope: data.scope } : {}),
		});
}
// #endregion FUNC_applyAccepted

function acceptedNote(proposal: Proposal, data: ProposalPayload): NoteInput {
	return {
		scope: proposal.scope,
		body: data.body ?? "",
		kind: data.kind ?? "note",
		ts: data.ts ?? nowIso(),
		review_at: data.review_at ?? null,
		session: "ui",
		turn: "ui",
		preset: "ui",
		...(data.longform ? { longform: data.longform } : {}),
		...(data.supersedes?.length ? { supersedes: data.supersedes } : {}),
	};
}

function acceptedSupersede(proposal: Proposal, payload: unknown): NoteInput {
	const data = payload as {
		scope: ScopeKey;
		body: string;
		kind: NoteKind;
		review_at?: string | null;
		longform?: string;
	};
	return {
		scope: data.scope,
		body: data.body,
		kind: data.kind,
		review_at: data.review_at ?? null,
		session: "ui",
		turn: "ui",
		preset: "ui",
		supersedes: [proposal.target as Note["id"]],
		...(data.longform ? { longform: data.longform } : {}),
	};
}

// #region FUNC_applyScopeAction
/**
 * @purpose Hide or erase each note of one scope after one confirmation.
 * @invariants The whole set changes in one store transaction, so a failure changes no row.
 */
function applyScopeAction(
	host: ConsoleHost,
	scope: ScopeKey,
	fields: Fields,
	action: string,
): ConsoleActionAnswer {
	if (fields.confirm !== true)
		throw new MemlensError(
			"NotAllowed",
			"The scope action needs confirmation.",
		);
	const rows = scopeAction(
		host.store,
		scope,
		action === "scope-delete" ? "redact" : "hide",
		"ui scope action",
	);
	debug("Scope action applied", { event: "scope-action", action, rows });
	return { changed: rows };
}
// #endregion FUNC_applyScopeAction

// #region FUNC_applyRecordAction
/** @purpose Apply one action to one record. */
function applyRecordAction(
	host: ConsoleHost,
	scope: ScopeKey,
	fields: Fields,
	action: string,
): ConsoleActionAnswer {
	const record = targetRecord(host, scope, text(fields, "target"));
	switch (action) {
		case "amend":
			amendRecord(host, record, fields);
			break;
		case "review":
			review(
				host.store,
				record.id,
				addDaysAtTime(Date.now(), host.config.review[record.kind]),
			);
			break;
		case "forget":
			hide(host.store, record.id, "ui action");
			break;
		case "delete":
			redact(host.store, record.id, "ui action");
			break;
		default:
			throw new MemlensError("Usage", "The action is unknown.");
	}
	debug("Action done", { event: "applied", action, id: record.id });
	return { ok: true };
}
// #endregion FUNC_applyRecordAction

// #region FUNC_amendRecord
/**
 * @purpose Let a human correct one note.
 * @invariants The note changes before its targets link, so a note that moves takes the targets of
 *   the destination scope.
 * @invariants The body and the document that the request omits keep their stored text.
 */
function amendRecord(host: ConsoleHost, record: Note, fields: Fields): void {
	const destination = text(fields, "dest") || record.scope;
	const kind = text(fields, "kind");
	const ts = isoField(fields, "ts");
	const refs =
		fields.refs === undefined ? undefined : listField(fields, "refs", "\n");
	const reviewAt = isoField(fields, "review_at");
	const destScope = allowedScope(host, destination);
	const targets = listField(fields, "supersedes", ",").map(
		(target) => targetRecord(host, destScope, target).id,
	);
	host.store.publish((tx) => {
		amendTx(tx, {
			id: record.id,
			scope: destScope,
			...(fields.body === undefined ? {} : { body: text(fields, "body") }),
			...(fields.longform === undefined
				? {}
				: { longform: text(fields, "longform") }),
			...(kind ? { kind: noteKind(kind) } : {}),
			...(ts ? { ts } : {}),
			...(refs === undefined ? {} : { refs }),
		});
		if (targets.length > 0) linkSupersedesTx(tx, record.id, targets);
		if (reviewAt !== undefined) reviewTx(tx, { id: record.id, reviewAt });
	});
}
// #endregion FUNC_amendRecord

// #region INTERFACE_ConsoleViewAnswer
export interface ConsoleViewAnswer extends ConsoleModel {
	readonly proposals?: readonly Proposal[];
	readonly backend: string;
	readonly reviewPolicy?: ResolvedConfig["review"];
}
// #endregion INTERFACE_ConsoleViewAnswer

// #region FUNC_consoleViewAnswer
/**
 * @purpose Give the console model of one scope with the facts of its host, so each host assembles
 *   the view answer in one place.
 */
export async function consoleViewAnswer(
	host: ConsoleHost,
	fields: Fields,
	scope: ScopeKey,
): Promise<ConsoleViewAnswer & ConsoleHostFacts> {
	const kind = text(fields, "kind");
	const screen = text(fields, "screen") || "overview";
	if (!(CONSOLE_SCREENS as readonly string[]).includes(screen))
		throw new MemlensError("Usage", "The screen is unknown.");
	const model = await readConsole(
		host.store,
		host.config,
		scope,
		undefined,
		kind ? noteKind(kind) : null,
		screen as ConsoleScreen,
	);
	debug("View answered", { event: "view", scope, kind, screen });
	return {
		...model,
		...(screen === "proposals" ? { proposals: pending(host.store) } : {}),
		backend: "sqlite",
		...(screen === "review" ? { reviewPolicy: host.config.review } : {}),
		profiles: [...host.profiles],
		path: host.path,
		allowDelete: host.allowDelete,
	};
}
// #endregion FUNC_consoleViewAnswer

// #region FUNC_listField
/**
 * @purpose Give each value of one list field, so a route reads one list in one way.
 * @invariants A value can hold the other separator.
 */
function listField(fields: Fields, key: string, separator: string): string[] {
	return text(fields, key)
		.split(separator)
		.map((value) => value.trim())
		.filter(Boolean);
}
// #endregion FUNC_listField

// #region FUNC_wholeNumber
/** @purpose Give one whole-number field, so each route parses one integer in the same way. */
function wholeNumber(
	fields: Fields,
	key: string,
	min: number,
	whenEmpty: number,
	message: string,
): number {
	const parsed = z.coerce
		.number()
		.int()
		.min(min)
		.safeParse(text(fields, key) || whenEmpty);
	if (!parsed.success) throw new MemlensError("Usage", message);
	return parsed.data;
}
// #endregion FUNC_wholeNumber

// #region FUNC_consoleSearch
/**
 * @purpose Answer one search over the named scopes or each visible scope.
 * @invariants A scope outside the profile gives NotAllowed. An empty visible scope list gives no hit.
 */
export function consoleSearch(
	host: ConsoleHost,
	fields: Fields,
): readonly IndexHit[] {
	const limit = wholeNumber(
		fields,
		"limit",
		0,
		10,
		"The limit must be a whole number from 0.",
	);
	const named = listField(fields, "scopes", ",");
	if (named.length === 0 && host.scopes.length === 0) {
		debug("Search refused", { event: "search", hits: 0, scopes: 0 });
		return [];
	}
	const answer = search(
		host.store,
		{
			query: text(fields, "query"),
			scopes:
				named.length === 0
					? host.scopes
					: named.map((item) => allowedScope(host, item)),
			kinds: listField(fields, "kinds", ",").map(noteKind),
			since: text(fields, "since"),
			until: text(fields, "until"),
			due: text(fields, "due") === "1",
			limit,
		},
		nowIso(),
	);
	debug("Search answered", {
		event: "search",
		scopes: named.length === 0 ? host.scopes.length : named.length,
		hits: answer.length,
	});
	return answer;
}
// #endregion FUNC_consoleSearch

// #region INTERFACE_ConsoleEntry
export interface ConsoleEntry extends OpenEntry {
	readonly noteKind: NoteKind;
	readonly state: NoteState;
	readonly session: string;
	readonly preset: string;
	readonly supersedes: readonly string[];
	readonly superseded_by: string | null;
}
// #endregion INTERFACE_ConsoleEntry

// #region INTERFACE_ConsoleChildren
export interface ConsoleChildren extends OpenChildren {
	readonly text: string;
}
// #endregion INTERFACE_ConsoleChildren

// #region FUNC_consoleOpen
/** @purpose Give one note with its document, or the children of one range. */
export function consoleOpen(
	host: ConsoleHost,
	fields: Fields,
	scope: ScopeKey,
): ConsoleEntry | ConsoleChildren {
	return host.store.read(() => {
		const address = parseAddress(text(fields, "target"));
		if (!address)
			throw new MemlensError("Usage", "The target must be an address.");
		const key = allowedScope(host, address.scope ?? scope);
		if (address.kind === "range" || address.kind === "scoped-range") {
			const view = loadView(host.store.handle(), key);
			const { children } = openRange(key, view, address.start, address.end);
			const range = alignedRangeOf(address.start, address.end);
			const selected = range === null ? null : lineOf(view, range);
			const first = children[0];
			const last = children.at(-1);
			return {
				kind: "children",
				children,
				text:
					selected === null
						? dateSpan(first?.ts_from ?? "", last?.ts_to ?? "")
						: selected.kind === "record"
							? selected.body
							: textOfLine(selected) || dateSpan(selected.from, selected.to),
			};
		}
		const row = targetRecord(host, scope, text(fields, "target"));
		const offset = wholeNumber(
			fields,
			"offset",
			0,
			0,
			"The offset must be a whole number from 0.",
		);
		debug("Open answered", {
			event: "open",
			scope: key,
			pos: address.pos,
			offset,
		});
		return {
			...openNote(key, row, "all", offset),
			noteKind: row.kind,
			state: row.state,
			session: row.session,
			preset: row.preset,
			supersedes: supersedesOf(host.store, row.id),
			superseded_by: row.superseded_by,
		};
	});
}
// #endregion FUNC_consoleOpen

// #region FUNC_consoleCatalog
/** @purpose Give the catalog lines below one range, so the console draws one level. */
export async function consoleCatalog(
	host: ConsoleHost,
	fields: Fields,
	scope: ScopeKey,
): Promise<readonly SliceLine[]> {
	const start = wholeNumber(
		fields,
		"start",
		0,
		0,
		"The catalog target must be a range.",
	);
	const level = wholeNumber(
		fields,
		"level",
		1,
		0,
		"The catalog target must be a range.",
	);
	debug("Catalog answered", { event: "catalog", start, level });
	return readConsoleCatalog(host.store, host.config, scope, start, level);
}
// #endregion FUNC_consoleCatalog
