/**
 * #region moduleContract
 * @modulecontract
 * @purpose Show the resolved configuration of this machine, so a user sees each value that the
 *   commands use.
 * @scope
 *  - The command config show, the base layer, and the built-in defaults.
 *  - NOT: the plugin patch, the preset, and the store.
 * @invariants The command opens no store.
 * @invariants The answer holds every key of the resolved configuration, and a dotted path names no
 *   single key.
 * @invariants The store path is the directory that a command opens, with no flag and no patch.
 * #endregion moduleContract
 */

import { debuglog } from "node:util";
import type { Command } from "commander";
import { stringify as stringifyToml } from "smol-toml";
import {
	type CommandIo,
	command,
	JSON_FLAG,
	type Run,
	reply,
} from "./commands.js";
import {
	cliStorePath,
	loadCliBaseConfig,
	resolveForProfile,
} from "./runtime.js";

const debug = debuglog("memlens:commands");

// #region FUNC_commands
/**
 * @purpose Declare the signature and the flags of the command once, so the help comes from the
 *   same place as the parse.
 */
export function commands(run: Run): Command[] {
	return [
		command(
			"config",
			"Show the resolved configuration of this machine.",
		).addCommand(
			command("show", "Print each value that the commands use.")
				.option(
					"--profile <name>",
					"The profile of the configuration. The default profile applies without the flag.",
				)
				.addOption(JSON_FLAG)
				.action((options) => reply(run, configCommand(options, run.io))),
		),
	];
}
// #endregion FUNC_commands

// #region FUNC_configCommand
/**
 * @purpose Print the resolved configuration, so a user reads the result of the layers without the
 *   merge order in mind.
 */
export function configCommand(
	input: { profile?: string; json?: boolean },
	io: CommandIo,
): string {
	const base = loadCliBaseConfig(io.env);
	const profile = input.profile ?? base.defaultProfile;
	const resolved = resolveForProfile(base, profile);
	const config = {
		...resolved,
		store: { ...resolved.store, path: cliStorePath(base, null, io.env) },
	};
	const plain = JSON.parse(JSON.stringify(config)) as Record<string, unknown>;
	debug("Config shown", { event: "config", profile, json: input.json });
	return input.json
		? JSON.stringify(plain, null, 2)
		: stringifyToml(plain as Parameters<typeof stringifyToml>[0]);
}
// #endregion FUNC_configCommand
