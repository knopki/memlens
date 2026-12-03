/**
 * The rules of the active scope.
 *
 * #region moduleContract
 * @modulecontract
 * @purpose Resolve one active scope key for one working context, so each session writes the scope
 * of its directory and workspace.
 * @scope
 *  - Rule matching, the trace of the rules, the canonical form of a remote, the automatic fallback
 *    list, the repository name of a remote, the visible scope list of a profile, and the join of the
 *    active scope into the globs of a profile.
 *  - NOT: reading the git configuration, the file system, or the harness state. The caller collects
 *    the subject.
 * @invariants
 *  - Each match gives a valid scope key, or falls through to the next rule or the default.
 *  - The automatic list applies after the rules: the git remote, the repository name, the
 *    workspace name, the directory name, then the fallback key of the caller.
 *  - The remote key keeps the full path after the host, and the case stays as given.
 *  - The canonical remote holds the host and the path. It holds no scheme, no user part, no `.git`
 *    suffix, and no trailing slash.
 *  - The trace holds one entry for each rule, in the order of the rules.
 *  - The visible list holds only scope keys that a profile glob matches, in the given order.
 *  - The join adds the literal key of the active scope when no profile glob matches it.
 * @keywords active, scope, rule, git_remote, path, workspace, repo, automatic, source, visible, join
 * #endregion moduleContract
 */

import { debuglog } from "node:util";
import { globMatches, listed } from "./config/glob.js";
import type { Glob, Rule, ScopeDefault } from "./domain/config-types.js";
import {
	normalizeScopeKey,
	sanitizeName,
	validateScopeKey,
} from "./domain/scope.js";
import type { ScopeKey } from "./types/primitives.js";

const debug = debuglog("memlens:active-scope");

/** The inputs of the rules and the automatic list from one working context. */
export interface ScopeSubject {
	/** The origin URL of the repository, in the ssh, scp, or https form. */
	gitRemote?: string | null;

	/** The repository name without a remote, for example `memlens` or `acme/api`. */
	repo?: string | null;

	/** The workspace id, for example `ws_01H`. The rules match it. */
	workspace?: string | null;

	/** The workspace name, for example `dsh`. The automatic list uses it. */
	workspaceName?: string | null;

	/** The working directory. The automatic list takes its last segment. */
	path?: string | null;
}

/** The active scope key with the rule that gave it. */
export interface ActiveScope {
	key: ScopeKey;

	/** The index of the rule in the list, or null when the default key applies. */
	rule: number | null;
}

/** The reason why one rule gave its key or no key. */
export type RuleVerdict = "matched" | "no-input" | "no-match" | "invalid-key";

/** The result of one rule on one subject. */
export interface RuleTrace {
	/** The rule of the configuration. */
	readonly rule: Rule;

	/** The reason of the result. */
	readonly verdict: RuleVerdict;

	/** The key of a matched rule, and null for each other verdict. */
	readonly key: ScopeKey | null;
}

/** The active scope key, the rule that gave it, and the verdict of each rule. */
export interface ScopeResolution {
	readonly key: ScopeKey;

	/** The index of the rule in the list, or null when the default key applies. */
	readonly rule: number | null;

	/** One entry for each rule, in the order of the rules. */
	readonly trace: readonly RuleTrace[];
}

/** The step of the automatic list that gave the key. */
export type AutomaticSource =
	| "git_remote"
	| "git"
	| "workspace"
	| "path"
	| "default";

/** The automatic active scope key with the step that gave it. */
export interface AutomaticScope {
	key: ScopeKey;
	source: AutomaticSource;
}

/** The fallback key when the caller states none. */
const FALLBACK_SCOPE_KEY = "project:misc" as ScopeKey;

// #region FUNC_repoName
/**
 * @purpose Take the repository name from one remote, so `{repo}` names the project.
 */
export function repoName(remote: string): string {
	const last = remote.trim().split(/[/:]/).filter(Boolean).at(-1) ?? "";
	return sanitizeName(last.replace(/\.git$/, ""));
}
// #endregion FUNC_repoName

// #region FUNC_normalizeRemote
/** @purpose Give one canonical form of a remote URL, so one rule matches each clone of a repository. */
export function normalizeRemote(remote: string): string {
	const { canonical: text } = parseRemote(remote);
	debug("Remote normalized", { event: "normalize-remote", remote, text });
	return text;
}
// #endregion FUNC_normalizeRemote

