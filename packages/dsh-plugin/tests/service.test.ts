/**
 * #region moduleContract
 * @purpose Check preset isolation and store ownership through actual Cordis plugins.
 * @scope The host service and the agent creation event.
 * @invariants Tests use temporary XDG directories and make no model call.
 * #endregion moduleContract
 */

import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Context, Service } from "@deepseek-ai/cordis";
import { type Agent, agentEvents } from "@deepseek-ai/dsh-agent";
import { createScope, scopeOf } from "@deepseek-ai/dsh-scope";
import PersistedSessionDataService from "@deepseek-ai/dsh-session-data-persisted";
import SessionProjectionRegistry from "@deepseek-ai/dsh-session-projection";
import SessionStore from "@deepseek-ai/dsh-session-store";
import {
	renderContextSections,
	SystemPrompt,
} from "@deepseek-ai/dsh-system-prompt";
import * as NativeToolRegistry from "@deepseek-ai/dsh-tool-registry-native";
import { ToolsService } from "@deepseek-ai/dsh-tools";
import { liveCounts, Store } from "@memlens/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as host from "../src/index.js";
import * as preset from "../src/preset.js";

const roots: Context[] = [];

/** The temporary directories of the running case. */
const directories: string[] = [];

let nextSession = 0;

afterEach(async () => {
	for (const root of roots.splice(0)) await root.fiber.dispose();
	for (const directory of directories.splice(0))
		rmSync(directory, { recursive: true, force: true });
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
	vi.useRealTimers();
});

// #region CLASS_WorkerLlm
/** @purpose Supply the LLM service name without a model call. */
class WorkerLlm extends Service {
	constructor(ctx: Context) {
		super(ctx, "llm");
	}
}
// #endregion CLASS_WorkerLlm

// #region FUNC_composition
/** @purpose Start the real host plugin under temporary configuration roots. */
async function composition(
	baseText?: string,
	store?: string,
	patch: Record<string, unknown> = {},
) {
	const directory = mkdtempSync(join(tmpdir(), "memlens-plugin-service-"));
	directories.push(directory);
	if (baseText !== undefined) {
		mkdirSync(join(directory, "memlens"));
		writeFileSync(join(directory, "memlens", "config.toml"), baseText);
	}
	vi.stubEnv("XDG_CONFIG_HOME", directory);
	vi.stubEnv("XDG_DATA_HOME", directory);
	vi.stubEnv("MEMLENS_STORE", store);
	const root = new Context();
	roots.push(root);
	await root.plugin(SessionStore);
	await root.plugin(PersistedSessionDataService);
	await root.plugin(SessionProjectionRegistry);
	await root.plugin(SystemPrompt, {});
	await root.plugin(ToolsService, {});
	await root.plugin(NativeToolRegistry);
	await root.plugin(WorkerLlm);
	const hostFiber = root.plugin(host, patch);
	await hostFiber;
	return { root, directory, hostFiber };
}
// #endregion FUNC_composition

// #region FUNC_blockedStore
/**
 * @purpose Block one store directory, so the open of the store fails and no store exists.
 * @invariants The blocker is one file, so the parent of the store path is not a directory.
 */
function blockedStore(): { path: string; free: () => void } {
	const directory = mkdtempSync(join(tmpdir(), "memlens-blocked-"));
	directories.push(directory);
	const blocker = join(directory, "blocker");
	writeFileSync(blocker, "not a directory");
	return { path: join(blocker, "store"), free: () => rmSync(blocker) };
}
// #endregion FUNC_blockedStore

// #region FUNC_subject
/** @purpose Create an agent subject with a real scoped context and a controlled route. */
function subject(root: Context, parent?: object): Agent {
	const agent = {} as Agent;
	const scope = createScope(root, agent, parent ? { parent } : undefined);
	Object.assign(agent, {
		id: `session-${nextSession++}`,
		ctx: scope.ctx,
		session: {
			header: { cwd: tmpdir() },
			deriveMessages: () => [],
		},
		model: { current: () => ({ provider: "test", model: "large" }) },
	});
	return agent;
}
// #endregion FUNC_subject

