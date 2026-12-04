/**
 * #region moduleContract
 * @modulecontract
 * @purpose Give each CLI command one opened store and one resolved configuration, so no command
 * reads files or the environment itself.
 * @scope
 *  - The base TOML load, the CLI store path order, the profile scopes, and the visible scope list.
 *  - The active scope of one directory: the configured rules, then the automatic list.
 *  - NOT: command semantics, argument parsing, output formats, and the harness patch.
 * @invariants
 *  - The store path order is --store, then MEMLENS_STORE, then the base file.
 *  - A missing base file gives the default layer without a parser, and the CLI writes no file.
 *  - A base file that exists but the read rejects fails the load. The error text reaches the
 *    error stream of the binary.
 *  - Each runtime owns one row store and the visible scopes of its selected profile.
 *  - Scope rules take precedence over the automatic list: the Git remote, the repository name,
 *    the directory name, and the fallback key of `scope_default.default`.
 *  - The rules read the canonical remote, and the automatic list reads the Git form.
 *  - The Git remote is origin when it exists, and the first remote otherwise.
 * #endregion moduleContract
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { debuglog } from "node:util";
import type {
	BaseConfig,
	ResolvedConfig,
	ScopeContextResult,
	ScopeKey,
} from "@memlens/core";
import {
	expandTilde,
	listed,
	liveCounts,
	loadBaseConfig,
	nativeDirs,
	resolveConfig,
	resolveScopeContext,
	Store,
	storePath,
	visibleScopes,
} from "@memlens/core";

const debug = debuglog("memlens:runtime");

/** One opened CLI runtime: configuration, a row store, and visible profile scopes. */
export interface Runtime {
	readonly base: BaseConfig;
	readonly config: ResolvedConfig;
	readonly path: string;
	readonly store: Store;
	readonly scopes: readonly ScopeKey[];
	close(): Promise<void>;
}

// #region FUNC_loadCliBaseConfig
/** Read the base layer: the file of the config directory, or the defaults for an absent file. */
export function loadCliBaseConfig(
	env: Record<string, string | undefined>,
): BaseConfig {
	const { configDir, dataDir } = nativeDirs(env);
	const text = readCliFile(join(configDir, "config.toml"));
	const layer = loadBaseConfig(text, dataDir);
	debug("Base layer loaded", {
		event: "base",
		fromFile: text !== null,
		profiles: Object.keys(layer.profile).length,
	});
	return layer;
}
// #endregion FUNC_loadCliBaseConfig

// #region FUNC_readCliFile
/**
 * @purpose Read one configuration file, and give null only when the file is absent.
 * @invariants A read that fails for another cause, for example no permission, throws. The caller
 *   then reports the cause instead of loading the default layer in its place.
 */
export function readCliFile(path: string): string | null {
	try {
		return readFileSync(path, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
		debug("Config file read rejected", {
			event: "config-read-error",
			path,
			error: error instanceof Error ? error.message : String(error),
		});
		throw error;
	}
}
// #endregion FUNC_readCliFile

// #region FUNC_cliStorePath
/**
 * @purpose Select the store directory of one command, so the open and the printed
 *   configuration name the same directory.
 * @invariants The order is --store, then MEMLENS_STORE, then the base file. The path holds the
 *   tilde expansion.
 */
export function cliStorePath(
	base: BaseConfig,
	flag: string | null,
	env: Record<string, string | undefined>,
): string {
	return expandTilde(
		storePath(flag, env.MEMLENS_STORE ?? null, base.store),
		env,
	);
}
// #endregion FUNC_cliStorePath

// #region FUNC_openRuntime
/**
 * @purpose Give one command one consistent runtime, so each command sees the same store rules.
 * @invariants A profile that the base file does not name uses the default profile values that
 *   `resolveConfig` gives, so no config state fails the open.
 */
export async function openRuntime(options: {
	storeFlag: string | null;
	profile?: string | null;
	env?: Record<string, string | undefined>;
}): Promise<Runtime> {
	const env = options.env ?? process.env;
	const base = loadCliBaseConfig(env);
	const profile = options.profile ?? base.defaultProfile;
	const config = resolveForProfile(base, profile);
	const path = cliStorePath(base, options.storeFlag, env);
	const store = new Store(path, config.language);
	const known = [...liveCounts(store).keys()];
	const scopes = visibleScopes(config.profile.scopes, known);
	debug("Runtime opened", {
		event: "open",
		path,
		profiles: Object.keys(base.profile).length,
	});
	return {
		base,
		config,
		path,
		store,
		scopes,
		close: async () => store.close(),
	};
}
// #endregion FUNC_openRuntime

// #region FUNC_resolveForProfile
/** Resolve the configuration for one profile name, without a patch and without a preset. */
export function resolveForProfile(
	base: BaseConfig,
	profile: string,
): ResolvedConfig {
	return resolveConfig(base, {}, { profile });
}
// #endregion FUNC_resolveForProfile

// #region FUNC_profileLists
/**
 * @purpose Tell a listed scope from a scope that needs a proposal.
 */
export function profileLists(runtime: Runtime, scope: ScopeKey): boolean {
	return listed(runtime.config.profile.scopes, scope);
}
// #endregion FUNC_profileLists

// #region FUNC_cliScopeResult
/** @purpose Resolve the scope of a directory from the rules and the automatic list. */
export function cliScopeResult(
	base: BaseConfig,
	cwd: string,
): ScopeContextResult {
	return resolveScopeContext(base.scope_default, cwd);
}
// #endregion FUNC_cliScopeResult

// #region FUNC_cliActiveScope
/** The active scope key of one directory. */
export function cliActiveScope(base: BaseConfig, cwd: string): ScopeKey {
	return cliScopeResult(base, cwd).key;
}
// #endregion FUNC_cliActiveScope