// #region FUNC_resolveScope
/**
 * @purpose Apply the ordered rules to one subject, so one context maps to one scope key.
 * @invariants A rule matches `git_remote` with a glob, `path` with a glob, or `workspace` with an id.
 * @invariants The rules go in order, and the first match gives the key and its rule index.
 * @invariants A rule with no subject input gives no key, and the key part `{repo}` takes the
 *   repository name of the remote, sanitized, with its case.
 * @invariants A substituted key outside the scope grammar gives no key, and the next rule applies.
 * @ensures No matching rule gives the key of `default` and a null rule index.
 */
export function resolveScope(
	scopeDefault: ScopeDefault,
	subject: ScopeSubject,
): ScopeResolution {
	const trace = scopeDefault.rules.map((rule) => oneTrace(rule, subject));
	const index = trace.findIndex((entry) => entry.key !== null);
	const entry = index < 0 ? null : (trace[index] ?? null);
	const key = entry?.key ?? null;
	if (entry === null || key === null) {
		debug("Active scope default", {
			event: "active-scope",
			key: scopeDefault.default,
			rule: null,
		});
		return { key: scopeDefault.default, rule: null, trace };
	}
	debug("Active scope matched", {
		event: "active-scope",
		key,
		rule: index,
		match: entry.rule.match,
	});
	return { key, rule: index, trace };
}
// #endregion FUNC_resolveScope

// #region FUNC_activeScope
/** @purpose Give the key of one context to a caller that needs no trace, so the plugin reads one value. */
export function activeScope(
	scopeDefault: ScopeDefault,
	subject: ScopeSubject,
): ActiveScope {
	const { key, rule } = resolveScope(scopeDefault, subject);
	return { key, rule };
}
// #endregion FUNC_activeScope

// #region FUNC_automaticScope
/**
 * @purpose Apply the automatic list to one subject, so a context with no matching rule gets a key.
 * @invariants An ssh, scp, or https remote gives `project:<path after the host>`, and the path
 *   keeps each nested group. A local remote gives no key.
 * @invariants An empty name skips its step.
 * @ensures The result names its source, and the last step gives the fallback key.
 */
export function automaticScope(
	subject: ScopeSubject,
	fallback: ScopeKey = FALLBACK_SCOPE_KEY,
): AutomaticScope {
	const remote = subject.gitRemote;
	if (remote !== null && remote !== undefined) {
		const key = remoteScope(remote);
		if (key !== null) return selected(key, "git_remote");
	}
	const repo = namedScope(subject.repo);
	if (repo !== null) return selected(repo, "git");
	const workspace = namedScope(subject.workspaceName);
	if (workspace !== null) return selected(workspace, "workspace");
	const directory = namedScope(dirName(subject.path));
	if (directory !== null) return selected(directory, "path");
	return selected(fallback, "default");
}
// #endregion FUNC_automaticScope

// #region FUNC_withActiveScope
/** @purpose Add the active scope key to the globs of one profile, so a session works in its own scope. */
export function withActiveScope(
	globs: readonly Glob[],
	active: ScopeKey,
): Glob[] {
	if (globs.some((glob) => globMatches(glob, active))) return [...globs];
	debug("Active scope joined the profile", {
		event: "active-scope-join",
		scope: active,
	});
	return [...globs, active];
}
// #endregion FUNC_withActiveScope

// #region FUNC_visibleScopes
/** @purpose Filter the known scopes through the globs of one profile, so the profile sees its scopes only. */
export function visibleScopes(
	globs: readonly Glob[],
	scopes: readonly ScopeKey[],
): ScopeKey[] {
	const visible = scopes.filter((key) => listed(globs, key));
	debug("Visible scopes resolved", {
		event: "visible-scopes",
		known: scopes.length,
		visible: visible.length,
	});
	return visible;
}
// #endregion FUNC_visibleScopes

function selected(key: ScopeKey, source: AutomaticSource): AutomaticScope {
	debug("Automatic scope selected", {
		event: "automatic-scope",
		key,
		source,
	});
	return { key, source };
}