describe("Memlens host service", () => {
	it("resolves preset settings without opening a second store", async () => {
		const { root } = await composition();
		const firstKey = {};
		const first = createScope(root, firstKey);
		const secondKey = {};
		const second = createScope(root, secondKey);
		await first.ctx.plugin(preset, { profile: "default", budget: { here: 7 } });
		await second.ctx.plugin(preset, {
			profile: "default",
			budget: { here: 13 },
		});
		const a = subject(root, firstKey);
		const b = subject(root, secondKey);
		await agentEvents(root, a).serial("agent/created", { source: "startup" });
		await agentEvents(root, b).serial("agent/created", { source: "startup" });
		expect(root.memlens.forAgent(a).config.budget.here).toBe(7);
		expect(root.memlens.forAgent(b).config.budget.here).toBe(13);
		expect(root.memlens.forAgent(a).store).toBe(root.memlens.forAgent(b).store);
		expect(root.memlens.forAgent(a)).toBe(root.memlens.forAgent(a));
	});

	it("removes preset settings when their owning plugin ends", async () => {
		const { root } = await composition();
		const key = {};
		const scope = createScope(root, key);
		const settings = scope.ctx.plugin(preset, {
			profile: "default",
			budget: { here: 7 },
		});
		await settings;
		expect(root.memlens.forAgent(subject(root, key)).config.budget.here).toBe(
			7,
		);
		await settings.dispose();
		expect(root.memlens.forAgent(subject(root, key)).config.budget.here).toBe(
			20,
		);
	});

	it("restores a live agent after the host restarts", async () => {
		const { root, hostFiber } = await composition();
		const key = {};
		const scope = createScope(root, key);
		await scope.ctx.plugin(preset, { profile: "default", budget: { here: 7 } });
		const agent = subject(root, key);
		root.provide("agents", { list: () => [agent] } as Context["agents"]);
		await agentEvents(root, agent).serial("agent/created", {
			source: "startup",
		});
		const agentKey = scopeOf(agent.ctx);
		if (!agentKey) throw new Error("The agent scope is absent.");
		const oldTool = root.tools.get("memory_note", agentKey);
		expect(oldTool).toBeDefined();
		await hostFiber.dispose();
		expect(root.tools.get("memory_note", agentKey)).toBeUndefined();
		const nextHost = root.plugin(host, {});
		await nextHost;
		await vi.waitFor(() => {
			expect(root.memlens.forAgent(agent).config.budget.here).toBe(7);
			expect(root.tools.get("memory_note", agentKey)).toBeDefined();
		});
		const tool = root.tools.get("memory_note", agentKey);
		expect(tool).not.toBe(oldTool);
		const result = await tool?.execute(
			{ body: "A note after restart." },
			{} as Parameters<NonNullable<typeof tool>["execute"]>[1],
		);
		expect(result).toMatchObject({ state: "live" });
		const find = root.tools.get("memory_find", agentKey);
		if (!find) throw new Error("The find tool is absent.");
		const found = await find.execute(
			{ query: "restart" },
			{} as Parameters<typeof find.execute>[1],
		);
		expect(found).toMatchObject({ hits: [{ body: "A note after restart." }] });
		const assembly = await root.systemPrompt.assemble({ scope: agentKey });
		expect(
			renderContextSections(assembly).map((section) => section.name),
		).toContain("memlens");
	});

	it("restores an off-mode child after its preset registers again", async () => {
		const { root, hostFiber } = await composition(
			`${BASE_TOML}\n[profile.off]\nscopes = ["**"]\nsubagents = "off"\n`,
		);
		const key = {};
		const scope = createScope(root, key);
		await scope.ctx.plugin(preset, { profile: "off" });
		const agent = subject(root, key);
		Object.assign(agent.session.header, { origin: "subagent" });
		root.provide("agents", { list: () => [agent] } as Context["agents"]);
		await agentEvents(root, agent).serial("agent/created", {
			source: "startup",
		});
		expect(root.tools.get("memory_find", scopeOf(agent.ctx))).toBeUndefined();
		await hostFiber.dispose();
		await root.plugin(host, {});
		expect(root.memlens.forAgent(agent).config.profile.subagents).toBe("off");
		expect(root.tools.get("memory_find", scopeOf(agent.ctx))).toBeUndefined();
	});

	it("removes agent memory effects on each host restart", async () => {
		const { root, hostFiber } = await composition();
		const agent = subject(root);
		root.provide("agents", { list: () => [agent] } as Context["agents"]);
		await agentEvents(root, agent).serial("agent/created", {
			source: "startup",
		});
		let fiber = hostFiber;
		for (let index = 0; index < 3; index += 1) {
			await fiber.dispose();
			expect(
				agent.ctx.fiber
					.getEffects()
					.filter((effect) => effect.label === "memlens.agent-memory"),
			).toHaveLength(0);
			fiber = root.plugin(host, {});
			await fiber;
			expect(
				agent.ctx.fiber
					.getEffects()
					.filter((effect) => effect.label === "memlens.agent-memory"),
			).toHaveLength(1);
		}
	});

	it("reports a child proposal only when the child ends", async () => {
		const { root, hostFiber } = await composition();
		const child = subject(root);
		Object.assign(child.session.header, {
			origin: "subagent",
			parentSession: "parent",
		});
		const inject = vi.fn();
		root.provide("agents", {
			list: () => [child],
			get: () => ({ inject }),
		} as unknown as Context["agents"]);
		await agentEvents(root, child).serial("agent/created", {
			source: "startup",
		});
		const tool = root.tools.get("memory_note", scopeOf(child.ctx));
		if (!tool) throw new Error("The note tool is absent.");
		expect(
			await tool.execute(
				{ body: "Child proposal." },
				{} as Parameters<typeof tool.execute>[1],
			),
		).toMatchObject({ proposed: true });
		await hostFiber.dispose();
		expect(inject).not.toHaveBeenCalled();
		await root.plugin(host, {});
		await child.ctx.fiber.dispose();
		expect(inject).toHaveBeenCalledTimes(1);
	});

	it("closes the store once when the host ends", async () => {
		const { root } = await composition();
		const store = root.memlens.store;
		const close = vi.spyOn(Store.prototype, "close");
		await root.fiber.dispose();
		expect(close).toHaveBeenCalledTimes(1);
		expect(() => store.rev()).toThrow(/closed/);
	});

	it("uses the base store path when the patch names an empty path", async () => {
		const { root, directory } = await composition(undefined, undefined, {
			store: { path: "" },
		});
		expect(root.memlens.path).toBe(join(directory, "memlens"));
		expect(root.memlens.storeState()).toEqual({ ready: true, error: null });
	});

	it("uses a workspace rule from the optional registry", async () => {
		const { root } = await composition(
			BASE_TOML.replace(
				"rules = []",
				'rules = [{ match = "workspace", id = "ws-a", key = "project:workspace" }]',
			),
		);
		root.provide("workspaceRegistry", {
			resolveByPath: async () => ({ id: "ws-a" }),
		} as unknown as Context["workspaceRegistry"]);
		const agent = subject(root);
		await agentEvents(root, agent).serial("agent/created", {
			source: "startup",
		});
		expect(root.memlens.forAgent(agent).scope).toBe("project:workspace");
	});

	it("uses the workspace title when no Git repository exists", async () => {
		const { root } = await composition();
		root.provide("workspaceRegistry", {
			resolveByPath: async () => ({ id: "ws-a", title: "Workspace-A" }),
		} as unknown as Context["workspaceRegistry"]);
		const agent = subject(root);
		await agentEvents(root, agent).serial("agent/created", {
			source: "startup",
		});
		expect(root.memlens.forAgent(agent).scope).toBe("project:Workspace-A");
	});

	it("resumes a session whose former directory is absent", async () => {
		const { root, directory } = await composition();
		root.provide("workspaceRegistry", {
			resolveByPath: async () => {
				throw new Error("ENOENT");
			},
		} as unknown as Context["workspaceRegistry"]);
		const agent = subject(root);
		Object.assign(agent, {
			session: {
				header: { cwd: join(directory, "missing") },
				deriveMessages: () => [],
			},
		});
		await agentEvents(root, agent).serial("agent/created", {
			source: "resume",
		});
		expect(root.memlens.forAgent(agent).scope).toBe("project:missing");
	});

	it("uses the configured default key when a session has no directory", async () => {
		const { root } = await composition();
		const agent = subject(root);
		Object.assign(agent, {
			session: { header: {}, deriveMessages: () => [] },
		});
		await agentEvents(root, agent).serial("agent/created", {
			source: "startup",
		});
		expect(root.memlens.forAgent(agent).scope).toBe("project:misc");
	});

	it("skips directory and model checks for an off-mode child", async () => {
		const { root } = await composition(
			BASE_TOML.replace(
				'scopes = ["**"]',
				'scopes = ["**"]\nsubagents = "off"',
			),
		);
		const lookup = vi.fn(async () => {
			throw new Error("No lookup expected");
		});
		root.provide("workspaceRegistry", {
			resolveByPath: lookup,
		} as unknown as Context["workspaceRegistry"]);
		const agent = subject(root);
		Object.assign(agent, {
			session: {
				header: { cwd: tmpdir(), origin: "subagent" },
				deriveMessages: () => [],
			},
		});
		await agentEvents(root, agent).serial("agent/created", {
			source: "startup",
		});
		expect(lookup).not.toHaveBeenCalled();
	});
});

