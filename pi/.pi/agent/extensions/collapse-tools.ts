/**
 * Collapse Tools - Fold interleaved tool calls and thinking into a single
 * collapsible summary line between your messages and the agent's replies.
 *
 * Example collapsed transcript:
 *
 *   [Your message]
 *
 *    ▸ 4 read, 9 edit, 22 bash, thinking (10k tokens), 3m24s
 *
 *   [Agent's message]
 *
 * How it works (official Pi 1.9 extension APIs, no prototype patching):
 *   - Uses `ctx.ui.setHiddenThinkingLabel("")` so hidden thinking blocks (Ctrl+T
 *     / `hideThinkingBlock: true`) render 0 lines instead of interleaved `Thinking...` rows.
 *   - Groups consecutive tool calls and thinking between visible messages into a
 *     single run via `pi.registerToolRenderer()` with `renderShell: "self"`.
 *   - Non-anchor tool calls render 0 lines while the run is collapsed; the anchor
 *     renders the single summary line.
 *
 * Interactions:
 *   - Click `▸ ...` to expand that run into its thinking summary + individual 1-line tool stubs
 *   - Click `▸ thinking (...)` inside an expanded run to read that run's thinking blocks
 *   - Click any individual tool stub inside an expanded run to view its full native diff/output
 *   - Click `▾ ...` to fold the whole run back to one line
 *   - Press Ctrl+O to expand/collapse all tool calls globally
 *   - Press Ctrl+T to toggle Pi's native thinking block visibility
 *   - Run `/collapse-tools` (or `/collapse-tools on|off`) to toggle the extension
 */

import type { ExtensionAPI, SessionEntry, ToolRenderers } from "@earendil-works/pi-coding-agent";
import { formatReadLineRange } from "@earendil-works/pi-coding-agent";
import {
	Box,
	type Component,
	Container,
	MouseRegion,
	Spacer,
	Text,
	type TuiMouseEvent,
	truncateToWidth,
	visibleWidth,
} from "@earendil-works/pi-tui";
import { homedir } from "node:os";

type RenderCall = NonNullable<ToolRenderers["renderCall"]>;
type RenderResult = NonNullable<ToolRenderers["renderResult"]>;
type Theme = Parameters<RenderCall>[1];
type ToolRenderContext = Parameters<RenderCall>[2];
type ToolResult = Parameters<RenderResult>[0];
type ToolRenderResultOptions = Parameters<RenderResult>[1];

interface ResultStat {
	text: string;
	failed?: number;
}

interface ThinkingContribution {
	tokens: number;
	texts: string[];
	hasRedacted: boolean;
}

interface ToolRun {
	id: number;
	anchorId?: string;
	toolCallIds: string[];
	toolCallIdSet: Set<string>;
	toolCounts: Map<string, number>;
	thinkingByMessage: Map<string, ThinkingContribution>;
	startedAt?: number;
	endedAt?: number;
	expanded: boolean;
	thinkingExpanded: boolean;
}

interface RowState {
	nativeState: Record<string, unknown>;
	nativeCall?: Component;
	nativeResult?: Component;
	itemExpanded: boolean;
	lastGlobalExpanded: boolean;
	stub?: StubLine;
	headerLine?: StubLine;
	thinkingLine?: StubLine;
	box?: Box;
	boxActive: boolean;
	anchorContainer?: Container;
	empty?: Container;
	lastStat?: ResultStat;
}

interface LiveAssistantTracker {
	key: string;
	message: unknown;
	thinkingRun?: ToolRun;
	toolRun?: ToolRun;
	closedRun?: ToolRun;
	toolCallIds: string[];
	closedPreviousRun: boolean;
}

const ROW_STATE_KEY = Symbol("collapse-tools-row-state");

const SPACE_SEPARATED_TOOLS = new Set(["read", "edit", "write", "grep", "find", "ls"]);

const COUNT_UNITS: Record<string, [string, string]> = {
	find: ["file", "files"],
	grep: ["match", "matches"],
	ls: ["entry", "entries"],
};

const EMPTY_SEARCH_OUTPUTS = new Set([
	"No files found matching pattern",
	"No matches found",
	"(empty directory)",
]);

const GENERIC_ARG_PRIORITY = [
	"query",
	"url",
	"path",
	"file_path",
	"command",
	"title",
	"question",
	"name",
	"id",
];

const SCRIPT_PREAMBLE = /^(?:[ \t]*(?:\/\/[ \t]*@options:[^\n]*)?\n)+/;

/**
 * Single-line text component that guarantees 1-row output, respects horizontal padding,
 * preserves trailing stats when truncating long args, supports an optional full-width
 * background highlight, and caches by `(prefix, suffix, paddingX, bgAnsi, width)`.
 */
class StubLine implements Component {
	private prefix = "";
	private suffix = "";
	private paddingX = 1;
	private bgAnsi = "";
	private cachedPrefix?: string;
	private cachedSuffix?: string;
	private cachedPaddingX?: number;
	private cachedBgAnsi?: string;
	private cachedWidth?: number;
	private cachedLines?: string[];

	update(prefix: string, suffix: string, paddingX: number, bgAnsi = ""): void {
		if (
			prefix === this.prefix &&
			suffix === this.suffix &&
			paddingX === this.paddingX &&
			bgAnsi === this.bgAnsi
		) {
			return;
		}
		this.prefix = prefix;
		this.suffix = suffix;
		this.paddingX = paddingX;
		this.bgAnsi = bgAnsi;
		this.invalidate();
	}

	invalidate(): void {
		this.cachedPrefix = undefined;
		this.cachedSuffix = undefined;
		this.cachedPaddingX = undefined;
		this.cachedBgAnsi = undefined;
		this.cachedWidth = undefined;
		this.cachedLines = undefined;
	}

