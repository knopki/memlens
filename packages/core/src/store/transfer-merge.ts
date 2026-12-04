/**
 * #region moduleContract
 * @modulecontract
 * @purpose Join one incoming note with the local row through the five merge channels, so no update is lost.
 * @scope The lifecycle, content, review, and supersede channels; the version clock text.
 *  NOT: the transfer text and the store write.
 * @keywords transfer, merge, channel, clock, version, content, review, tombstone
 * #endregion moduleContract
 */

import { uuidTime } from "../domain/uuid.js";
import { formatVersion, parseVersion } from "./clock.js";
import type { LocalRow, Row } from "./transfer-format.js";
import type { NoteState } from "./types.js";

const STATE_RANK: Record<NoteState, number> = {
	live: 0,
	hidden: 1,
	deleted: 2,
};

/** The fields that one content version covers. */
const CONTENT_FIELDS = [
	"scope",
	"ts",
	"kind",
	"body",
	"longform",
	"refs",
	"session",
	"turn",
	"preset",
] as const;

/** The fields that the lifecycle, review, and stamp channels write. */
const LIFECYCLE_FIELDS = [
	"state",
	"cleared",
	"superseded_by",
	"review_at",
	"reviewed_at",
	"created_at",
	"modified_at",
] as const;

/** The fields that hold one version text. */
const VERSION_FIELDS = ["v", "v_content", "v_review"] as const;

/** The result of one merge of a local row and an incoming row. */
export interface Decision {
	merged: Row;
	changed: boolean;
	contentLost: boolean;
	contentKept: boolean;
	reviewLost: boolean;
	reviewKept: boolean;
}

// #region FUNC_mergeRow
/**
 * @purpose Join the five channels of one present note with its incoming copy.
 * @invariants Each field takes one value: the base spread of the content winner, or its channel
 *  rule below. No later write repeats a field of the base.
 * @invariants Lifecycle takes the greater rank, and cleared latches to true.
 * @invariants The content group follows the greater v_content and skips a deleted or cleared row.
 * @invariants The review group follows the greater v_review. The first supersede link stays.
 * @invariants Each later version field takes the text maximum. The earlier created_at stays.
 * @invariants The later modified_at stays, because a lifecycle write also stamps it.
 * @invariants Each lost or kept flag compares one side with the merged row, so the report and the
 *  row come from one write.
 */
export function mergeRow(local: LocalRow, incoming: Row): Decision {
	const state =
		STATE_RANK[incoming.state] > STATE_RANK[local.state]
			? incoming.state
			: local.state;
	const cleared = local.cleared || incoming.cleared;
	const contentOpen = state !== "deleted" && !cleared;
	const contentWins = contentOpen && incoming.v_content > local.v_content;
	const reviewWins =
		incoming.v_review !== null &&
		(local.v_review === null || incoming.v_review > local.v_review);
	const merged: Row = {
		...(contentWins ? incoming : local),
		state,
		cleared,
		superseded_by: local.superseded_by ?? incoming.superseded_by,
		created_at: minText(local.created_at, incoming.created_at),
		modified_at: maxText(local.modified_at, incoming.modified_at),
		v: maxText(local.v, incoming.v),
		v_content: maxText(local.v_content, incoming.v_content),
		v_review: maxReview(local.v_review, incoming.v_review),
		review_at: reviewWins ? incoming.review_at : local.review_at,
		reviewed_at: reviewWins ? incoming.reviewed_at : local.reviewed_at,
	};
	if (cleared) {
		merged.state = "deleted";
		merged.body = "";
		merged.longform = null;
	}
	return {
		merged,
		changed: rowDiffers(local, merged),
		contentLost: contentWins && contentDiffers(local, merged),
		contentKept:
			contentOpen &&
			local.v_content > incoming.v_content &&
			contentDiffers(incoming, merged),
		reviewLost:
			reviewWins && local.v_review !== null && reviewDiffers(local, merged),
		reviewKept:
			local.v_review !== null &&
			incoming.v_review !== null &&
			local.v_review > incoming.v_review &&
			reviewDiffers(incoming, merged),
	};
}
// #endregion FUNC_mergeRow

// #region FUNC_foldClock
/**
 * @purpose Give the clock text that outranks the current value, each incoming version, and each time
 *   that an incoming id embeds.
 * @invariants Only a version text that parses can raise the clock.
 * @invariants A local note that a caller mints after the import stands above each imported row, so
 *   the physical part of the clock reaches one millisecond above the greatest embedded time.
 */
export function foldClock(
	current: string,
	versions: readonly string[],
	ids: readonly string[],
	store: string,
): string {
	let greatest = parseVersion(current) === null ? "" : current;
	for (const value of versions)
		if (parseVersion(value) !== null && value > greatest) greatest = value;
	const embedded = ids.reduce((max, id) => {
		const time = uuidTime(id);
		return time !== null && time > max ? time : max;
	}, 0);
	const found = parseVersion(greatest);
	const identity = found?.store ?? store;
	if (identity === "") return greatest;
	const raised = formatVersion({
		physical: Math.max(embedded === 0 ? 0 : embedded + 1, found?.physical ?? 0),
		counter: 0,
		store: identity,
	});
	if (raised > greatest) return raised;
	return greatest;
}
// #endregion FUNC_foldClock

function contentDiffers(left: Row, right: Row): boolean {
	return (
		!sameRefs(left.refs, right.refs) ||
		CONTENT_FIELDS.some(
			(field) => field !== "refs" && left[field] !== right[field],
		)
	);
}

function reviewDiffers(left: Row, right: Row): boolean {
	return (
		left.review_at !== right.review_at || left.reviewed_at !== right.reviewed_at
	);
}

// #region FUNC_rowDiffers
/** @purpose Report whether one merge changed a stored field of the note. */
function rowDiffers(left: Row, right: Row): boolean {
	return (
		contentDiffers(left, right) ||
		LIFECYCLE_FIELDS.some((field) => left[field] !== right[field]) ||
		VERSION_FIELDS.some((field) => left[field] !== right[field])
	);
}
// #endregion FUNC_rowDiffers

function sameRefs(left: readonly string[], right: readonly string[]): boolean {
	return (
		left.length === right.length &&
		left.every((value, index) => value === right[index])
	);
}

function maxText(left: string, right: string): string {
	return left > right ? left : right;
}

function minText(left: string, right: string): string {
	return left < right ? left : right;
}

function maxReview(left: string | null, right: string | null): string | null {
	if (left === null) return right;
	if (right === null) return left;
	return left > right ? left : right;
}
