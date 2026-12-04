/**
 * #region moduleContract
 * @modulecontract
 * @purpose Answer each memory read from the store rows, without a log scan.
 * @scope
 *  - The open of one note and of one range, the due review list, and the scope list.
 *  - NOT: the address grammar, the index storage, the locks, the tool schemas, and the find filters.
 * @invariants
 *  - A read uses the supplied rows with no log scan and no wait for a compaction.
 * @keywords open, longform, range, review, due, scopes, reads, store
 * #endregion moduleContract
 */

import { debuglog } from "node:util";
import { dueReviews, liveMarks } from "../store/reads.js";
import type { Store } from "../store/store.js";
import type { Note } from "../store/types.js";
import {
	loadView,
	nodeAt,
	nodeValid,
	notesInRange,
	textOfRange,
	type View,
} from "../store/view.js";
import type { IsoTime, NoteKind, ScopeKey } from "../types/primitives.js";
import type { Range } from "../types/tree.js";
import { renderAddress, renderRange } from "./address-form.js";
import { earliestTime, latestTime } from "./date-span.js";
import { dayOf } from "./day.js";
import { alignedRangeOf, cutAtWord, LINE_LIMIT, noteText } from "./tree.js";

const debug = debuglog("memlens:reads");

export type ReadSource = Store;

export type OpenSubject = Pick<
	Note,
	| "id"
	| "pos"
	| "ts"
	| "body"
	| "longform"
	| "review_at"
	| "modified_at"
	| "refs"
>;

export const LONGFORM_HEAD = 2048;

export const LONGFORM_ALL = 16_384;

export type LongformMode = "none" | "head" | "all";

export interface OpenEntry {
	readonly kind: "entry";
	readonly addr: string;
	readonly pos: number;
	readonly id: string;
	readonly ts: string;
	readonly scope: ScopeKey;
	readonly body: string;
	readonly longform?: string;
	readonly longformChars: number;
	readonly longformOffset: number;
	readonly longformTruncated: boolean;
	readonly review_at: string | null;
	readonly modified_at: string;
	readonly refs: readonly string[];
}

export interface OpenLine {
	readonly addr: string;
	readonly ts_from: string;
	readonly ts_to: string;
	readonly text: string;
	readonly built: boolean;
	readonly chars: number;
}

export interface OpenChildren {
	readonly kind: "children";
	readonly children: readonly OpenLine[];
}

// #region FUNC_openNote
/**
 * @purpose Give one note with the visible part of its document.
 * @invariants The mode head gives 2048 characters at most, and all gives 16384.
 * A negative offset reads from zero. The mode none omits the document text and keeps the full
 * length.
 */
export function openNote(
	scope: ScopeKey,
	record: OpenSubject,
	mode: LongformMode = "head",
	offset = 0,
): OpenEntry {
	const document = record.longform ?? "";
	const start = Math.max(0, offset);
	const cap = mode === "all" ? LONGFORM_ALL : LONGFORM_HEAD;
	const slice = mode === "none" ? "" : document.slice(start, start + cap);
	const next = mode === "none" ? 0 : start + slice.length;
	debug("Note opened", {
		event: "open",
		pos: record.pos,
		mode,
		chars: document.length,
	});
	return {
		kind: "entry",
		addr: renderAddress(scope, record.pos, null),
		pos: record.pos,
		id: record.id,
		ts: record.ts,
		scope,
		body: record.body,
		...(mode === "none" ? {} : { longform: slice }),
		longformChars: document.length,
		longformOffset: next,
		longformTruncated: next < document.length,
		review_at: record.review_at,
		modified_at: record.modified_at,
		refs: record.refs,
	};
}
// #endregion FUNC_openNote

// #region FUNC_openRange
/**
 * @purpose Give the non-empty child lines of one range of positions.
 * @invariants An aligned range splits into its two halves. Each non-empty half gives one line.
 * A record half gives its body. A clean node half gives its summary. Another half gives a temporary
 * line with the text of its two children.
 * A range that matches no node geometry gives one line with the text of its live notes, or no line
 * when it holds none.
 */
export function openRange(
	scope: ScopeKey,
	view: View,
	start: number,
	end: number,
): OpenChildren {
	const range = alignedRangeOf(start, end);
	if (range === null) return unalignedChildren(scope, view, start, end);
	const children = halfChildren(scope, view, range);
	debug("Range opened", {
		event: "open_range",
		start,
		end,
		lines: children.length,
	});
	return { kind: "children", children };
}
// #endregion FUNC_openRange

function unalignedChildren(
	scope: ScopeKey,
	view: View,
	start: number,
	end: number,
): OpenChildren {
	const notes = notesInRange(view, start, end + 1);
	debug("Range opened", {
		event: "open_range",
		start,
		end,
		lines: notes.length === 0 ? 0 : 1,
	});
	return {
		kind: "children",
		children:
			notes.length === 0
				? []
				: [
						line(
							scope,
							period(notes),
							start,
							null,
							notesText(notes, LINE_LIMIT),
						),
					],
	};
}