// #region FUNC_remoteScope
/**
 * @purpose Take the scope key from one remote, so the automatic list names the project of the remote.
 * @invariants The forms `ssh://`, `scp`, and `https://` are accepted.
 * @invariants A local remote gives no key, and a path with no organization gives no key.
 */
function remoteScope(remote: string): ScopeKey | null {
	const { path } = parseRemote(remote);
	return path === null ? null : remotePathScope(path);
}
// #endregion FUNC_remoteScope

// #region FUNC_parseRemote
/** @purpose Give rule matching and automatic scope selection one remote interpretation. */
function parseRemote(remote: string): {
	canonical: string;
	path: string | null;
} {
	const text = remote.trim();
	const local = isLocalRemote(text);
	const scheme = /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/]+@)?/i.exec(text);
	const scp =
		scheme === null && !local ? /^(?:[^@/]+@)?([^:/]+):(.+)$/.exec(text) : null;
	const address =
		scheme !== null
			? text.slice(scheme[0].length)
			: scp !== null && !/^\d+\//.test(scp[2] ?? "")
				? `${scp[1]}/${scp[2]}`
				: text;
	const canonical = address.replace(/\/+$/, "").replace(/\.git$/i, "");
	const slash = address.indexOf("/");
	const host = address.slice(0, slash);
	const network =
		!local &&
		slash > 0 &&
		(scheme !== null ||
			scp !== null ||
			host.includes(".") ||
			host === "localhost");
	return { canonical, path: network ? address.slice(slash + 1) : null };
}
// #endregion FUNC_parseRemote

function isLocalRemote(remote: string): boolean {
	if (/^file:/i.test(remote)) return true;
	if (
		remote.startsWith("/") ||
		remote.startsWith("./") ||
		remote.startsWith("../") ||
		remote.startsWith("~/")
	) {
		return true;
	}
	return /^[a-z]:[\\/]/i.test(remote);
}

function remotePathScope(path: string): ScopeKey | null {
	const clean = (path.split(/[?#]/)[0] ?? "").replace(/\/+$/, "");
	const segments = clean.split("/").filter((part) => part.length > 0);
	if (segments.length < 2) return null;
	const last = segments.at(-1)?.replace(/\.git$/i, "") ?? "";
	if (last.length === 0) return null;
	const name = sanitizeName([...segments.slice(0, -1), last].join("/"));
	const key = normalizeScopeKey(`project:${name}`);
	return validateScopeKey(key) ? key : null;
}

function namedScope(value: string | null | undefined): ScopeKey | null {
	if (value === null || value === undefined) return null;
	const name = value.trim();
	if (name.length === 0) return null;
	const key = normalizeScopeKey(`project:${sanitizeName(name)}`);
	return validateScopeKey(key) ? key : null;
}

function dirName(path: string | null | undefined): string | null {
	if (path === null || path === undefined) return null;
	const trimmed = path.trim().replace(/[\\/]+$/, "");
	const index = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
	return trimmed.slice(index + 1);
}

function oneTrace(rule: Rule, subject: ScopeSubject): RuleTrace {
	if (rule.match === "git_remote") {
		const remote = subject.gitRemote;
		if (remote === null || remote === undefined)
			return { rule, verdict: "no-input", key: null };
		if (!globMatches(rule.glob, remote))
			return { rule, verdict: "no-match", key: null };
		const key = rule.key.replaceAll("{repo}", repoName(remote)) as ScopeKey;
		return validateScopeKey(key)
			? { rule, verdict: "matched", key }
			: { rule, verdict: "invalid-key", key: null };
	}
	if (rule.match === "path") {
		const path = subject.path;
		if (path === null || path === undefined)
			return { rule, verdict: "no-input", key: null };
		return globMatches(rule.glob, path)
			? {
					rule,
					verdict: "matched",
					key: normalizeScopeKey(rule.key) as ScopeKey,
				}
			: { rule, verdict: "no-match", key: null };
	}
	const workspace = subject.workspace;
	if (workspace === null || workspace === undefined)
		return { rule, verdict: "no-input", key: null };
	if (workspace !== rule.id) return { rule, verdict: "no-match", key: null };
	return {
		rule,
		verdict: "matched",
		key: normalizeScopeKey(rule.key) as ScopeKey,
	};
}
