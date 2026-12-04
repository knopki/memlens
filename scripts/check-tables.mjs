#!/usr/bin/env node
// Check that each markdown table renders: a header line, a separator line, and
// the same number of cells in each row. A table that lost its header renders as
// plain text, which no other check sees. A fenced block holds no table.
import { readFileSync } from "node:fs";
import { listFiles } from "./files.mjs";

const roots = ["README.md", "AGENTS.md", "docs", "packages"];

/** Tell whether one path is a markdown file. */
function isMarkdown(path) {
	return path.endsWith(".md");
}

/** Count the cells of one table line. An escaped pipe belongs to the text. */
function cells(line) {
	const text = line.trim().replace(/^\|/, "").replace(/\|$/, "");
	let count = 1;

	for (let i = 0; i < text.length; i += 1) {
		if (text[i] === "\\") {
			i += 1;
		} else if (text[i] === "|") {
			count += 1;
		}
	}

	return count;
}

/** Match the fence line of a fenced code block. */
const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;

/** Tell whether a line closes the fenced block that the marker opened. */
function closesFence(line, fence) {
	const marker = FENCE.exec(line);

	return (
		marker !== null &&
		marker[1][0] === fence[0] &&
		marker[1].length >= fence.length &&
		marker[2].trim() === ""
	);
}

/** Tell whether a line is the separator line of a table. */
function isSeparator(line) {
	return line
		.trim()
		.replace(/^\|/, "")
		.replace(/\|$/, "")
		.split("|")
		.every((cell) => /^\s*:?-+:?\s*$/.test(cell));
}

let faults = 0;

/** Report the faults of one table block. */
function report(file, start, block) {
	if (block.length === 0) {
		return;
	}

	if (block.length < 2 || !isSeparator(block[1])) {
		console.error(`${file}:${start}: the table has no header and separator`);
		faults += 1;
		return;
	}

	const width = cells(block[0]);
	const separator = cells(block[1]);

	if (separator !== width) {
		console.error(
			`${file}:${start + 1}: the separator has ${separator} cells, the header has ${width}`,
		);
		faults += 1;
		return;
	}

	for (let i = 2; i < block.length; i += 1) {
		const found = cells(block[i]);

		if (found !== width) {
			console.error(
				`${file}:${start + i}: ${found} cells, the header has ${width}`,
			);
			faults += 1;
		}
	}
}

for (const file of roots.flatMap((root) => listFiles(root, isMarkdown))) {
	const lines = readFileSync(file, "utf8").split("\n");
	let block = [];
	let blockStart = 0;
	let fence = null;

	for (const [index, line] of lines.entries()) {
		if (fence !== null) {
			if (closesFence(line, fence)) {
				fence = null;
			}

			continue;
		}

		const marker = FENCE.exec(line);

		if (marker !== null) {
			fence = marker[1];
		}

		if (line.trimStart().startsWith("|")) {
			if (block.length === 0) {
				blockStart = index + 1;
			}

			block.push(line);
			continue;
		}

		report(file, blockStart, block);
		block = [];
	}

	report(file, blockStart, block);
}

if (faults > 0) {
	console.error(`${faults} table fault(s)`);
	process.exit(1);
}

console.log("tables: ok");
