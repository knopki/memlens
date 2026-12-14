/**
 * #region moduleContract
 * @modulecontract
 * @purpose Prove the memory context holds one snapshot for each agent and refreshes it only at
 * the accepted triggers.
 * @scope The real Cordis context, the real system-prompt service, the real store, the restore from
 * the session history, the compaction trigger, and the subagent mode.
 * @invariants The fixtures write rows through the core write path.
 * @invariants The fake session supplies the derived history only. The harness owns the real log.
 * @invariants The redaction test uses the real session log, so it shows what the derived history
 * keeps after a store redaction.
 * @dependencies USES API: @deepseek-ai/cordis, @deepseek-ai/dsh-llm, @deepseek-ai/dsh-session
 * @deepseek-ai/dsh-scope, @deepseek-ai/dsh-session-data-persisted,
 * @deepseek-ai/dsh-session-projection, @deepseek-ai/dsh-session-store, @deepseek-ai/dsh-system-prompt,
 * @memlens/core, ../src/memory-context.ts, ../src/service.ts
 * #endregion moduleContract
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Context } from "@deepseek-ai/cordis";
import type { Agent } from "@deepseek-ai/dsh-agent";
import { createUserMessage, type UserMessage } from "@deepseek-ai/dsh-llm";
import {
	bindScopeParent,
	createScope,
	type ScopeKey as RegistrationScope,
} from "@deepseek-ai/dsh-scope";
import type { SessionEvent, SessionId } from "@deepseek-ai/dsh-session";
import PersistedSessionDataService from "@deepseek-ai/dsh-session-data-persisted";
import SessionProjectionRegistry from "@deepseek-ai/dsh-session-projection";
import SessionStore, { Session } from "@deepseek-ai/dsh-session-store";
import {
	renderContextSections,
	SystemPrompt,
} from "@deepseek-ai/dsh-system-prompt";
import { note, redact, type Store } from "@memlens/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerMemoryContext } from "../src/memory-context.js";
import { Memlens } from "../src/service.js";

const BASE_CONFIG = `language = "en"
defaultProfile = "a"

[profile.a]
scopes = ["**"]

[profile.a.budget]
here = 20
directions = 10

[profile.child]
scopes = ["**"]
subagents = "off"

[profile.child.budget]
here = 20
directions = 10

[store]
idle = 300

[compaction]
provider = "deepseek"
model = "deepseek-chat"

[scope_default]
default = "user:notes"

[[scope_default.rules]]
match = "path"
glob = "**/alpha"
key = "project:alpha"