	render(width: number): string[] {
		if (width <= 0) return [];
		if (
			this.cachedLines &&
			this.cachedPrefix === this.prefix &&
			this.cachedSuffix === this.suffix &&
			this.cachedPaddingX === this.paddingX &&
			this.cachedBgAnsi === this.bgAnsi &&
			this.cachedWidth === width
		) {
			return this.cachedLines;
		}

		const paddingX = Math.min(this.paddingX, Math.max(0, Math.floor((width - 1) / 2)));
		const contentWidth = Math.max(1, width - paddingX * 2);
		const cleanPrefix = this.prefix.replace(/\r?\n/g, " ").replace(/\t/g, "   ");
		const cleanSuffix = this.suffix.replace(/\r?\n/g, " ").replace(/\t/g, "   ");
		const suffixWidth = cleanSuffix ? visibleWidth(cleanSuffix) : 0;

		let clipped: string;
		if (cleanSuffix && suffixWidth + 4 <= contentWidth) {
			clipped = truncateToWidth(cleanPrefix, contentWidth - suffixWidth, "…") + cleanSuffix;
		} else {
			clipped = truncateToWidth(cleanPrefix + cleanSuffix, contentWidth, "…");
		}

		const withMargin = " ".repeat(paddingX) + clipped;
		const padRight = Math.max(0, width - visibleWidth(withMargin));
		const padded = withMargin + " ".repeat(padRight);
		const line = this.bgAnsi
			? `${this.bgAnsi}${padded.replaceAll("\x1b[0m", `\x1b[0m${this.bgAnsi}`)}\x1b[49m`
			: padded;
		const lines = [line];

		this.cachedPrefix = this.prefix;
		this.cachedSuffix = this.suffix;
		this.cachedPaddingX = this.paddingX;
		this.cachedBgAnsi = this.bgAnsi;
		this.cachedWidth = width;
		this.cachedLines = lines;
		return lines;
	}
}

function leftClickRegion(child: Component, onClick: () => void): MouseRegion {
	return new MouseRegion(child, (event: TuiMouseEvent) => {
		if (event.type !== "click" || event.button !== "left") return undefined;
		onClick();
		return { handled: true };
	});
}

function getRowState(state: Record<PropertyKey, unknown>): RowState {
	let row = state[ROW_STATE_KEY] as RowState | undefined;
	if (!row) {
		row = {
			nativeState: {},
			itemExpanded: false,
			lastGlobalExpanded: false,
			boxActive: false,
		};
		state[ROW_STATE_KEY] = row;
	}
	return row;
}

function clearNativeTimer(row: RowState): void {
	const interval = row.nativeState.interval;
	if (interval !== undefined) {
		clearInterval(interval as ReturnType<typeof setInterval>);
		row.nativeState.interval = undefined;
	}
}

function collapseWs(value: string): string {
	return value.replace(/\s+/g, " ").trim();
}

function shortenPath(rawPath: string): string {
	const home = homedir();
	if (rawPath === home) return "~";
	if (rawPath.startsWith(`${home}/`)) return `~${rawPath.slice(home.length)}`;
	return rawPath;
}

function asRecord(value: unknown): Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {};
}

function stringArg(record: Record<string, unknown>, ...keys: string[]): string {
	for (const key of keys) {
		const value = record[key];
		if (typeof value === "string" && value.length > 0) return value;
	}
	return "";
}

function displayToolName(toolName: string): string {
	const mcpMatch = /^mcp__(.+?)__(.+)$/.exec(toolName);
	return mcpMatch ? `${mcpMatch[1]}/${mcpMatch[2]}` : toolName;
}

function firstCodeLine(code: string): string {
	const stripped = code.replace(/\r/g, "").replace(SCRIPT_PREAMBLE, "");
	for (const line of stripped.split("\n")) {
		const trimmed = line.trim();
		if (trimmed) return trimmed;
	}
	return "";
}

function formatTokenCount(tokens: number): string {
	if (tokens >= 1_000_000) {
		return `${(tokens / 1_000_000).toFixed(1).replace(/\.0$/, "")}M tokens`;
	}
	if (tokens >= 9950) {
		return `${Math.round(tokens / 1000)}k tokens`;
	}
	if (tokens >= 1000) {
		return `${(tokens / 1000).toFixed(1).replace(/\.0$/, "")}k tokens`;
	}
	return `${tokens} ${tokens === 1 ? "token" : "tokens"}`;
}

function extractThinkingFromMessage(message: unknown): ThinkingContribution {
	const msg = asRecord(message);
	const content = Array.isArray(msg.content) ? msg.content : [];
	const texts: string[] = [];
	let totalChars = 0;
	let hasRedacted = false;

	for (const block of content) {
		const part = asRecord(block);
		if (part.type !== "thinking") continue;
		if (part.redacted === true) hasRedacted = true;
		if (typeof part.thinking === "string") {
			const trimmed = part.thinking.trim();
			if (trimmed) {
				texts.push(trimmed);
				totalChars += trimmed.length;
			}
		}
	}

	const usage = asRecord(msg.usage);
	let tokens = 0;
	if (typeof usage.reasoning === "number" && Number.isFinite(usage.reasoning) && usage.reasoning > 0) {
		tokens = Math.round(usage.reasoning);
	} else if (totalChars > 0) {
		tokens = Math.max(1, Math.round(totalChars / 4));
	}

	return { tokens, texts, hasRedacted };
}

function messageHasVisibleText(message: unknown): boolean {
	const msg = asRecord(message);
	if (typeof msg.content === "string") return msg.content.trim().length > 0;
	if (!Array.isArray(msg.content)) return false;
	for (const block of msg.content) {
		const part = asRecord(block);
		if (part.type === "text" && typeof part.text === "string" && part.text.trim().length > 0) {
			return true;
		}
	}
	return false;
}

function extractToolCallsFromMessage(message: unknown): Array<{ id: string; name: string }> {
	const msg = asRecord(message);
	if (!Array.isArray(msg.content)) return [];
	const calls: Array<{ id: string; name: string }> = [];
	for (const block of msg.content) {
		const part = asRecord(block);
		if (part.type === "toolCall" && typeof part.id === "string" && typeof part.name === "string") {
			calls.push({ id: part.id, name: part.name });
		}
	}
	return calls;
}

function runThinkingSummary(run: ToolRun): { tokens: number; texts: string[]; hasRedacted: boolean } {
	let tokens = 0;
	const texts: string[] = [];
	let hasRedacted = false;
	for (const contrib of run.thinkingByMessage.values()) {
		tokens += contrib.tokens;
		if (contrib.hasRedacted) hasRedacted = true;
		for (const t of contrib.texts) {
			texts.push(t);
		}
	}
	return { tokens, texts, hasRedacted };
}

