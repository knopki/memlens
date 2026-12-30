/**
 * #region moduleContract
 * @purpose Check the manifest, the patch file, the locales, the language bar, and the icon that the
 *   harness loads.
 * @invariants Each peer dependency has a development mirror. Both entry points exist after the build.
 * @invariants The harness supplies every peer except zod at run time, so each of them is optional.
 * @invariants The patch holds the host entry id. The manifest exports the host and the preset paths.
 * @invariants The language list comes from @memlens/ui. The locale directory and the README bar hold
 * one entry per language of that list, and no other entry.
 * #endregion moduleContract
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { LANGS } from "@memlens/ui";
import { satisfies } from "semver";
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";

// The manifest is the contract with the harness. These tests fail on the faults
// that make a plugin load with no error and no effect.

interface ExportTarget {
	types?: string;
	default?: string;
}

interface Manifest {
	name: string;
	main?: string;
	types?: string;
	files?: string[];
	exports?: Record<string, string | ExportTarget>;
	dependencies?: Record<string, string>;
	devDependencies?: Record<string, string>;
	peerDependencies?: Record<string, string>;
	peerDependenciesMeta?: Record<string, { optional?: boolean }>;
	engines?: { node?: string; dsh?: string };
	dsh?: { manifestVersion?: number; bundle?: { patch?: string } };
}

interface PatchRow {
	id?: string;
	name?: string;
}

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

const manifest = JSON.parse(
	readFileSync(join(root, "package.json"), "utf8"),
) as Manifest;

/** The corridor of each DeepSeek Harness line that this plugin supports. */
const DSH_CORRIDOR =
	">=0.3.0-alpha.1 <0.4.2-0 || >=0.4.0-0 <0.4.2-0 || >=0.4.1-0 <0.4.2-0";

/** The service packages that the host entry imports at run time. */
const DSH_PEERS: Record<string, string> = {
	"@deepseek-ai/dsh-agent": DSH_CORRIDOR,
	"@deepseek-ai/dsh-llm": DSH_CORRIDOR,
	"@deepseek-ai/dsh-scope": DSH_CORRIDOR,
	"@deepseek-ai/dsh-session": DSH_CORRIDOR,
	"@deepseek-ai/dsh-system-prompt": DSH_CORRIDOR,
	"@deepseek-ai/dsh-tools": DSH_CORRIDOR,
	"@deepseek-ai/dsh-typert-protocol": DSH_CORRIDOR,
	"@deepseek-ai/dsh-typert-registry": DSH_CORRIDOR,
};

/** Read one export target as an object with the type and the default paths. */
function exportTarget(key: string): ExportTarget {
	const target = manifest.exports?.[key];
	expect(typeof target).toBe("object");
	return target as ExportTarget;
}

/** Read the rows that the patch file inserts. */
function patchRows(): PatchRow[] {
	const patch = parseYaml(
		readFileSync(join(root, "cordis.patch.yml"), "utf8"),
	) as Array<{
		insert?: PatchRow[];
	}>;
	return patch.flatMap((layer) => layer.insert ?? []);
}