[[scope_default.rules]]
match = "path"
glob = "**/beta"
key = "project:beta"
`;

const savedEnv = { ...process.env };

let rootDir: string;

let cwdAlpha: string;

let cwdBeta: string;

beforeEach(() => {
	rootDir = mkdtempSync(join(tmpdir(), "memlens-context-"));
	cwdAlpha = join(rootDir, "alpha");
	cwdBeta = join(rootDir, "beta");
	mkdirSync(cwdAlpha, { recursive: true });
	mkdirSync(cwdBeta, { recursive: true });
	const configDir = join(rootDir, "config");
	mkdirSync(join(configDir, "memlens"), { recursive: true });
	writeFileSync(join(configDir, "memlens", "config.toml"), BASE_CONFIG);
	process.env.XDG_CONFIG_HOME = configDir;
	process.env.XDG_DATA_HOME = join(rootDir, "data");
	process.env.HOME = rootDir;
	delete process.env.MEMLENS_STORE;
});

afterEach(() => {
	process.env = { ...savedEnv };
	rmSync(rootDir, { recursive: true, force: true });
});

/** A harness root with the real prompt service and the real host service. */
interface Harness {
	readonly root: Context;
	readonly host: Memlens;
}

async function newHarness(
	includeRuntimeContext = true,
	store?: string,
): Promise<Harness> {
	if (store === undefined) delete process.env.MEMLENS_STORE;
	else process.env.MEMLENS_STORE = store;
	const root = new Context();
	await root.plugin(SessionStore);
	await root.plugin(PersistedSessionDataService);
	await root.plugin(SessionProjectionRegistry);
	await root.plugin(SystemPrompt, { includeRuntimeContext });
	const host = new Memlens(root, {});
	return { root, host };
}

/** One agent with its scope key. */
interface Mounted {
	readonly agent: Agent;
	readonly key: RegistrationScope;
}

function mount(
	harness: Harness,
	options: {
		readonly name: string;
		readonly cwd?: string;
		readonly profile?: string;
		readonly origin?: "subagent";
		readonly history?: readonly unknown[];
		readonly session?: Session;
	},
): Mounted {
	const presetKey: RegistrationScope = { name: `preset-${options.name}` };
	createScope(harness.root, presetKey).ctx.memlens.registerPreset({
		profile: options.profile ?? "a",
	});
	const key: RegistrationScope = { name: `agent-${options.name}` };
	const scope = createScope(harness.root, key);
	bindScopeParent(key, presetKey);
	const history = options.history ?? [];
	const header = {
		cwd: options.cwd ?? cwdAlpha,
		...(options.origin === undefined ? {} : { origin: options.origin }),
	};
	const session = options.session ?? {
		id: `session-${options.name}`,
		header,
		deriveMessages: () => history,
		readonlyView: () => ({
			header,
			inheritedEventCount: 0,
			seq: 0,
			snapshotEvents: () => [],
		}),
	};
	const agent = {
		id: session.id,
		ctx: scope.ctx,
		session,
		model: {
			current: () => ({ provider: "test", model: "route" }),
		},
	} as unknown as Agent;
	return { agent, key };
}

function register(harness: Harness, mounted: Mounted): void {
	registerMemoryContext(mounted.agent, harness.host.forAgent(mounted.agent));
}

async function sectionOf(
	harness: Harness,
	key: RegistrationScope,
): Promise<string | undefined> {
	const assembly = await harness.root.systemPrompt.assemble({ scope: key });
	return renderContextSections(assembly).find(
		(section) => section.name === "memlens",
	)?.text;
}

function fire(
	harness: Harness,
	agent: Agent,
	type: string,
	data: unknown,
): void {
	// The compaction event types come from a package that this plugin does not import.
	const emit = harness.root.emit as (name: string, ...args: unknown[]) => void;
	emit("session/event", agent.session, { type, data, seq: 0 });
}

function write(
	store: Store,
	scope: "project:alpha" | "project:beta",
	body: string,
): string {
	const result = note(store, {
		scope,
		kind: "note",
		body,
		session: "session-test",
		turn: "1",
		preset: "a",
	});
	if (!result.ok) throw new Error(`the note write failed: ${result.reason}`);
	return result.value.id;
}

function snapshotMessage(sections: readonly { name: string; text: string }[]) {
	return { source: { kind: "runtime-context", form: "snapshot", sections } };
}

// #region FUNC_realSession
/**
 * @purpose Build one real session log with the harness header of a live session.
 * @invariants The header carries the current format version, so the log validates as a live log.
 * @param cwd - The working directory of the session header.
 * @returns The real session, with an empty log.
 */
async function realSession(
	ctx: Context,
	cwd: string,
	seed?: readonly SessionEvent[],
): Promise<Session> {
	const data = await ctx.sessionData.create(
		"session-real" as SessionId,
		{ cwd },
		seed === undefined ? undefined : { seed },
	);
	return Session.fromData(data, { mode: "create" });
}
// #endregion FUNC_realSession

// #region FUNC_appendSnapshot
/**
 * @purpose Append one runtime context snapshot to a real session log.
 * @invariants The message carries the harness source, so the plugin finds its section.
 * @param session - The real session log.
 * @param text - The Memlens section text.
 */
function appendSnapshot(session: Session, text: string): void {
	// The harness declares this source in @deepseek-ai/dsh-agent-loop, which this
	// package does not import. The cast states the form that the harness writes.
	const source = {
		kind: "runtime-context",
		form: "snapshot",
		sections: [{ name: "memlens", text }],
	} as unknown as UserMessage["source"];
	session.append(
		"user/message",
		createUserMessage({
			content: [
				{
					type: "text",
					text: `<system-reminder>\n${text}\n</system-reminder>`,
				},
			],
			source,
		}) as never,
		{ surfaceOp: "append" },
	);
}
// #endregion FUNC_appendSnapshot

describe("memory context", () => {
	it("renders a fresh slice when the history holds no snapshot", async () => {
		const harness = await newHarness();
		const mounted = mount(harness, { name: "one" });
		write(harness.host.store, "project:alpha", "alpha fact");
		register(harness, mounted);

		const text = await sectionOf(harness, mounted.key);

		expect(text).toContain("<memory>");
		expect(text).toContain('scope="project:alpha"');
		expect(text).toContain("alpha fact");
		await harness.root.fiber.dispose();
	});

	it("restores the Memlens section of the last runtime context message", async () => {
		const harness = await newHarness();
		const mounted = mount(harness, {
			name: "restore",
			history: [
				snapshotMessage([
					{ name: "WORKING_DIRECTORY", text: "/work" },
					{ name: "memlens", text: "PRIOR SNAPSHOT" },
				]),
				{ source: { kind: "user" } },
			],
		});
		write(harness.host.store, "project:alpha", "alpha fact");
		register(harness, mounted);

		expect(await sectionOf(harness, mounted.key)).toBe("PRIOR SNAPSHOT");
		await harness.root.fiber.dispose();
	});

	it("keeps the exact text after a new process with the same history", async () => {
		const first = await newHarness();
		const firstMount = mount(first, { name: "restart" });
		write(first.host.store, "project:alpha", "alpha fact");
		register(first, firstMount);
		const text = await sectionOf(first, firstMount.key);
		expect(text).toBeDefined();
		await first.root.fiber.dispose();

		const second = await newHarness();
		const secondMount = mount(second, {
			name: "restart",
			history: [snapshotMessage([{ name: "memlens", text: text ?? "" }])],
		});
		register(second, secondMount);

		expect(await sectionOf(second, secondMount.key)).toBe(text);
		await second.root.fiber.dispose();
	});

	it("keeps one snapshot for each session", async () => {
		const harness = await newHarness();
		const alpha = mount(harness, {
			name: "alpha",
			history: [snapshotMessage([{ name: "memlens", text: "ALPHA TEXT" }])],
		});
		const beta = mount(harness, {
			name: "beta",
			cwd: cwdBeta,
			history: [snapshotMessage([{ name: "memlens", text: "BETA TEXT" }])],
		});
		register(harness, alpha);
		register(harness, beta);

		expect(await sectionOf(harness, alpha.key)).toBe("ALPHA TEXT");
		expect(await sectionOf(harness, beta.key)).toBe("BETA TEXT");
		await harness.root.fiber.dispose();
	});

	it("keeps the earlier snapshot text after a store redact of a note in it", async () => {
		const first = await newHarness();
		const session = await realSession(first.root, cwdAlpha);
		const firstMount = mount(first, { name: "redact", session });
		const id = write(first.host.store, "project:alpha", "canary alpha fact");
		register(first, firstMount);
		const text = await sectionOf(first, firstMount.key);
		expect(text).toContain("canary alpha fact");
		appendSnapshot(session, text ?? "");
		session.append(
			"user/message",
			createUserMessage({
				content: [{ type: "text", text: "do the work" }],
				source: { kind: "user" },
			}) as never,
			{ surfaceOp: "append" },
		);
		const seed = session.snapshotEvents();
		const cleared = redact(first.host.store, id, "Operator request.");
		expect(cleared.cleared).toBe(true);
		expect(cleared.body).toBe("");
		await first.root.fiber.dispose();

		const second = await newHarness();
		const restored = await realSession(second.root, cwdAlpha, seed);
		const secondMount = mount(second, { name: "redact", session: restored });
		register(second, secondMount);
		const after = await sectionOf(second, secondMount.key);

		expect(after).toBe(text);
		expect(after).toContain("canary alpha fact");
		await second.root.fiber.dispose();
	});

	it("keeps the text after a note write", async () => {
		const harness = await newHarness();
		const mounted = mount(harness, { name: "write" });
		write(harness.host.store, "project:alpha", "alpha fact");
		register(harness, mounted);
		const before = await sectionOf(harness, mounted.key);

		write(harness.host.store, "project:alpha", "later fact");

		expect(await sectionOf(harness, mounted.key)).toBe(before);
		expect(before).not.toContain("later fact");
		await harness.root.fiber.dispose();
	});

	it("keeps the snapshot on config reload and uses the new config after session compaction", async () => {
		const harness = await newHarness();
		const mounted = mount(harness, { name: "reload" });
		write(harness.host.store, "project:alpha", "alpha fact");
		write(harness.host.store, "project:alpha", "second fact");
		register(harness, mounted);
		const before = await sectionOf(harness, mounted.key);
		writeFileSync(
			join(rootDir, "config", "memlens", "config.toml"),
			BASE_CONFIG.replace("here = 20", "here = 1"),
		);
		harness.host.reloadBase();
		harness.host.updatePatch({ customPromptAppend: "new prompt" });

		expect(harness.host.forAgent(mounted.agent).config.budget.here).toBe(1);
		expect(await sectionOf(harness, mounted.key)).toBe(before);
		fire(harness, mounted.agent, "compaction/end", { compactionId: "c1" });
		const after = await sectionOf(harness, mounted.key);
		expect(after).not.toBe(before);
		expect(after).toContain("new prompt");
		await harness.root.fiber.dispose();
	});

	it("refreshes the text after a successful compaction only", async () => {
		const harness = await newHarness();
		const mounted = mount(harness, { name: "compact" });
		write(harness.host.store, "project:alpha", "alpha fact");
		register(harness, mounted);
		const before = await sectionOf(harness, mounted.key);
		write(harness.host.store, "project:alpha", "later fact");

		fire(harness, mounted.agent, "compaction/end", { error: "boom" });
		expect(await sectionOf(harness, mounted.key)).toBe(before);

		fire(harness, mounted.agent, "compaction/end", { compactionId: "c1" });
		const after = await sectionOf(harness, mounted.key);
		expect(after).not.toBe(before);
		expect(after).toContain("later fact");
		await harness.root.fiber.dispose();
	});

	it("keeps the text after a write with no compaction", async () => {
		const harness = await newHarness();
		const mounted = mount(harness, { name: "idle" });
		write(harness.host.store, "project:alpha", "alpha fact");
		register(harness, mounted);
		const before = await sectionOf(harness, mounted.key);
		write(harness.host.store, "project:alpha", "later fact");

		expect(await sectionOf(harness, mounted.key)).toBe(before);
		await harness.root.fiber.dispose();
	});

	it("gives an off subagent no context, and an off main agent a context", async () => {
		const harness = await newHarness();
		const child = mount(harness, {
			name: "child",
			profile: "child",
			origin: "subagent",
		});
		const main = mount(harness, { name: "main", profile: "child" });
		register(harness, child);
		register(harness, main);

		expect(await sectionOf(harness, child.key)).toBeUndefined();
		expect(await sectionOf(harness, main.key)).toContain("<memory>");
		await harness.root.fiber.dispose();
	});

	it("gives a propose subagent the scope catalog in the slice", async () => {
		const harness = await newHarness();
		const mounted = mount(harness, { name: "propose", origin: "subagent" });
		write(harness.host.store, "project:alpha", "alpha fact");
		write(harness.host.store, "project:beta", "beta fact");
		register(harness, mounted);

		const text = await sectionOf(harness, mounted.key);

		expect(text).toContain("[project:alpha]");
		expect(text).toContain("[project:beta]");
		await harness.root.fiber.dispose();
	});

	it("keeps the context when the harness disables optional runtime context", async () => {
		const harness = await newHarness(false);
		const mounted = mount(harness, { name: "required" });
		register(harness, mounted);

		expect(await sectionOf(harness, mounted.key)).toContain("<memory>");
		await harness.root.fiber.dispose();
	});

	it("renders the slice with no LLM service", async () => {
		const harness = await newHarness();
		const mounted = mount(harness, { name: "no-llm" });
		write(harness.host.store, "project:alpha", "alpha fact");

		expect(harness.root.get("llm")).toBeUndefined();
		register(harness, mounted);

		expect(await sectionOf(harness, mounted.key)).toContain("alpha fact");
		await harness.root.fiber.dispose();
	});

	it("removes the context with the agent context", async () => {
		const harness = await newHarness();
		const mounted = mount(harness, { name: "dispose" });
		register(harness, mounted);
		const handle = vi.spyOn(harness.host.store, "handle");

		await mounted.agent.ctx.fiber.dispose();
		handle.mockClear();

		expect(handle).not.toHaveBeenCalled();
		expect(await sectionOf(harness, mounted.key)).toBeUndefined();
		await harness.root.fiber.dispose();
	});
});

// #region FUNC_blocker
/**
 * @purpose Block one store path, so the open of the store fails and no store exists.
 * @invariants The blocker is one file, so the parent of the store path is not a directory.
 */
function blocker(): string {
	const path = join(rootDir, "blocker");
	writeFileSync(path, "not a directory");
	return join(path, "store");
}
// #endregion FUNC_blocker

describe("memory context of a store that does not open", () => {
	it("keeps the snapshot at compaction after store loss and refreshes after recovery", async () => {
		const harness = await newHarness();
		try {
			const mounted = mount(harness, { name: "store-loss" });
			write(harness.host.store, "project:alpha", "original fact");
			register(harness, mounted);
			const before = await sectionOf(harness, mounted.key);
			process.env.MEMLENS_STORE = blocker();
			harness.host.reloadBase();
			expect(harness.host.storeState().ready).toBe(false);

			expect(() =>
				fire(harness, mounted.agent, "compaction/end", {
					compactionId: "offline",
				}),
			).not.toThrow();
			expect(await sectionOf(harness, mounted.key)).toBe(before);

			delete process.env.MEMLENS_STORE;
			harness.host.reloadBase();
			write(harness.host.store, "project:alpha", "recovered fact");
			fire(harness, mounted.agent, "compaction/end", {
				compactionId: "online",
			});
			expect(await sectionOf(harness, mounted.key)).toContain("recovered fact");
		} finally {
			await harness.root.fiber.dispose();
		}
	});

	it("gives no section, then gives the memory after the open", async () => {
		const harness = await newHarness(true, blocker());
		expect(harness.host.storeState().ready).toBe(false);
		const mounted = mount(harness, { name: "offline" });
		const dispose = registerMemoryContext(
			mounted.agent,
			harness.host.forAgent(mounted.agent),
		);
		expect(await sectionOf(harness, mounted.key)).toBeUndefined();
		dispose();
		rmSync(join(rootDir, "blocker"));
		harness.host.retry();
		expect(harness.host.storeState().ready).toBe(true);
		write(harness.host.store, "project:alpha", "alpha fact of the open store");
		registerMemoryContext(mounted.agent, harness.host.forAgent(mounted.agent));
		const text = await sectionOf(harness, mounted.key);
		expect(text).toContain("alpha fact of the open store");
		await harness.root.fiber.dispose();
	});

	it("keeps a saved section unchanged while the store is not open", async () => {
		const harness = await newHarness(true, blocker());
		const mounted = mount(harness, {
			name: "historic",
			history: [
				snapshotMessage([
					{ name: "memlens", text: "the memory of an earlier turn" },
				]),
			],
		});
		registerMemoryContext(mounted.agent, harness.host.forAgent(mounted.agent));
		expect(await sectionOf(harness, mounted.key)).toBe(
			"the memory of an earlier turn",
		);
		await harness.root.fiber.dispose();
	});
});