function parseEntryTimestamp(timestamp: unknown): number | undefined {
	if (typeof timestamp !== "string" || !timestamp) return undefined;
	const ms = Date.parse(timestamp);
	return Number.isFinite(ms) ? ms : undefined;
}

function extractMessageTimestamp(message: unknown): number | undefined {
	const ts = asRecord(message).timestamp;
	return typeof ts === "number" && Number.isFinite(ts) ? ts : undefined;
}

function formatDuration(ms: number): string {
	if (ms < 1000) return "<1s";
	const totalSeconds = Math.round(ms / 1000);
	if (totalSeconds < 60) return `${totalSeconds}s`;
	const totalMinutes = Math.floor(totalSeconds / 60);
	const seconds = totalSeconds % 60;
	if (totalMinutes < 60) {
		return `${totalMinutes}m${String(seconds).padStart(2, "0")}s`;
	}
	const hours = Math.floor(totalMinutes / 60);
	const minutes = totalMinutes % 60;
	return `${hours}h${String(minutes).padStart(2, "0")}m`;
}

function runElapsedMs(run: ToolRun): number | undefined {
	if (run.startedAt === undefined || run.endedAt === undefined) return undefined;
	return Math.max(0, run.endedAt - run.startedAt);
}

function thinkingChanged(prev: ThinkingContribution | undefined, next: ThinkingContribution): boolean {
	if (!prev) return true;
	if (prev.tokens !== next.tokens || prev.hasRedacted !== next.hasRedacted) return true;
	if (prev.texts.length !== next.texts.length) return true;
	for (let i = 0; i < next.texts.length; i++) {
		if (prev.texts[i] !== next.texts[i]) return true;
	}
	return false;
}

function touchRunEnd(run: ToolRun, timestamp: number | undefined): void {
	if (timestamp === undefined) return;
	if (run.startedAt === undefined) {
		run.startedAt = timestamp;
	}
	if (run.endedAt === undefined || timestamp > run.endedAt) {
		run.endedAt = timestamp;
	}
}

function formatRunSummaryParts(run: ToolRun, theme: Theme): { prefix: string; suffix: string } {
	const glyph = theme.fg("dim", run.expanded ? "▾" : "▸");
	const parts: string[] = [];

	for (const [name, count] of run.toolCounts.entries()) {
		if (count > 0) {
			parts.push(`${count} ${name}`);
		}
	}

	const thinking = runThinkingSummary(run);
	if (thinking.tokens > 0) {
		parts.push(`thinking (${formatTokenCount(thinking.tokens)})`);
	} else if (thinking.texts.length > 0 || thinking.hasRedacted) {
		parts.push("thinking");
	}

	const elapsed = runElapsedMs(run);
	const duration = elapsed !== undefined ? formatDuration(elapsed) : undefined;
	const prefix = `${glyph} ${theme.fg("muted", parts.join(", "))}`;
	const suffix = duration
		? theme.fg("muted", parts.length > 0 ? `, ${duration}` : duration)
		: "";

	return { prefix, suffix };
}

function summarizeArgs(toolName: string, rawArgs: unknown): string {
	const args = asRecord(rawArgs);

	if (toolName === "read") {
		const rawPath = stringArg(args, "file_path", "path");
		if (!rawPath) return "";
		const range = formatReadLineRange(args.offset, args.limit);
		return `${shortenPath(rawPath)}${range}`;
	}

	if (toolName === "edit") {
		const rawPath = stringArg(args, "file_path", "path");
		return rawPath ? shortenPath(rawPath) : "";
	}

	if (toolName === "write") {
		const rawPath = stringArg(args, "file_path", "path");
		if (!rawPath) return "";
		const content = typeof args.content === "string" ? args.content : "";
		if (!content) return shortenPath(rawPath);
		const count = content.split("\n").length;
		return `${shortenPath(rawPath)} (${count} ${count === 1 ? "line" : "lines"})`;
	}

	if (toolName === "bash" || toolName === "powershell") {
		return collapseWs(stringArg(args, "command"));
	}

	if (toolName === "grep") {
		const pattern = stringArg(args, "pattern");
		const rawPath = stringArg(args, "path");
		if (!pattern && !rawPath) return "";
		const parts: string[] = [];
		if (pattern) parts.push(`/${collapseWs(pattern)}/`);
		if (rawPath && rawPath !== ".") parts.push(`in ${shortenPath(rawPath)}`);
		return parts.join(" ");
	}

	if (toolName === "find") {
		const pattern = stringArg(args, "pattern");
		const rawPath = stringArg(args, "path");
		const parts: string[] = [];
		if (pattern) parts.push(collapseWs(pattern));
		if (rawPath && rawPath !== ".") parts.push(`in ${shortenPath(rawPath)}`);
		return parts.join(" ");
	}

	if (toolName === "ls") {
		const rawPath = stringArg(args, "path");
		return shortenPath(rawPath || ".");
	}

	if (toolName === "codemode") {
		const code = stringArg(args, "code");
		return code ? collapseWs(firstCodeLine(code)) : "";
	}

	for (const key of GENERIC_ARG_PRIORITY) {
		const value = args[key];
		if (typeof value === "string" && value.trim()) {
			const clean = collapseWs(value);
			return key === "path" || key === "file_path" ? shortenPath(clean) : clean;
		}
	}

	const entries = Object.entries(args);
	if (entries.length === 0) return "";
	return entries
		.map(([key, value]) => {
			if (typeof value === "string") return `${key}=${collapseWs(value)}`;
			try {
				return `${key}=${JSON.stringify(value) ?? String(value)}`;
			} catch {
				return `${key}=${String(value)}`;
			}
		})
		.join(" ");
}

function extractTextContent(result: ToolResult): string {
	if (!Array.isArray(result.content)) return "";
	return result.content
		.filter((part): part is { type: "text"; text: string } => part?.type === "text" && typeof part.text === "string")
		.map((part) => part.text)
		.join("\n");
}

