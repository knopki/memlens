/**
 * #region moduleContract
 * @purpose Give each gate script one file walk, so the ignored directories stay in one list.
 * @scope
 *  - The recursive walk of one root: a directory, a file, or a missing path.
 *  - The directories that hold no source: the dependency store and the build output.
 *  - NOT: the file filter of one gate. The caller gives the filter as `accept`.
 * @invariants
 *  - A directory in IGNORED yields no file, and the walk skips its subtree.
 *  - A root that does not exist yields no file, and no error.
 *  - A root that is a file yields one path when `accept` matches it.
 *  - A symbolic link to a directory yields no file, so the walk cannot loop.
 * #endregion moduleContract
 */

import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { debuglog } from "node:util";

const debug = debuglog("memlens:files");

/** The directory names that hold the dependency store or the build output. */
export const IGNORED = new Set([
	"node_modules",
	"dist",
	"lib",
	"build",
	"coverage",
]);

/**
 * Collect each file below one root that the filter accepts.
 * @param root The path to walk. It may be a file, or a path that does not exist.
 * @param accept The filter of one gate. It takes one path and gives a boolean.
 * @returns The paths that the filter accepts.
 */
export function listFiles(root, accept) {
	const files = [];

	if (!existsSync(root)) {
		debug("skip a missing root", { root });
		return files;
	}

	if (!statSync(root).isDirectory()) {
		if (accept(root)) {
			files.push(root);
		}

		return files;
	}

	debug("walk a root", { root });
	collect(root, accept, files);
	debug("collected the files", { root, count: files.length });

	return files;
}

/** Walk one directory and push each accepted file into the list. */
function collect(dir, accept, files) {
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const path = join(dir, entry.name);

		if (!entry.isDirectory()) {
			if (accept(path)) {
				files.push(path);
			}

			continue;
		}

		if (IGNORED.has(entry.name)) {
			debug("skip an ignored directory", { path });
			continue;
		}

		collect(path, accept, files);
	}
}