describe("Memlens store that does not open", () => {
	it("keeps the host and the live agent, then opens the store on retry", async () => {
		const probe = blockedStore();
		const { root } = await composition(undefined, probe.path);
		expect(root.memlens.storeState().ready).toBe(false);
		expect(root.memlens.storeState().error).toMatch(/not a directory|ENOTDIR/);
		expect(() => root.memlens.store).toThrow(/not open/);
		const agent = subject(root);
		root.provide("agents", { list: () => [agent] } as Context["agents"]);
		await agentEvents(root, agent).serial("agent/created", {
			source: "startup",
		});
		const key = scopeOf(agent.ctx);
		if (!key) throw new Error("The agent scope is absent.");
		const before = root.tools.get("memory_note", key);
		if (!before) throw new Error("The note tool of the agent is absent.");
		await expect(
			before.execute(
				{ body: "A note with no store." },
				{} as Parameters<typeof before.execute>[1],
			),
		).rejects.toThrow(/not open/);
		probe.free();
		root.memlens.retry();
		expect(root.memlens.storeState()).toEqual({ ready: true, error: null });
		await vi.waitFor(() => {
			expect(root.tools.get("memory_note", key)).not.toBe(before);
		});
		const after = root.tools.get("memory_note", key);
		if (!after)
			throw new Error("The note tool of the recovered agent is absent.");
		const result = await after.execute(
			{ body: "A note after the open." },
			{} as Parameters<typeof after.execute>[1],
		);
		expect(result).toMatchObject({ state: "live" });
	});
});