function extractResultStat(
	toolName: string,
	rawArgs: unknown,
	result: ToolResult,
	isError: boolean,
	isPartial: boolean,
): ResultStat | undefined {
	if (toolName === "codemode") {
		const calls = (result.details as { calls?: unknown } | undefined)?.calls;
		if (!Array.isArray(calls) || calls.length === 0) return undefined;
		const failed = calls.filter((call) => (call as { status?: unknown } | null)?.status === "error").length;
		const text = `${calls.length} ${calls.length === 1 ? "call" : "calls"}`;
		return failed > 0 ? { text, failed } : { text };
	}

	if (isPartial || isError) return undefined;

	if (toolName === "edit") {
		const diff = (result.details as { diff?: unknown } | undefined)?.diff;
		if (typeof diff !== "string") return undefined;
		let added = 0;
		let removed = 0;
		for (const line of diff.split("\n")) {
			if (/^\+ *\d+ /.test(line)) added++;
			else if (/^- *\d+ /.test(line)) removed++;
		}
		if (added === 0 && removed === 0) return undefined;
		return { text: `+${added} -${removed}` };
	}

	const units = COUNT_UNITS[toolName];
	if (units) {
		const text = extractTextContent(result)
			.trim()
			.replace(/\n\n\[[^\n]*\]$/, "");
		const count = !text || EMPTY_SEARCH_OUTPUTS.has(text) ? 0 : text.split("\n").filter(Boolean).length;
		const args = asRecord(rawArgs);
		const contextLines = typeof args.context === "number" ? args.context : 0;
		const [one, many] = toolName === "grep" && contextLines > 0 ? ["line", "lines"] : units;
		return { text: `${count} ${count === 1 ? one : many}` };
	}

	return undefined;
}

function formatItemStubParts(
	toolName: string,
	rawArgs: unknown,
	theme: Theme,
	isPartial: boolean,
	isError: boolean,
	stat: ResultStat | undefined,
): { prefix: string; suffix: string } {
	const glyph = !isPartial && isError ? theme.fg("error", "✗") : theme.fg("dim", "▸");
	const name = theme.fg("muted", displayToolName(toolName));
	const summary = summarizeArgs(toolName, rawArgs);

	let prefix = `${glyph} ${name}`;
	if (summary) {
		const separator = SPACE_SEPARATED_TOOLS.has(toolName) ? " " : " · ";
		prefix += theme.fg("dim", `${separator}${summary}`);
	}

	let suffix = "";
	if (stat) {
		if (stat.failed) {
			suffix =
				theme.fg("dim", ` (${stat.text}, `) +
				theme.fg("error", `${stat.failed} failed`) +
				theme.fg("dim", ")");
		} else {
			suffix = theme.fg("dim", ` (${stat.text})`);
		}
	}

	return { prefix, suffix };
}

function getBoxBgFn(theme: Theme, isPartial: boolean, isError: boolean): (text: string) => string {
	if (isPartial) return (text) => theme.bg("toolPendingBg", text);
	if (isError) return (text) => theme.bg("toolErrorBg", text);
	return (text) => theme.bg("toolSuccessBg", text);
}

function fallbackCallComponent(toolName: string, args: unknown, theme: Theme, expanded: boolean): Component {
	const header = theme.fg("toolTitle", theme.bold(displayToolName(toolName)));
	if (args == null) return new Text(header, 0, 0);

	const entries =
		typeof args === "object" && !Array.isArray(args)
			? Object.entries(args as Record<string, unknown>)
			: [["args", args] as const];
	if (entries.length === 0) return new Text(header, 0, 0);

	if (expanded) {
		const lines = entries.map(([key, value]) => {
			let text: string;
			if (typeof value === "string") {
				text = value;
			} else {
				try {
					text = JSON.stringify(value, null, 2) ?? String(value);
				} catch {
					text = String(value);
				}
			}
			const indented = text.replace(/\t/g, "   ").replace(/\r/g, "").split("\n").join("\n    ");
			return `  ${key}: ${indented}`;
		});
		return new Text(`${header}\n${theme.fg("muted", lines.join("\n"))}`, 0, 0);
	}

	const pairs = entries
		.map(([key, value]) => {
			try {
				return `${key}=${JSON.stringify(value) ?? String(value)}`;
			} catch {
				return `${key}=${String(value)}`;
			}
		})
		.join(" ");
	const preview = pairs.length > 100 ? `${pairs.slice(0, 97)}...` : pairs;
	return new Text(`${header} ${theme.fg("muted", preview)}`, 0, 0);
}

function fallbackResultComponent(
	result: ToolResult,
	options: ToolRenderResultOptions,
	theme: Theme,
	context: ToolRenderContext,
): Component | undefined {
	const output = extractTextContent(result).replace(/\r/g, "");
	if (!output) return undefined;

	const lines = output.split("\n");
	const displayLines = options.expanded ? lines : lines.slice(0, 10);
	const remaining = lines.length - displayLines.length;
	const color = context.isError ? "error" : "toolOutput";
	let text = displayLines.map((line) => theme.fg(color, line)).join("\n");
	if (remaining > 0) {
		text +=
			theme.fg("muted", `\n... (${remaining} more lines,`) +
			` ${context.keyHint("app.tools.expand", "to expand")}` +
			theme.fg("muted", ")");
	}
	return new Text(text, 0, 0);
}

function renderNativeCall(
	toolName: string,
	native: ToolRenderers | undefined,
	args: unknown,
	theme: Theme,
	context: ToolRenderContext,
	row: RowState,
	expandedOverride: boolean,
): Component {
	const callRenderer: RenderCall | undefined = native?.renderCall;
	if (!callRenderer) {
		row.nativeCall = undefined;
		return fallbackCallComponent(toolName, args, theme, expandedOverride);
	}
	try {
		const component = callRenderer(args, theme, {
			...context,
			expanded: expandedOverride,
			// Avoid triggering edit's async pre-edit diff computation against an already-modified file
			// when a settled tool call is expanded for the first time.
			argsComplete: context.isPartial ? context.argsComplete : false,
			state: row.nativeState,
			lastComponent: row.nativeCall,
		});
		row.nativeCall = component;
		return component;
	} catch {
		row.nativeCall = undefined;
		return fallbackCallComponent(toolName, args, theme, expandedOverride);
	}
}

