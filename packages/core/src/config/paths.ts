/**
 * #region moduleContract
 * @modulecontract
 * @purpose Give the configuration and the data directories of the machine, so each frontend opens
 *   the same directories and no store opens under the working directory.
 * @scope
 *  - The native directories of the platform, the home directory, and the tilde expansion.
 *  - NOT: the pure rules over typed values and the reading of a layer.
 * @invariants
 *  - An absolute XDG root of the environment wins over the native root.
 *  - An unknown home directory raises an error, and no relative path leaves the tilde expansion.
 * @dependencies READS: the environment, the home directory of the operating system
 * @keywords config, path, native, xdg, home, tilde, platform
 * #endregion moduleContract
 */

import { homedir } from "node:os";
import { posix, win32 } from "node:path";
import { debuglog } from "node:util";
import type { Path } from "../domain/config-types.js";
import { MemlensError } from "../types/errors.js";

const debug = debuglog("memlens:config");

// #region FUNC_expandTilde
/**
 * @purpose Expand a leading `~/` or `~\` to the home directory, with the separator of the platform.
 * @invariants An unknown home directory raises an error, and no relative path leaves the call.
 */
export function expandTilde(
	path: Path,
	env: Record<string, string | undefined>,
	platform: NodeJS.Platform = process.platform,
): Path {
	const tilde = path === "~" || path.startsWith("~/") || path.startsWith("~\\");
	if (!tilde) return path;
	const home = homeDir(env, platform);
	const rest = path.slice(2);
	return path === "~" || rest.length === 0
		? home
		: pathRules(platform).join(home, rest);
}
// #endregion FUNC_expandTilde

// #region FUNC_nativeDirs
/**
 * @purpose Give the configuration and the data directory of the platform.
 * @invariants An absolute XDG root of the environment wins over the native root. The result holds
 *   absolute paths, so no store opens under the working directory.
 */
export function nativeDirs(
	env: Record<string, string | undefined>,
	platform: NodeJS.Platform = process.platform,
): { configDir: Path; dataDir: Path } {
	const roots = nativeRoots(env, platform);
	const tool = pathRules(platform);
	debug("Native roots resolved", {
		event: "dirs",
		platform,
		configRoot: roots.config,
		dataRoot: roots.data,
	});
	return {
		configDir: tool.join(roots.config, "memlens"),
		dataDir: tool.join(roots.data, "memlens"),
	};
}
// #endregion FUNC_nativeDirs

/** The root of each directory, before the name `memlens`. */
function nativeRoots(
	env: Record<string, string | undefined>,
	platform: NodeJS.Platform,
): { config: Path; data: Path } {
	const tool = pathRules(platform);
	const xdg = (value: string | undefined): Path | null =>
		value !== undefined && tool.isAbsolute(value) ? value : null;
	const home = (...segments: string[]): Path =>
		tool.join(homeDir(env, platform), ...segments);
	const xdgConfig = xdg(env.XDG_CONFIG_HOME);
	const xdgData = xdg(env.XDG_DATA_HOME);
	if (platform === "win32") {
		return {
			config: xdgConfig ?? xdg(env.APPDATA) ?? home("AppData", "Roaming"),
			data: xdgData ?? xdg(env.LOCALAPPDATA) ?? home("AppData", "Local"),
		};
	}
	if (platform === "darwin") {
		const support = home("Library", "Application Support");
		return { config: xdgConfig ?? support, data: xdgData ?? support };
	}
	return {
		config: xdgConfig ?? home(".config"),
		data: xdgData ?? home(".local", "share"),
	};
}

/**
 * The home directory. A relative value is ignored. Windows reads `USERPROFILE` first, because a
 * shell sets `HOME` to a POSIX path.
 */
function homeDir(
	env: Record<string, string | undefined>,
	platform: NodeJS.Platform,
): Path {
	const tool = pathRules(platform);
	const named =
		(platform === "win32"
			? env.USERPROFILE || env.HOME
			: env.HOME || env.USERPROFILE) || null;
	const home = named !== null && tool.isAbsolute(named) ? named : homedir();
	if (home.length === 0) {
		throw new MemlensError(
			"Data",
			"The home directory is unknown, so memlens has no path for its files.",
		);
	}
	return home;
}

/** The path rules of one platform, so a branch of another system runs in a test on any host. */
function pathRules(platform: NodeJS.Platform): typeof posix {
	return platform === "win32" ? win32 : posix;
}