describe("Memlens configuration that no read can take", () => {
	it("opens the default store at the start, then applies a repaired file", async () => {
		const directory = mkdtempSync(join(tmpdir(), "memlens-plugin-broken-"));
		directories.push(directory);
		const { root, configPath } = await startHost(directory, "not a config [");
		expect(root.memlens.storeState().ready).toBe(true);
		expect(root.memlens.storeState().error).toMatch(/config|TOML|parse|table/i);
		expect(root.memlens.path).toBe(join(directory, "data", "memlens"));
		expect(root.memlens.store.rev()).toBe("");
		expect(root.memlens.profiles().length).toBeGreaterThan(0);
		const store = join(directory, "named");
		writeFileSync(configPath, baseWithScope(store));
		root.memlens.reloadBase();
		expect(root.memlens.storeState()).toEqual({ ready: true, error: null });
		expect(root.memlens.path).toBe(store);
		expect(existsSync(join(store, "memlens.db"))).toBe(true);
	});

	it("opens the default store when the path holds a directory", async () => {
		const directory = mkdtempSync(join(tmpdir(), "memlens-plugin-eisdir-"));
		directories.push(directory);
		const { root, configPath } = await startHost(directory, "directory");
		expect(root.memlens.storeState().ready).toBe(true);
		expect(root.memlens.storeState().error).toMatch(/EISDIR|directory/);
		expect(root.memlens.store.rev()).toBe("");
		rmSync(configPath, { recursive: true, force: true });
		writeFileSync(configPath, BASE_TOML);
		root.memlens.reloadBase();
		expect(root.memlens.storeState()).toEqual({ ready: true, error: null });
	});

	it("reads the profile configuration of one surface at each read", async () => {
		const directory = mkdtempSync(join(tmpdir(), "memlens-plugin-profile-"));
		directories.push(directory);
		const { root, configPath } = await startHost(
			directory,
			`${BASE_TOML}[profile.default.budget]\nhere = 5\n`,
		);
		const memory = root.memlens.forProfile("default");
		expect(memory.config.budget.here).toBe(5);
		writeFileSync(
			configPath,
			`${BASE_TOML}[profile.default.budget]\nhere = 9\n`,
		);
		root.memlens.reloadBase();
		expect(memory.config.budget.here).toBe(9);
	});

	it("names the store that the host opened for a profile request", async () => {
		const directory = mkdtempSync(
			join(tmpdir(), "memlens-plugin-profile-store-"),
		);
		directories.push(directory);
		const store = join(directory, "env-store");
		const { root } = await composition(BASE_TOML, store);
		expect(root.memlens.path).toBe(store);
		expect(root.memlens.forProfile("default").config.store.path).toBe(store);
	});
});