function renderNativeResult(
	native: ToolRenderers | undefined,
	result: ToolResult,
	options: ToolRenderResultOptions,
	theme: Theme,
	context: ToolRenderContext,
	row: RowState,
	expandedOverride: boolean,
): Component | undefined {
	const resultRenderer: RenderResult | undefined = native?.renderResult;
	const effectiveOptions: ToolRenderResultOptions = { ...options, expanded: expandedOverride };
	if (!resultRenderer) {
		row.nativeResult = undefined;
		return fallbackResultComponent(result, effectiveOptions, theme, context);
	}
	try {
		const component = resultRenderer(result, effectiveOptions, theme, {
			...context,
			expanded: expandedOverride,
			state: row.nativeState,
			lastComponent: row.nativeResult,
		});
		row.nativeResult = component;
		return component;
	} catch {
		row.nativeResult = undefined;
		return fallbackResultComponent(result, effectiveOptions, theme, context);
	}
}

/**
 * Mirror Pi's `SessionManager.buildContextEntries()` compaction windowing so
 * entries dropped by compaction do not become anchors for retained runs.
 */
function visibleBranchEntries(branch: readonly SessionEntry[]): SessionEntry[] {
	let latestCompactionIdx = -1;
	for (let i = 0; i < branch.length; i++) {
		if (branch[i].type === "compaction") latestCompactionIdx = i;
	}
	if (latestCompactionIdx < 0) return [...branch];

	const compaction = branch[latestCompactionIdx] as SessionEntry & { firstKeptEntryId?: string };
	const entries: SessionEntry[] = [compaction];
	let foundFirstKept = false;
	for (let i = 0; i < latestCompactionIdx; i++) {
		const entry = branch[i];
		if (entry.id === compaction.firstKeptEntryId) {
			foundFirstKept = true;
		}
		if (foundFirstKept && !(entry.type === "message" && entry.message.role === "system")) {
			entries.push(entry);
		}
	}
	for (let i = latestCompactionIdx + 1; i < branch.length; i++) {
		entries.push(branch[i]);
	}
	return entries;
}