describe("plugin manifest", () => {
	it("declares manifest version 1 and the bundle patch file", () => {
		expect(manifest.dsh?.manifestVersion).toBe(1);
		expect(manifest.dsh?.bundle?.patch).toBe("./cordis.patch.yml");
	});

	it("points main to the host entry that the build writes", () => {
		expect(manifest.main).toBe("lib/index.js");
		expect(manifest.types).toBe("lib/index.d.ts");
		// The test script runs the build first, so a missing file is a real fault.
		expect(existsSync(join(root, "lib/index.js"))).toBe(true);
		expect(existsSync(join(root, "lib/index.d.ts"))).toBe(true);
	});

	it("exports the host entry with a type path and a default path", () => {
		expect(exportTarget(".")).toEqual({
			types: "./lib/index.d.ts",
			default: "./lib/index.js",
		});
	});

	it("exports the preset entry with a type path and a default path", () => {
		expect(exportTarget("./preset")).toEqual({
			types: "./lib/preset.d.ts",
			default: "./lib/preset.js",
		});
		expect(existsSync(join(root, "lib/preset.js"))).toBe(true);
		expect(existsSync(join(root, "lib/preset.d.ts"))).toBe(true);
	});

	it("exports the locale files and the icon", () => {
		expect(manifest.exports?.["./locale/*.json"]).toBeDefined();
		expect(manifest.exports?.["./icon"]).toBeDefined();
	});

	it("ships the entries, the patch, the locales, and the icon", () => {
		for (const item of [
			"lib",
			"cordis.patch.yml",
			"locale/*.json",
			"icon.svg",
		]) {
			expect(manifest.files).toContain(item);
		}
	});

	it("gives display metadata in each language of the console", () => {
		for (const language of LANGS) {
			const data = JSON.parse(
				readFileSync(join(root, "locale", `${language}.json`), "utf8"),
			) as {
				meta?: { title?: string; description?: string };
			};
			expect(data.meta?.title).toBeTruthy();
			expect(data.meta?.description).toBeTruthy();
		}
	});

	it("ships one locale file per console language, and no other file", () => {
		expect(readdirSync(join(root, "locale")).sort()).toEqual(
			[...LANGS].map((code) => `${code}.json`).sort(),
		);
	});

	it("links each console language in the README bar", () => {
		const document = readFileSync(join(root, "README.md"), "utf8");
		const linked = [...document.matchAll(/\(README\.([a-z]+)\.md\)/g)].map(
			(match) => match[1] ?? "",
		);
		// The English file names its own language with no link.
		expect([...new Set(linked)].sort()).toEqual(
			[...LANGS].filter((code) => code !== "en").sort(),
		);
	});

	it("keeps the icon below 256 KiB", () => {
		expect(statSync(join(root, "icon.svg")).size).toBeLessThan(256 * 1024);
	});

	it("inserts one host row that names this package", () => {
		const rows = patchRows();

		expect(rows).toHaveLength(1);
		expect(rows[0]?.id).toBe("memlens");
		expect(rows[0]?.name).toBe(manifest.name);
	});

	it("bundles the workspace library, the console, and the schema package", () => {
		expect(manifest.dependencies ?? {}).toEqual({});
		expect(manifest.devDependencies?.["@memlens/core"]).toBe("workspace:*");
		expect(manifest.devDependencies?.["@memlens/ui"]).toBe("workspace:*");
		expect(manifest.devDependencies?.["@deepseek-ai/schemastery"]).toBe(
			"^3.21.1-alpha.1",
		);
	});

	it("mirrors each host peer in the development dependencies", () => {
		expect(manifest.peerDependencies?.["@deepseek-ai/cordis"]).toBe(
			">=4.2.0-alpha.4 <4.4.0-0 || >=4.2.2-0 <4.4.0-0 || >=4.3.1-0 <4.4.0-0",
		);
		expect(manifest.devDependencies?.["@deepseek-ai/cordis"]).toBe(
			"4.3.1-alpha.1",
		);
		expect(manifest.peerDependencies?.["@deepseek-ai/schemastery"]).toBe(
			">=3.20.0-alpha.4 <3.22.0-0 || >=3.20.2-0 <3.22.0-0 || >=3.21.1-0 <3.22.0-0",
		);
		expect(manifest.peerDependencies?.zod).toBe("^4.6.6");
		expect(manifest.devDependencies?.zod).toBe("4.6.6");

		for (const [name, range] of Object.entries(DSH_PEERS)) {
			expect(manifest.peerDependencies?.[name]).toBe(range);
			expect(manifest.devDependencies?.[name]).toBe("0.4.1-alpha.1");
		}
	});

	it("accepts the pinned prerelease of each host peer range", () => {
		// A range holds a prerelease only through a comparator on the same tuple.
		// The pinned host versions are 4.3.1-alpha.1, 3.21.1-alpha.1, and
		// 0.4.1-alpha.1, so each range must hold them.
		expect(
			satisfies(
				"4.3.1-alpha.1",
				manifest.peerDependencies?.["@deepseek-ai/cordis"] ?? "",
			),
		).toBe(true);
		expect(
			satisfies(
				"3.21.1-alpha.1",
				manifest.peerDependencies?.["@deepseek-ai/schemastery"] ?? "",
			),
		).toBe(true);
		for (const [name, range] of Object.entries(DSH_PEERS)) {
			expect(satisfies("0.4.1-alpha.1", range), name).toBe(true);
		}
	});

	it("marks every peer except zod as optional", () => {
		for (const name of Object.keys(manifest.peerDependencies ?? {})) {
			if (name === "zod") continue;
			expect(manifest.peerDependenciesMeta?.[name]?.optional, name).toBe(true);
		}
		expect(manifest.peerDependenciesMeta?.zod).toBe(undefined);
	});

	it("keeps the loader as a development dependency only", () => {
		expect(
			manifest.devDependencies?.["@deepseek-ai/cordis-plugin-loader"],
		).toBe("^1.3.1-alpha.1");
		expect(
			manifest.peerDependencies?.["@deepseek-ai/cordis-plugin-loader"],
		).toBe(undefined);
	});

	it("accepts the DeepSeek Harness 0.3 and 0.4 lines", () => {
		expect(manifest.engines?.dsh).toBe(DSH_CORRIDOR);
		expect(satisfies("0.4.1-alpha.1", manifest.engines?.dsh ?? "")).toBe(true);
		expect(satisfies("0.3.0-rc.4", manifest.engines?.dsh ?? "")).toBe(true);
		expect(satisfies("0.4.2-0", manifest.engines?.dsh ?? "")).toBe(false);
		expect(manifest.engines?.node).toBeTruthy();
	});
});