/** A minimal base file with the hooks that the tests replace. */
const BASE_TOML = `[store]
idle = 300

[profile.default]
scopes = ["**"]

[scope_default]
rules = []
default = "project:misc"
`;

/** A base file that names the store path. */
function baseWithStore(store: string): string {
	return BASE_TOML.replace(
		"[store]\nidle = 300",
		`[store]\nidle = 300\npath = "${store}"`,
	);
}

function baseWithScope(store: string): string {
	return `${baseWithStore(store).replace("rules = []\n", "")}
[[scope_default.rules]]
match = "path"
glob = "**/alpha"
key = "project:real"
`;
}

/** A base file that names the store, the default profile, and a scope rule of one path. */
function baseWithProfileScope(store: string): string {
	return `defaultProfile = "work"\n${baseWithScope(store)}[profile.work]\nscopes = ["**"]\n`;
}

// #region FUNC_startHost
/**
 * @purpose Start the host under temporary configuration roots, with the base file of the test.
 * @param directory - The temporary root of the test.
 * @param config - The exact text of the base file, or "directory" for a directory at the path.
 */
async function startHost(directory: string, config: "directory" | string) {
	const configDir = join(directory, "config");
	const configPath = join(configDir, "memlens", "config.toml");
	mkdirSync(configDir, { recursive: true });
	mkdirSync(join(configDir, "memlens"), { recursive: true });
	if (config === "directory") mkdirSync(configPath);
	else writeFileSync(configPath, config);
	vi.stubEnv("XDG_CONFIG_HOME", configDir);
	vi.stubEnv("XDG_DATA_HOME", join(directory, "data"));
	vi.stubEnv("MEMLENS_STORE", undefined);
	const root = new Context();
	roots.push(root);
	await root.plugin(SessionStore);
	await root.plugin(PersistedSessionDataService);
	await root.plugin(SessionProjectionRegistry);
	await root.plugin(SystemPrompt, {});
	await root.plugin(ToolsService, {});
	await root.plugin(NativeToolRegistry);
	await root.plugin(WorkerLlm);
	const hostFiber = root.plugin(host, {});
	await hostFiber;
	return { root, configPath };
}
// #endregion FUNC_startHost

