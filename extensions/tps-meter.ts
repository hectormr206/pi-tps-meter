// Tokens-per-second meter for Pi and Gentle Shell.
//
// After every model response the status bar shows its output speed and time to first token,
// for example `⚡ 84.2 t/s · 1.3s TTFT · 🧠 40%`. `/tps` lists per-model averages for the session.
// The rules that decide between a streamed and an end-to-end (`e2e`) rate are in ../lib/measure.ts.
//
// Environment:
//   PI_TPS_LOG=/path/file.jsonl     append one JSON line per response (for benchmarks)
//   PI_TPS_E2E_PROVIDERS=a,b        providers always measured end to end (default: claude-bridge)

import { appendFileSync } from "node:fs";
import { DEFAULT_END_TO_END_PROVIDERS, formatStatus, measure, SessionStats } from "../lib/measure.ts";

const STREAM_EVENTS = new Set(["text_delta", "thinking_delta", "toolcall_delta"]);

function endToEndProviders(env: NodeJS.ProcessEnv): ReadonlySet<string> {
	const raw = env.PI_TPS_E2E_PROVIDERS;
	if (raw === undefined) return DEFAULT_END_TO_END_PROVIDERS;
	return new Set(raw.split(",").map((name) => name.trim()).filter(Boolean));
}

// Pi's extension API is typed loosely here on purpose: the meter only reads a few event fields,
// and avoiding the type import keeps the package free of a build step and a peer dependency.
// biome-ignore lint/suspicious/noExplicitAny: see above
export default function tpsMeter(pi: any): void {
	const providers = endToEndProviders(process.env);
	const stats = new SessionStats();
	let firstToken = 0;
	let deltas = 0;
	let streamedChars = 0;

	// message_start only resets the counters. It is not the start of the clock: some providers
	// emit it when the first content arrives, not when the request is sent.
	// biome-ignore lint/suspicious/noExplicitAny: Pi event payload
	pi.on("message_start", (event: any) => {
		if (event?.message?.role !== "assistant") return;
		firstToken = 0;
		deltas = 0;
		streamedChars = 0;
	});

	// biome-ignore lint/suspicious/noExplicitAny: Pi event payload
	pi.on("message_update", (event: any) => {
		const update = event?.assistantMessageEvent;
		if (!STREAM_EVENTS.has(update?.type)) return;
		if (!firstToken) firstToken = Date.now();
		deltas += 1;
		if (typeof update.delta === "string") streamedChars += update.delta.length;
	});

	// biome-ignore lint/suspicious/noExplicitAny: Pi event payload
	pi.on("message_end", (event: any, ctx: any) => {
		const message = event?.message;
		if (message?.role !== "assistant") return;
		const end = Date.now();
		const speed = measure(
			{
				start: typeof message.timestamp === "number" ? message.timestamp : 0,
				firstToken,
				end,
				deltas,
				streamedChars,
				tokens: message.usage?.output ?? 0,
				reasoning: typeof message.usage?.reasoning === "number" ? message.usage.reasoning : 0,
				provider: message.provider,
			},
			{ endToEndProviders: providers },
		);
		if (!speed) return;
		const model = message.model ?? "?";
		stats.add(model, speed);

		try {
			ctx?.ui?.setStatus?.("tps", formatStatus(speed));
		} catch {
			// The status bar is cosmetic; a host without one must not break the turn.
		}
		const logPath = process.env.PI_TPS_LOG;
		if (!logPath) return;
		try {
			appendFileSync(
				logPath,
				`${JSON.stringify({
					at: new Date(end).toISOString(),
					provider: message.provider,
					model,
					tokens: speed.tokens,
					reasoning: speed.reasoning,
					ms: speed.ms,
					ttft: speed.ttftMs,
					tps: Number(speed.tps.toFixed(2)),
					e2e: !speed.streamed,
					deltas,
					streamedChars,
				})}\n`,
			);
		} catch {
			// An unwritable log path must not break the turn either.
		}
	});

	pi.registerCommand("tps", {
		description: "Average tokens/s per model in this session (streamed and e2e apart)",
		// biome-ignore lint/suspicious/noExplicitAny: Pi command context
		handler: async (_args: unknown, ctx: any) => {
			if (stats.size === 0) return ctx.ui.notify("No model responses measured yet.", "info");
			ctx.ui.notify(stats.lines().join("\n"), "info");
		},
	});
}
