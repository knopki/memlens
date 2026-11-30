/**
 * #region moduleContract
 * @purpose Give the CLI and the plugin one scope result from Git and the working context.
 * @scope Git inputs, scope rules, the automatic list, and the rule trace.
 * @keywords scope, context, git, remote, workspace, trace
 * #endregion moduleContract
 */

import { execFileSync } from "node:child_process";
import { basename, dirname } from "node:path";
import { debuglog } from "node:util";
import {
	automaticScope,
	normalizeRemote,
	type RuleTrace,
	resolveScope,
} from "./domain/active-scope.js";
import type { ScopeDefault } from "./domain/config-types.js";
import type { ScopeKey } from "./types/primitives.js";

const debug = debuglog("memlens:scope-context");

/** The selected scope, its Git inputs, and the verdict of each rule. */
export interface ScopeContextResult {
	readonly key: ScopeKey;
	readonly rule: number | null;
	readonly source: string;
	readonly remote: string | null;
	readonly canonical: string | null;
	readonly dir: string;
	readonly repo: string | null;
	readonly trace: readonly RuleTrace[];
}

// #region FUNC_resolveScopeContext
/**
 * @purpose Resolve one scope for both hosts, with the inputs and trace for CLI diagnostics.
 */
export function resolveScopeContext(
	scopeDefault: ScopeDefault,
	cwd: string,
	workspace?: string,
	workspaceName?: string,
): ScopeContextResult {
	const git = (...args: string[]): string | null => {
		if (!cwd) return null;
		try {
			return (
				execFileSync("git", args, {
					cwd,
					encoding: "utf8",
					stdio: ["ignore", "pipe", "ignore"],
				}).trim() || null
			);
		} catch {
			return null;
		}
	};
	const remote = selectedRemote(git);
	const canonical = remote === null ? null : normalizeRemote(remote);
	const subject = {
		gitRemote: canonical,
		path: cwd || null,
		workspace: workspace ?? null,
		workspaceName: workspaceName ?? null,
		repo: repositoryName(git),
	};
	const resolution = resolveScope(scopeDefault, subject);
	const selected =
		resolution.rule === null
			? automaticScope({ ...subject, gitRemote: remote }, scopeDefault.default)
			: { key: resolution.key, source: "rule" };
	debug("Scope selected", {
		event: "scope",
		key: selected.key,
		source: selected.source,
		rule: resolution.rule,
	});
	return {
		...selected,
		rule: resolution.rule,
		remote,
		canonical,
		dir: cwd,
		repo: subject.repo,
		trace: resolution.trace,
	};
}
// #endregion FUNC_resolveScopeContext

// #region FUNC_selectedRemote
/**
 * @purpose Select the same effective remote URL for both hosts.
 */
function selectedRemote(
	git: (...args: string[]) => string | null,
): string | null {
	const names =
		git("remote")
			?.split("\n")
			.map((name) => name.trim())
			.filter((name) => name.length > 0) ?? [];
	const name = names.includes("origin") ? "origin" : names[0];
	return name === undefined ? null : git("remote", "get-url", name);
}
// #endregion FUNC_selectedRemote

// #region FUNC_repositoryName
/**
 * @purpose Keep the main repository name across Git worktrees.
 */
function repositoryName(
	git: (...args: string[]) => string | null,
): string | null {
	const common = git("rev-parse", "--path-format=absolute", "--git-common-dir");
	const root = common === null ? null : git("rev-parse", "--show-toplevel");
	if (common === null || root === null) return null;
	return basename(common) === ".git"
		? basename(dirname(common))
		: basename(root);
}
// #endregion FUNC_repositoryName
