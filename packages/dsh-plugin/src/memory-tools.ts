/**
 * #region moduleContract
 * @purpose Give one agent its memory tools, so the model reads and writes the memory through the store rules.
 * @scope
 *  - The tool set of each agent mode, the registration in the agent scope, and the parent report of a child.
 *  - The day form of each time of an answer.
 *  - NOT: the tool schemas and their answers, the store rules, the memory context, and the console.
 * @invariants
 *  - The main agent gets six tools. A propose child gets four, a read child gets three, and an off child gets none.
 *  - No child gets memory_forget or memory_review.
 *  - A late report reads no closed store.
 *  - Each time of an answer is a day in the zone of the process.
 * #endregion moduleContract
 */

import { debuglog } from "node:util";
import { Context } from "@deepseek-ai/cordis";
import type { Agent } from "@deepseek-ai/dsh-agent";
import { createUserMessage } from "@deepseek-ai/dsh-llm";
import type {} from "@deepseek-ai/dsh-llm/types";
import type { ToolDefinition } from "@deepseek-ai/dsh-tools";
import {
	dayOf,
	MemlensError,
	type Proposal,
	pending,
	type SubagentMode,
} from "@memlens/core";
import type { AgentMemory } from "./service.js";
import { findTool } from "./tools/find.js";
import { forgetTool } from "./tools/forget.js";
import { mapTool } from "./tools/map.js";
import { noteTool } from "./tools/note.js";
import { openTool } from "./tools/open.js";
import { reviewTool } from "./tools/review.js";

const debug = debuglog("memlens:plugin:tools");

/** The six tool names, in the order of the tool types. */
const TOOL_NAMES = [
	"memory_note",
	"memory_find",
	"memory_open",
	"memory_forget",
	"memory_review",
	"memory_map",
] as const;

type ToolName = (typeof TOOL_NAMES)[number];

/** The keys of the times in a tool answer. */
const TIMES = new Set(["next", "review_at", "ts", "ts_from", "ts_to"]);

/** Replace each time of an answer with its day, by key. */
function dates<T>(value: T): T {
	if (Array.isArray(value)) return value.map(dates) as T;
	if (value === null || typeof value !== "object") return value;
	return Object.fromEntries(
		Object.entries(value as object).map(([key, item]) => [
			key,
			TIMES.has(key) && item ? dayOf(String(item)) : dates(item),
		]),
	) as T;
}

// #region FUNC_inDays
/**
 * @purpose Give the model a day in the zone of the process for each time of an answer, so a write and its answer show the same day.
 */
function inDays(definition: ToolDefinition): ToolDefinition {
	const { execute } = definition;
	return {
		...definition,
		execute: (args, exec) => execute(args, exec).then(dates),
	};
}
// #endregion FUNC_inDays

// #region FUNC_payloadOf
/**
 * @purpose Read the JSON payload of one proposal as a record of unknown fields.
 */
function payloadOf(proposal: Proposal): Record<string, unknown> {
	try {
		const data: unknown = JSON.parse(proposal.payload);
		return typeof data === "object" && data !== null
			? (data as Record<string, unknown>)
			: {};
	} catch {
		return {};
	}
}
// #endregion FUNC_payloadOf

// #region FUNC_reportProposals
/**
 * @purpose Send the open proposals of one child to its parent, so the parent decides each next write.
 */
function reportProposals(
	agent: Agent,
	memory: AgentMemory,
	child: boolean,
): void {
	const header = agent.session.header;
	const parentId = header.parentSession;
	if (!child || parentId === undefined) return;
	try {
		const parent = agent.ctx[Context.root].get("agents")?.get(parentId);
		if (parent === undefined) return;
		const lines = pending(memory.store).flatMap((proposal) => {
			const payload = payloadOf(proposal);
			return payload.session === agent.id
				? [
						`[memory proposals from ${agent.id}] ${proposal.id} ${String(payload.body ?? "")}`,
					]
				: [];
		});
		if (lines.length === 0) return;
		parent.inject(
			createUserMessage({
				content: [{ type: "text", text: lines.join("\n") }],
				source: {
					kind: "memlens",
					form: "notice",
					summary: `${lines.length} memory proposals from a subagent`,
				},
			}),
		);
		debug("Proposals reported", {
			event: "report",
			session: agent.id,
			lines: lines.length,
		});
	} catch (error) {
		debug("Proposal report skipped", {
			event: "report-skip",
			session: agent.id,
			error: String(error),
		});
	}
}
// #endregion FUNC_reportProposals

// #region FUNC_toolNames
/**
 * @purpose Give the tool set of one agent from its subagent state and its mode.
 */
function toolNames(child: boolean, mode: SubagentMode): readonly ToolName[] {
	if (!child) return TOOL_NAMES;
	if (mode === "off") return [];
	return mode === "read"
		? ["memory_find", "memory_open", "memory_map"]
		: ["memory_find", "memory_open", "memory_note", "memory_map"];
}
// #endregion FUNC_toolNames

// #region FUNC_toolOf
/**
 * @purpose Build one tool definition with its schema, its answer, and its renderer.
 */
function toolOf(
	name: ToolName,
	agent: Agent,
	memory: AgentMemory,
	child: boolean,
): ToolDefinition {
	switch (name) {
		case "memory_find":
			return findTool(memory);
		case "memory_open":
			return openTool(memory);
		case "memory_map":
			return mapTool(memory);
		case "memory_note":
			return noteTool(agent, memory, child);
		case "memory_forget":
			return forgetTool(agent, memory);
		case "memory_review":
			return reviewTool(memory);
	}
}
// #endregion FUNC_toolOf

// #region FUNC_registerMemoryTools
/**
 * @purpose Give one agent its memory tools inside the agent scope.
 */
export function registerMemoryTools(
	agent: Agent,
	memory: AgentMemory,
	report: () => boolean = () => true,
): () => unknown {
	const tools = agent.ctx.get("tools");
	if (tools === undefined)
		throw new MemlensError("Data", "The tools service is not available.");
	const child = agent.session.header.origin === "subagent";
	const mode = memory.config.profile.subagents ?? "propose";
	const names = toolNames(child, mode);
	if (names.length === 0) {
		debug("No tool for the agent", { event: "register", session: agent.id });
		return () => {};
	}
	return agent.ctx.effect(() => {
		const disposers = names.map((name) =>
			tools.register(inDays(toolOf(name, agent, memory, child))),
		);
		debug("Tools registered", {
			event: "register",
			session: agent.id,
			child,
			count: names.length,
		});
		return () => {
			for (const dispose of disposers) dispose();
			if (report()) reportProposals(agent, memory, child);
			debug("Tools removed", { event: "dispose", session: agent.id });
		};
	});
}
// #endregion FUNC_registerMemoryTools

declare module "@deepseek-ai/dsh-llm/types" {
	interface MessageSourceMap {
		/** The proposals of a subagent, reported to its parent. */
		memlens: {
			kind: "memlens";
			form: "notice";
			summary: string;
		};
	}
}