function notesText(notes: readonly Note[], limit: number): string {
	return cutAtWord(
		notes.map((note) => noteText(note.body, note.longform, limit)).join("; "),
		limit,
	);
}

function halfChildren(
	scope: ScopeKey,
	view: View,
	range: Range,
): readonly OpenLine[] {
	const { start, level } = range;
	const children: OpenLine[] = [];
	for (const half of [
		{ start, level: level - 1 },
		{ start: start + 2 ** (level - 1), level: level - 1 },
	]) {
		const notes = notesInRange(view, half.start, half.start + 2 ** half.level);
		const note = notes[0];
		if (note === undefined) continue;
		children.push(
			half.level === 0
				? recordLine(scope, note)
				: nodeLine(scope, view, notes, half),
		);
	}
	return children;
}

function recordLine(scope: ScopeKey, note: Note): OpenLine {
	return {
		addr: renderAddress(scope, note.pos, null),
		ts_from: note.ts,
		ts_to: note.ts,
		text: note.body,
		built: true,
		chars: note.body.length,
	};
}

function nodeLine(
	scope: ScopeKey,
	view: View,
	notes: readonly Note[],
	half: { readonly start: number; readonly level: number },
): OpenLine {
	const node = nodeAt(view, half.level, half.start);
	if (node === undefined || !nodeValid(view, node))
		return line(
			scope,
			period(notes),
			half.start,
			half,
			textOfRange(view, half),
		);
	return {
		addr: renderRange(scope, node),
		ts_from: node.ts_from,
		ts_to: node.ts_to,
		text: node.summary,
		built: true,
		chars: node.summary.length,
	};
}

export interface DueRecord {
	readonly addr: string;
	readonly scope: ScopeKey;
	readonly pos: number;
	readonly ts: string;
	readonly kind: NoteKind;
	readonly body: string;
	readonly review_at: string | null;
}

// #region FUNC_dueRecords
/**
 * @purpose List the due records of the supplied scopes, so a review answers without a log scan.
 * @invariants A record is due when its review time is now or earlier. A null scope list takes each scope
 * of the source. A record with no review value is never due.
 */
export function dueRecords(
	source: ReadSource,
	scopes: readonly ScopeKey[] | null,
	now: IsoTime,
	kind: NoteKind | null = null,
): readonly DueRecord[] {
	const due = dueReviews(source, scopes, now, kind).map((note) => ({
		addr: renderAddress(note.scope, note.pos, null),
		scope: note.scope,
		pos: note.pos,
		ts: note.ts,
		kind: note.kind,
		body: note.body,
		review_at: note.review_at,
	}));
	debug("Review listed", { event: "due", count: due.length, kind });
	return due;
}
// #endregion FUNC_dueRecords

export interface ScopeLine {
	readonly key: ScopeKey;
	readonly notes: number;
	readonly lastSeen: string;
}

// #region FUNC_scopeLines
/**
 * @purpose List the visible scopes with a live count and the date of the latest live write.
 * @invariants Keep the supplied scope order. A null scope list takes each live scope in key order.
 * lastSeen is the UTC date of the latest modified_at of a live note.
 */
export function scopeLines(
	source: ReadSource,
	scopes: readonly ScopeKey[] | null,
): readonly ScopeLine[] {
	const marks = liveMarks(source);
	const visible = scopes ?? [...marks.keys()];
	const lines = visible.flatMap((scope) => {
		const mark = marks.get(scope);
		if (!mark) return [];
		return [{ key: scope, notes: mark.count, lastSeen: dayOf(mark.latest) }];
	});
	debug("Scopes listed", { event: "scopes", count: lines.length });
	return lines;
}
// #endregion FUNC_scopeLines

// #region FUNC_period
/**
 * @purpose Give the date span of one set of notes.
 * @invariants The span runs from the earliest note time to the latest note time. An empty set
 *   gives an empty span.
 */
function period(notes: readonly { readonly ts: string }[]): {
	from: string;
	to: string;
} {
	return {
		from: notes.reduce((low, note) => earliestTime(low, note.ts), ""),
		to: notes.reduce((high, note) => latestTime(high, note.ts), ""),
	};
}
// #endregion FUNC_period

function line(
	scope: ScopeKey,
	dates: { from: string; to: string },
	pos: number,
	half: { readonly start: number; readonly level: number } | null,
	text = "",
): OpenLine {
	return {
		addr: half ? renderRange(scope, half) : renderAddress(scope, pos, null),
		ts_from: dates.from,
		ts_to: dates.to,
		text,
		built: false,
		chars: text.length,
	};
}

// #region FUNC_loadRangeView
/**
 * @purpose Read the view of one scope for an open of a range.
 */
export function loadRangeView(store: Store, scope: ScopeKey): View {
	return loadView(store.handle(), scope);
}
// #endregion FUNC_loadRangeView