describe("Memlens store identity", () => {
	it("opens the default store while the config is broken, then returns to the named store", async () => {
		const directory = mkdtempSync(join(tmpdir(), "memlens-plugin-identity-"));
		directories.push(directory);
		const blocker = join(directory, "blocker");
		writeFileSync(blocker, "not a directory");
		const store = join(blocker, "store");
		const { root, configPath } = await startHost(
			directory,
			baseWithStore(store),
		);
		expect(root.memlens.storeState().ready).toBe(false);
		expect(root.memlens.storeState().error).toMatch(/not a directory|ENOTDIR/);
		expect(root.memlens.path).toBe(store);
		writeFileSync(configPath, "this is not a configuration [");
		root.memlens.reloadBase();
		expect(root.memlens.storeState().ready).toBe(true);
		expect(root.memlens.storeState().error).toMatch(/config|TOML|parse|table/i);
		expect(root.memlens.path).toBe(join(directory, "data", "memlens"));
		rmSync(configPath);
		root.memlens.reloadBase();
		expect(root.memlens.storeState()).toEqual({ ready: true, error: null });
		writeFileSync(configPath, baseWithStore(store));
		rmSync(blocker);
		root.memlens.reloadBase();
		expect(root.memlens.storeState()).toEqual({ ready: true, error: null });
		expect(root.memlens.path).toBe(store);
		expect(existsSync(join(store, "memlens.db"))).toBe(true);
	});

	it("keeps a newly read config when its store open fails", async () => {
		const directory = mkdtempSync(
			join(tmpdir(), "memlens-plugin-late-config-"),
		);
		directories.push(directory);
		const { root, configPath } = await startHost(directory, "directory");
		expect(root.memlens.storeState().ready).toBe(true);
		const blocker = join(directory, "blocker");
		writeFileSync(blocker, "not a directory");
		const store = join(blocker, "store");
		rmSync(configPath, { recursive: true, force: true });
		writeFileSync(configPath, baseWithStore(store));
		root.memlens.reloadBase();
		expect(root.memlens.storeState().ready).toBe(false);
		expect(root.memlens.storeState().error).toMatch(/not a directory|ENOTDIR/);
		rmSync(blocker);
		root.memlens.reloadBase();
		expect(root.memlens.storeState()).toEqual({ ready: true, error: null });
		expect(root.memlens.path).toBe(store);
	});

	it("takes the scope of an agent from the real config after a malformed start", async () => {
		const directory = mkdtempSync(join(tmpdir(), "memlens-plugin-malformed-"));
		directories.push(directory);
		const store = join(directory, "store");
		const cwd = join(directory, "alpha");
		mkdirSync(cwd, { recursive: true });
		const { root, configPath } = await startHost(directory, "not a config [");
		expect(root.memlens.storeState().ready).toBe(true);
		const agent = subject(root);
		Object.assign(agent.session.header, { cwd });
		root.provide("agents", { list: () => [agent] } as Context["agents"]);
		await agentEvents(root, agent).serial("agent/created", {
			source: "startup",
		});
		expect(root.memlens.forAgent(agent).scope).not.toBe("project:real");
		writeFileSync(configPath, baseWithProfileScope(store));
		root.memlens.reloadBase();
		expect(root.memlens.storeState()).toEqual({ ready: true, error: null });
		expect(root.memlens.forAgent(agent).config.defaultProfile).toBe("work");
		expect(root.memlens.forAgent(agent).scope).toBe("project:real");
	});

	it("resolves the scope of a live agent from the real config after the fallback", async () => {
		const directory = mkdtempSync(join(tmpdir(), "memlens-plugin-scope-"));
		directories.push(directory);
		const store = join(directory, "store");
		const cwd = join(directory, "alpha");
		mkdirSync(cwd, { recursive: true });
		const { root, configPath } = await startHost(directory, "directory");
		expect(root.memlens.storeState().ready).toBe(true);
		const agent = subject(root);
		Object.assign(agent.session.header, { cwd });
		root.provide("agents", { list: () => [agent] } as Context["agents"]);
		await agentEvents(root, agent).serial("agent/created", {
			source: "startup",
		});
		expect(root.memlens.forAgent(agent).scope).not.toBe("project:real");
		rmSync(configPath, { recursive: true, force: true });
		writeFileSync(configPath, baseWithScope(store));
		root.memlens.reloadBase();
		expect(root.memlens.storeState().ready).toBe(true);
		expect(root.memlens.forAgent(agent).scope).toBe("project:real");
		const key = scopeOf(agent.ctx);
		if (!key) throw new Error("The agent scope is absent.");
		const before = root.tools.get("memory_note", key);
		if (!before)
			throw new Error("The note tool of the offline agent is absent.");
		await vi.waitFor(() => {
			expect(root.tools.get("memory_note", key)).not.toBe(before);
		});
		const tool = root.tools.get("memory_note", key);
		if (!tool)
			throw new Error("The note tool of the recovered agent is absent.");
		const result = await tool.execute(
			{ body: "A note of the real scope." },
			{} as Parameters<typeof tool.execute>[1],
		);
		expect(result).toMatchObject({ state: "live" });
		expect([...liveCounts(root.memlens.store).keys()]).toContain(
			"project:real",
		);
	});
});
