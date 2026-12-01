// Pure speed calculation for one assistant response. No Pi imports, so it runs under plain Node.

/** What the extension observed while one assistant message was produced. Times are epoch ms. */
export interface ResponseSample {
	/** When Pi sent the request (`message.timestamp`); 0 when unknown. */
	start: number;
	/** When the first streamed text, thinking or tool-call chunk arrived; 0 when nothing streamed. */
	firstToken: number;
	/** When the message ended. */
	end: number;
	/** Streamed chunks seen. */
	deltas: number;
	/** Characters carried by those chunks. */
	streamedChars: number;
	/** Output tokens the provider reported (reasoning included). */
	tokens: number;
	/** Reasoning tokens the provider reported, or 0 when it does not report them. */
	reasoning: number;
	provider?: string;
}

export interface Speed {
	/** Output tokens per second. */
	tps: number;
	/** Milliseconds the rate is measured over. */
	ms: number;
	/** Time to first token, in milliseconds. */
	ttftMs: number;
	/** true: measured over the streaming window. false: end to end, a floor for the real speed. */
	streamed: boolean;
	tokens: number;
	reasoning: number;
}

export interface MeasureOptions {
	/** Providers whose chunk timing never reflects generation speed; always measured end to end. */
	endToEndProviders?: ReadonlySet<string>;
}

/** A stream shorter than this says nothing about speed. */
export const MIN_STREAM_MS = 1000;
/** Fewer chunks than this is a burst, not a stream. */
export const MIN_DELTAS = 10;
/** Rough characters per token; only used to notice hidden reasoning. */
export const CHARS_PER_TOKEN = 4;
/** The visible stream has to carry at least this share of the reported tokens. */
export const VISIBLE_RATIO = 0.5;
/** A stream has to last at least 1/BURST_RATIO of the silence before it. */
export const BURST_RATIO = 4;
/** Relays that hand over grouped chunks faster than the model generates them. */
export const DEFAULT_END_TO_END_PROVIDERS: ReadonlySet<string> = new Set(["claude-bridge"]);

/**
 * Speed of one response, or undefined when there is nothing to measure.
 *
 * The streaming window (first chunk to end) is the honest measure of generation speed, but only
 * when the provider really streamed. Three cases make that window meaningless, and each one
 * inflates the rate when divided by it:
 * - the reply was buffered and sent in one burst (few chunks, or a very short window);
 * - hidden reasoning was generated before a short visible summary streamed (the chunks carry
 *   far fewer characters than the reported tokens);
 * - a long silence was followed by a burst spread over a second or two.
 * In those cases, and for providers listed as end to end, the rate is tokens over the whole
 * request. That includes prompt processing, so it is a floor for the real speed.
 */
export function measure(sample: ResponseSample, options: MeasureOptions = {}): Speed | undefined {
	const { end, firstToken, tokens } = sample;
	const start = sample.start > 0 && sample.start <= end ? sample.start : firstToken || end;
	const window = firstToken ? end - firstToken : 0;
	const ttftMs = (firstToken || end) - start;
	const endToEnd = options.endToEndProviders ?? DEFAULT_END_TO_END_PROVIDERS;
	const streamed =
		!(sample.provider !== undefined && endToEnd.has(sample.provider)) &&
		window >= MIN_STREAM_MS &&
		sample.deltas >= MIN_DELTAS &&
		sample.streamedChars / CHARS_PER_TOKEN >= tokens * VISIBLE_RATIO &&
		window * BURST_RATIO >= ttftMs;
	const ms = streamed ? window : end - start;
	if (tokens <= 0 || ms <= 0) return undefined;
	return {
		tps: (tokens * 1000) / ms,
		ms,
		ttftMs,
		streamed,
		tokens,
		reasoning: Math.min(Math.max(sample.reasoning, 0), tokens),
	};
}

/** Status-bar text for one response, for example `⚡ 84.2 t/s · 1.3s TTFT · 🧠 40%`. */
export function formatStatus(speed: Speed): string {
	const kind = speed.streamed ? "" : " e2e";
	const thinking = speed.reasoning > 0 ? ` · 🧠 ${Math.round((speed.reasoning * 100) / speed.tokens)}%` : "";
	return `⚡ ${speed.tps.toFixed(1)} t/s${kind} · ${(speed.ttftMs / 1000).toFixed(1)}s TTFT${thinking}`;
}

interface Bucket {
	n: number;
	tokens: number;
	ms: number;
}

interface ModelStats {
	stream: Bucket;
	e2e: Bucket;
	output: number;
	reasoning: number;
}

/** Per-model totals for a session. Streamed and end-to-end responses are kept apart. */
export class SessionStats {
	readonly #models = new Map<string, ModelStats>();

	get size(): number {
		return this.#models.size;
	}

	add(model: string, speed: Speed): void {
		const stats = this.#models.get(model) ?? {
			stream: { n: 0, tokens: 0, ms: 0 },
			e2e: { n: 0, tokens: 0, ms: 0 },
			output: 0,
			reasoning: 0,
		};
		const bucket = speed.streamed ? stats.stream : stats.e2e;
		bucket.n += 1;
		bucket.tokens += speed.tokens;
		bucket.ms += speed.ms;
		stats.output += speed.tokens;
		stats.reasoning += speed.reasoning;
		this.#models.set(model, stats);
	}

	/** One line per model, for example `m: 84.2 t/s stream (3) · — e2e (0) · 1200 tokens`. */
	lines(): string[] {
		const rate = (b: Bucket) => (b.n ? `${((b.tokens * 1000) / b.ms).toFixed(1)} t/s` : "—");
		return [...this.#models].map(([model, s]) =>
			[
				`${model}: ${rate(s.stream)} stream (${s.stream.n}) · ${rate(s.e2e)} e2e (${s.e2e.n})`,
				...(s.reasoning > 0 ? [`${Math.round((s.reasoning * 100) / s.output)}% reasoning`] : []),
				`${s.output} tokens`,
			].join(" · "),
		);
	}
}