export default function collapseTools(pi: ExtensionAPI) {
	let enabled = true;
	let nextRunId = 1;
	let nextLiveMsgSeq = 1;

	const toolCallToRun = new Map<string, ToolRun>();
	const rowInvalidators = new Map<string, () => void>();
	const rowStatesByCallId = new Map<string, RowState>();

	let currentRun: ToolRun | undefined;
	let pendingThinking = new Map<string, ThinkingContribution>();
	let pendingStartAt: number | undefined;
	let lastBoundaryAt: number | undefined;
	let liveAssistant: LiveAssistantTracker | undefined;

	function createRun(fallbackStart?: number, endedAt?: number): ToolRun {
		const startedAt = lastBoundaryAt ?? pendingStartAt ?? fallbackStart;
		const run: ToolRun = {
			id: nextRunId++,
			toolCallIds: [],
			toolCallIdSet: new Set(),
			toolCounts: new Map(),
			thinkingByMessage: new Map(),
			startedAt,
			expanded: false,
			thinkingExpanded: false,
		};
		touchRunEnd(run, endedAt ?? startedAt);
		if (pendingThinking.size > 0) {
			for (const [key, contrib] of pendingThinking.entries()) {
				run.thinkingByMessage.set(key, contrib);
			}
			pendingThinking.clear();
		}
		pendingStartAt = undefined;
		return run;
	}

	function addToolCallToRun(run: ToolRun, toolCallId: string, toolName: string): boolean {
		if (run.toolCallIdSet.has(toolCallId)) return false;
		run.toolCallIdSet.add(toolCallId);
		run.toolCallIds.push(toolCallId);
		run.anchorId ??= toolCallId;
		const label = displayToolName(toolName);
		run.toolCounts.set(label, (run.toolCounts.get(label) ?? 0) + 1);
		toolCallToRun.set(toolCallId, run);
		return true;
	}

	function removeToolCallFromRun(run: ToolRun, toolCallId: string, toolName: string): void {
		if (!run.toolCallIdSet.delete(toolCallId)) return;
		const idx = run.toolCallIds.indexOf(toolCallId);
		if (idx !== -1) run.toolCallIds.splice(idx, 1);
		const label = displayToolName(toolName);
		const prev = run.toolCounts.get(label) ?? 0;
		if (prev <= 1) run.toolCounts.delete(label);
		else run.toolCounts.set(label, prev - 1);
		if (run.anchorId === toolCallId) {
			run.anchorId = run.toolCallIds[0];
		}
		if (toolCallToRun.get(toolCallId) === run) {
			toolCallToRun.delete(toolCallId);
		}
	}

	function invalidateToolCall(toolCallId: string | undefined): void {
		if (!toolCallId) return;
		rowInvalidators.get(toolCallId)?.();
	}

	function invalidateRun(run: ToolRun): void {
		for (const id of run.toolCallIds) {
			rowInvalidators.get(id)?.();
		}
	}

	function invalidateAllRows(): void {
		for (const invalidate of rowInvalidators.values()) {
			invalidate();
		}
	}

	function collapseRun(run: ToolRun): void {
		run.expanded = false;
		run.thinkingExpanded = false;
		for (const id of run.toolCallIds) {
			const state = rowStatesByCallId.get(id);
			if (state) state.itemExpanded = false;
		}
		invalidateRun(run);
	}

	function toggleRunExpanded(run: ToolRun): void {
		if (run.expanded) {
			collapseRun(run);
		} else {
			run.expanded = true;
			invalidateRun(run);
		}
	}

	function resetRuns(): void {
		toolCallToRun.clear();
		currentRun = undefined;
		pendingThinking = new Map();
		pendingStartAt = undefined;
		lastBoundaryAt = undefined;
		liveAssistant = undefined;
	}

	function reconstructFromBranch(branch: readonly SessionEntry[]): void {
		resetRuns();
		const entries = visibleBranchEntries(branch);

		for (const entry of entries) {
			const entryTs = parseEntryTimestamp(entry.timestamp);

			if (entry.type === "compaction") {
				currentRun = undefined;
				pendingThinking.clear();
				pendingStartAt = undefined;
				// Compaction appears ahead of older kept entries in visibleBranchEntries(),
				// so do not seed lastBoundaryAt from its newer timestamp.
				lastBoundaryAt = undefined;
				continue;
			}
			if (entry.type === "branch_summary") {
				currentRun = undefined;
				pendingThinking.clear();
				pendingStartAt = undefined;
				lastBoundaryAt = entryTs;
				continue;
			}
			if (entry.type === "custom_message") {
				if (entry.display !== false) {
					currentRun = undefined;
					pendingThinking.clear();
					pendingStartAt = undefined;
					lastBoundaryAt = entryTs;
				}
				continue;
			}
			if (entry.type !== "message") continue;

			const message = entry.message as { role?: string };
			if (message.role === "user" || message.role === "bashExecution") {
				currentRun = undefined;
				pendingThinking.clear();
				pendingStartAt = undefined;
				lastBoundaryAt = entryTs;
				continue;
			}
			if (message.role === "toolResult") {
				if (currentRun) {
					touchRunEnd(currentRun, entryTs);
				}
				continue;
			}
			if (message.role !== "assistant") continue;

			const fallbackStart = extractMessageTimestamp(message) ?? entryTs;
			const thinking = extractThinkingFromMessage(message);
			const hasThinking = thinking.tokens > 0 || thinking.texts.length > 0 || thinking.hasRedacted;
			const hasText = messageHasVisibleText(message);
			const toolCalls = extractToolCallsFromMessage(message);

			if (hasText) {
				// Visible assistant text renders above any tool calls in this same message
				// and closes any preceding tool run (absorbing this message's leading thinking).
				if (currentRun) {
					if (hasThinking) {
						currentRun.thinkingByMessage.set(entry.id, thinking);
					}
					touchRunEnd(currentRun, entryTs);
				}
				currentRun = undefined;
				pendingThinking.clear();
				pendingStartAt = undefined;
				lastBoundaryAt = entryTs;

				if (toolCalls.length > 0) {
					currentRun = createRun(entryTs, entryTs);
					for (const call of toolCalls) {
						addToolCallToRun(currentRun, call.id, call.name);
					}
				}
			} else {
				if (toolCalls.length > 0) {
					currentRun ??= createRun(fallbackStart, entryTs);
					touchRunEnd(currentRun, entryTs);
					if (hasThinking) {
						currentRun.thinkingByMessage.set(entry.id, thinking);
					}
					for (const call of toolCalls) {
						addToolCallToRun(currentRun, call.id, call.name);
					}
				} else if (hasThinking) {
					if (currentRun) {
						currentRun.thinkingByMessage.set(entry.id, thinking);
						touchRunEnd(currentRun, entryTs);
					} else {
						pendingThinking.set(entry.id, thinking);
						pendingStartAt ??= fallbackStart;
					}
				}
			}
		}
	}

	function syncLiveAssistant(message: unknown, isFinal: boolean): void {
		const now = Date.now();
		const fallbackStart = extractMessageTimestamp(message) ?? now;
		if (!liveAssistant || liveAssistant.message !== message) {
			liveAssistant = {
				key: `live-${nextLiveMsgSeq++}`,
				message,
				toolCallIds: [],
				closedPreviousRun: false,
			};
		}
		const tracker = liveAssistant;
		const thinking = extractThinkingFromMessage(message);
		const hasThinking = thinking.tokens > 0 || thinking.texts.length > 0 || thinking.hasRedacted;
		const hasText = messageHasVisibleText(message);
		const toolCalls = extractToolCallsFromMessage(message);

		// If visible text appears, close any preceding run (keeping this message's thinking on it).
		if (hasText && !tracker.closedPreviousRun) {
			tracker.closedPreviousRun = true;
			const prevRun = currentRun;
			if (prevRun && tracker.toolCallIds.length === 0) {
				if (hasThinking) {
					prevRun.thinkingByMessage.set(tracker.key, thinking);
					tracker.thinkingRun = prevRun;
				}
				tracker.closedRun = prevRun;
				touchRunEnd(prevRun, now);
				invalidateToolCall(prevRun.anchorId);
				currentRun = undefined;
				pendingThinking.clear();
				pendingStartAt = undefined;
				lastBoundaryAt = now;
			} else if (prevRun && tracker.toolCallIds.length > 0 && prevRun.toolCallIds.length > tracker.toolCallIds.length) {
				// Rare: tool calls arrived before visible text in the same assistant message.
				// Split this message's tool calls into a new run below the text.
				const movedIds = new Set(tracker.toolCallIds);
				const movedCalls = toolCalls.filter((c) => movedIds.has(c.id));
				const oldAnchor = prevRun.anchorId;
				for (const call of movedCalls) {
					removeToolCallFromRun(prevRun, call.id, call.name);
				}
				if (hasThinking) {
					prevRun.thinkingByMessage.set(tracker.key, thinking);
					tracker.thinkingRun = prevRun;
				}
				tracker.closedRun = prevRun;
				touchRunEnd(prevRun, now);
				invalidateToolCall(oldAnchor);
				invalidateToolCall(prevRun.anchorId);

				lastBoundaryAt = now;
				const nextRun = createRun(now, now);
				for (const call of movedCalls) {
					addToolCallToRun(nextRun, call.id, call.name);
				}
				currentRun = nextRun;
				tracker.toolRun = nextRun;
				invalidateRun(nextRun);
			} else if (!prevRun) {
				pendingThinking.clear();
				pendingStartAt = undefined;
				lastBoundaryAt = now;
			}
		}

		// Attach thinking updates (only when thinking actually changed so text/arg streaming doesn't tick).
		if (hasThinking) {
			if (tracker.thinkingRun) {
				const prev = tracker.thinkingRun.thinkingByMessage.get(tracker.key);
				if (thinkingChanged(prev, thinking)) {
					tracker.thinkingRun.thinkingByMessage.set(tracker.key, thinking);
					touchRunEnd(tracker.thinkingRun, now);
					invalidateToolCall(tracker.thinkingRun.anchorId);
				}
			} else if (!tracker.closedPreviousRun) {
				if (currentRun) {
					currentRun.thinkingByMessage.set(tracker.key, thinking);
					tracker.thinkingRun = currentRun;
					touchRunEnd(currentRun, now);
					invalidateToolCall(currentRun.anchorId);
				} else {
					pendingThinking.set(tracker.key, thinking);
					pendingStartAt ??= fallbackStart;
				}
			}
		}

		// Register any new tool calls from this message.
		if (toolCalls.length > 0) {
			if (!currentRun) {
				currentRun = createRun(fallbackStart, now);
			}
			tracker.toolRun = currentRun;
			let addedAny = false;
			for (const call of toolCalls) {
				if (addToolCallToRun(currentRun, call.id, call.name)) {
					tracker.toolCallIds.push(call.id);
					addedAny = true;
				}
			}
			if (hasThinking && !tracker.thinkingRun && !tracker.closedPreviousRun) {
				currentRun.thinkingByMessage.set(tracker.key, thinking);
				tracker.thinkingRun = currentRun;
				addedAny = true;
			}
			if (addedAny) {
				touchRunEnd(currentRun, now);
				invalidateToolCall(currentRun.anchorId);
			}
		}

		if (isFinal) {
			if (tracker.closedRun) {
				touchRunEnd(tracker.closedRun, now);
				invalidateToolCall(tracker.closedRun.anchorId);
			}
			if (hasText) {
				lastBoundaryAt = now;
				if (toolCalls.length === 0) {
					currentRun = undefined;
					pendingThinking.clear();
					pendingStartAt = undefined;
				} else if (tracker.toolRun) {
					// Match reconstructFromBranch(): a run started by an assistant message with
					// visible text + tool calls starts at that message's entry.timestamp.
					tracker.toolRun.startedAt = now;
					tracker.toolRun.endedAt = now;
					invalidateToolCall(tracker.toolRun.anchorId);
				}
			} else if (tracker.toolRun) {
				touchRunEnd(tracker.toolRun, now);
				invalidateToolCall(tracker.toolRun.anchorId);
			} else if (tracker.thinkingRun && tracker.thinkingRun !== tracker.closedRun) {
				touchRunEnd(tracker.thinkingRun, now);
				invalidateToolCall(tracker.thinkingRun.anchorId);
			}
			liveAssistant = undefined;
		}
	}

	pi.on("session_start", (event, ctx) => {
		// On /reload, InteractiveMode rebuilds ToolExecutionComponents BEFORE session_start,
		// so keep rowInvalidators and re-render them after reconstructing runs.
		if (event.reason !== "reload") {
			rowInvalidators.clear();
			rowStatesByCallId.clear();
		}
		reconstructFromBranch(ctx.sessionManager.getBranch());
		if (enabled) {
			ctx.ui.setHiddenThinkingLabel("");
		}
		if (event.reason === "reload") {
			invalidateAllRows();
		}
	});

	pi.on("session_tree", (_event, ctx) => {
		rowInvalidators.clear();
		rowStatesByCallId.clear();
		reconstructFromBranch(ctx.sessionManager.getBranch());
		if (enabled) {
			ctx.ui.setHiddenThinkingLabel("");
		}
	});

	pi.on("session_compact", (_event, ctx) => {
		reconstructFromBranch(ctx.sessionManager.getBranch());
		invalidateAllRows();
	});

	pi.on("session_shutdown", () => {
		resetRuns();
		rowInvalidators.clear();
		rowStatesByCallId.clear();
	});

	pi.on("message_start", (event) => {
		const role = (event.message as { role?: string } | undefined)?.role;
		if (role === "user" || role === "bashExecution") {
			currentRun = undefined;
			pendingThinking.clear();
			pendingStartAt = undefined;
			lastBoundaryAt = Date.now();
			liveAssistant = undefined;
		} else if (role === "custom") {
			if ((event.message as { display?: boolean }).display !== false) {
				currentRun = undefined;
				pendingThinking.clear();
				pendingStartAt = undefined;
				lastBoundaryAt = Date.now();
				liveAssistant = undefined;
			}
		} else if (role === "assistant") {
			syncLiveAssistant(event.message, false);
		}
	});

	pi.on("message_update", (event) => {
		const role = (event.message as { role?: string } | undefined)?.role;
		if (role === "assistant") {
			syncLiveAssistant(event.message, false);
		}
	});

	pi.on("message_end", (event) => {
		const role = (event.message as { role?: string } | undefined)?.role;
		if (role === "assistant") {
			syncLiveAssistant(event.message, true);
		} else if (role === "toolResult") {
			if (currentRun) {
				touchRunEnd(currentRun, extractMessageTimestamp(event.message) ?? Date.now());
				invalidateToolCall(currentRun.anchorId);
			}
		}
	});

	pi.on("tool_execution_start", (event) => {
		if (event.parentToolCallId) return;
		if (!toolCallToRun.has(event.toolCallId)) {
			const now = Date.now();
			currentRun ??= createRun(now, now);
			addToolCallToRun(currentRun, event.toolCallId, event.toolName);
			touchRunEnd(currentRun, now);
			invalidateToolCall(currentRun.anchorId);
		}
	});

	pi.registerCommand("collapse-tools", {
		description: "Toggle grouped 1-line tool & thinking summaries on or off",
		handler: async (args, ctx) => {
			const arg = args.trim().toLowerCase();
			if (arg === "on") enabled = true;
			else if (arg === "off") enabled = false;
			else enabled = !enabled;

			ctx.ui.setHiddenThinkingLabel(enabled ? "" : undefined);
			invalidateAllRows();
			ctx.ui.notify(
				enabled
					? "Collapsed tool runs: on (click summary or Ctrl+O to expand)"
					: "Collapsed tool runs: off",
				"info",
			);
		},
	});

	function buildExpandedNativeCall(
		toolName: string,
		native: ToolRenderers | undefined,
		args: unknown,
		theme: Theme,
		context: ToolRenderContext,
		row: RowState,
		expandedOverride: boolean,
	): Component {
		const nativeCall = renderNativeCall(toolName, native, args, theme, context, row, expandedOverride);
		const isNativeSelfShell =
			native?.renderShell === "self" || (toolName === "edit" && nativeCall instanceof Box);
		if (isNativeSelfShell) {
			return nativeCall;
		}
		const box = (row.box ??= new Box(context.outputPad, 1));
		box.setBgFn(getBoxBgFn(theme, context.isPartial, context.isError));
		box.setPaddingX(context.outputPad);
		box.clear();
		box.addChild(nativeCall);
		row.boxActive = true;
		return box;
	}

	pi.registerToolRenderer((toolName, next) => {
		const native = next();

		return {
			renderShell: "self",

			renderCall(args, theme, context) {
				rowInvalidators.set(context.toolCallId, context.invalidate);
				const row = getRowState(context.state as Record<PropertyKey, unknown>);
				rowStatesByCallId.set(context.toolCallId, row);
				row.boxActive = false;

				const run = toolCallToRun.get(context.toolCallId);

				// Ctrl+O collapsed back from globally expanded -> reset local expand state cleanly.
				if (row.lastGlobalExpanded && !context.expanded) {
					row.itemExpanded = false;
					if (run) {
						run.expanded = false;
						run.thinkingExpanded = false;
					}
				}
				row.lastGlobalExpanded = context.expanded;

				// Disabled or globally expanded (Ctrl+O): native rendering.
				if (!enabled || context.expanded) {
					return buildExpandedNativeCall(toolName, native, args, theme, context, row, context.expanded);
				}

				// Standalone / HTML export fallback when not part of a tracked run.
				if (!run) {
					clearNativeTimer(row);
					const stub = (row.stub ??= new StubLine());
					const { prefix, suffix } = formatItemStubParts(
						toolName,
						args,
						theme,
						context.isPartial,
						context.isError,
						row.lastStat,
					);
					stub.update(prefix, suffix, context.outputPad);
					return stub;
				}

				const isAnchor = run.anchorId === context.toolCallId;

				// Level 0: Run collapsed -> anchor renders 1-line highlighted summary; all other calls render 0 lines.
				if (!run.expanded) {
					clearNativeTimer(row);
					if (!isAnchor) {
						return (row.empty ??= new Container());
					}
					const header = (row.headerLine ??= new StubLine());
					const { prefix, suffix } = formatRunSummaryParts(run, theme);
					header.update(prefix, suffix, context.outputPad, theme.getBgAnsi("toolPendingBg"));
					return leftClickRegion(header, () => toggleRunExpanded(run));
				}

				// Level 1 / 2: Run expanded -> show header + thinking toggle on anchor, and individual stubs/expanded items.
				const toggleItem = () => {
					row.itemExpanded = !row.itemExpanded;
					context.invalidate();
				};

				let itemComponent: Component;
				if (row.itemExpanded) {
					const expandedComp = buildExpandedNativeCall(toolName, native, args, theme, context, row, true);
					itemComponent = leftClickRegion(expandedComp, toggleItem);
				} else {
					clearNativeTimer(row);
					const stub = (row.stub ??= new StubLine());
					const { prefix, suffix } = formatItemStubParts(
						toolName,
						args,
						theme,
						context.isPartial,
						context.isError,
						row.lastStat,
					);
					stub.update(prefix, suffix, context.outputPad + 2);
					itemComponent = leftClickRegion(stub, toggleItem);
				}

				if (!isAnchor) {
					return itemComponent;
				}

				const container = (row.anchorContainer ??= new Container());
				container.clear();

				const header = (row.headerLine ??= new StubLine());
				const { prefix, suffix } = formatRunSummaryParts(run, theme);
				header.update(prefix, suffix, context.outputPad, theme.getBgAnsi("toolPendingBg"));
				container.addChild(leftClickRegion(header, () => toggleRunExpanded(run)));

				const thinking = runThinkingSummary(run);
				if (thinking.tokens > 0 || thinking.texts.length > 0 || thinking.hasRedacted) {
					const tokenLabel = thinking.tokens > 0 ? ` (${formatTokenCount(thinking.tokens)})` : "";
					const thinkingStub = (row.thinkingLine ??= new StubLine());
					if (thinking.texts.length > 0) {
						const glyph = theme.fg("dim", run.thinkingExpanded ? "▾" : "▸");
						thinkingStub.update(
							`${glyph} ${theme.fg("muted", "thinking")}${theme.fg("dim", tokenLabel)}`,
							"",
							context.outputPad + 2,
						);
						container.addChild(
							leftClickRegion(thinkingStub, () => {
								run.thinkingExpanded = !run.thinkingExpanded;
								invalidateToolCall(run.anchorId);
							}),
						);
						if (run.thinkingExpanded) {
							const body = thinking.texts.join("\n\n");
							container.addChild(
								new Text(theme.italic(theme.fg("thinkingText", body)), context.outputPad + 4, 0),
							);
						}
					} else {
						thinkingStub.update(
							theme.fg("dim", `thinking${tokenLabel}, redacted`),
							"",
							context.outputPad + 2,
						);
						container.addChild(thinkingStub);
					}
				}

				if (row.itemExpanded) {
					container.addChild(new Spacer(1));
				}
				container.addChild(itemComponent);
				return container;
			},

			renderResult(result, options, theme, context) {
				rowInvalidators.set(context.toolCallId, context.invalidate);
				const row = getRowState(context.state as Record<PropertyKey, unknown>);
				rowStatesByCallId.set(context.toolCallId, row);
				row.lastStat = extractResultStat(toolName, context.args, result, context.isError, options.isPartial);

				const run = toolCallToRun.get(context.toolCallId);
				const effectiveExpanded = !enabled || options.expanded || (!!run?.expanded && row.itemExpanded);

				if (!effectiveExpanded) {
					clearNativeTimer(row);
					// Refresh stub text with updated result stat / error glyph when visible.
					if (!run || run.expanded) {
						const stub = (row.stub ??= new StubLine());
						const { prefix, suffix } = formatItemStubParts(
							toolName,
							context.args,
							theme,
							options.isPartial,
							context.isError,
							row.lastStat,
						);
						stub.update(prefix, suffix, run ? context.outputPad + 2 : context.outputPad);
					}
					return (row.empty ??= new Container());
				}

				const expandFlag = options.expanded || (!!run?.expanded && row.itemExpanded);
				const nativeResult = renderNativeResult(native, result, options, theme, context, row, expandFlag);

				if (row.boxActive && row.box) {
					row.box.setBgFn(getBoxBgFn(theme, options.isPartial, context.isError));
					if (nativeResult) {
						row.box.addChild(nativeResult);
					}
					return (row.empty ??= new Container());
				}

				if (!nativeResult) {
					return (row.empty ??= new Container());
				}

				// For self-shell tools (like edit) expanded via item click, keep result clickable to collapse.
				if (enabled && !options.expanded && run?.expanded && row.itemExpanded) {
					return leftClickRegion(nativeResult, () => {
						row.itemExpanded = false;
						context.invalidate();
					});
				}

				return nativeResult;
			},
		};
	});
}
