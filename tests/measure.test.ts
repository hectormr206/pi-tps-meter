import assert from "node:assert/strict";
import { test } from "node:test";
import { formatStatus, measure, SessionStats } from "../lib/measure.ts";

const T0 = 1_000_000;
const base = { start: T0, reasoning: 0, provider: "some-provider" };

test("a real stream is measured over the streaming window", () => {
	// 1 s to first token, then 400 tokens over 4 s in 80 chunks.
	const speed = measure({ ...base, firstToken: T0 + 1000, end: T0 + 5000, deltas: 80, streamedChars: 1600, tokens: 400 });
	assert.deepEqual(speed, { tps: 100, ms: 4000, ttftMs: 1000, streamed: true, tokens: 400, reasoning: 0 });
});

test("a buffered reply sent in one burst is measured end to end", () => {
	// 21 s of silence, then 2060 tokens in 1.9 s: the window alone would read 1084 t/s.
	const speed = measure({ ...base, firstToken: T0 + 21_000, end: T0 + 22_900, deltas: 60, streamedChars: 8240, tokens: 2060 });
	assert.equal(speed?.streamed, false);
	assert.equal(speed?.ms, 22_900);
	assert.equal(speed?.tps.toFixed(1), "90.0");
});

test("a stream shorter than one second is measured end to end", () => {
	const speed = measure({ ...base, firstToken: T0 + 500, end: T0 + 1400, deltas: 40, streamedChars: 800, tokens: 200 });
	assert.equal(speed?.streamed, false);
	assert.equal(speed?.ms, 1400);
});

test("fewer than ten chunks is measured end to end", () => {
	const speed = measure({ ...base, firstToken: T0 + 500, end: T0 + 4500, deltas: 9, streamedChars: 1600, tokens: 400 });
	assert.equal(speed?.streamed, false);
});

test("hidden reasoning before a short visible summary is measured end to end", () => {
	// 1000 tokens reported, but the chunks carry only about 100 tokens of text.
	const speed = measure({ ...base, firstToken: T0 + 2000, end: T0 + 6000, deltas: 30, streamedChars: 400, tokens: 1000, reasoning: 900 });
	assert.equal(speed?.streamed, false);
	assert.equal(speed?.reasoning, 900);
});

test("a long prefill followed by a real stream still counts as streamed", () => {
	// 5 s of silence, 2 s of stream: 2 * 4 >= 5.
	const speed = measure({ ...base, firstToken: T0 + 5000, end: T0 + 7000, deltas: 50, streamedChars: 800, tokens: 200 });
	assert.equal(speed?.streamed, true);
	assert.equal(speed?.tps, 100);
});

test("an end-to-end provider is never measured over the window", () => {
	const sample = { ...base, firstToken: T0 + 1000, end: T0 + 5000, deltas: 80, streamedChars: 1600, tokens: 400 };
	assert.equal(measure({ ...sample, provider: "claude-bridge" })?.streamed, false);
	assert.equal(measure({ ...sample, provider: "claude-bridge" }, { endToEndProviders: new Set() })?.streamed, true);
	assert.equal(measure(sample, { endToEndProviders: new Set(["some-provider"]) })?.streamed, false);
});

test("a response without streamed chunks is measured end to end with the full time as TTFT", () => {
	const speed = measure({ ...base, firstToken: 0, end: T0 + 3000, deltas: 0, streamedChars: 0, tokens: 150 });
	assert.deepEqual(speed, { tps: 50, ms: 3000, ttftMs: 3000, streamed: false, tokens: 150, reasoning: 0 });
});

test("an unknown or future start falls back to the first token", () => {
	const sample = { ...base, firstToken: T0 + 1000, end: T0 + 5000, deltas: 80, streamedChars: 1600, tokens: 400 };
	assert.equal(measure({ ...sample, start: 0 })?.ttftMs, 0);
	assert.equal(measure({ ...sample, start: T0 + 9000 })?.ttftMs, 0);
});

test("nothing is reported without output tokens or elapsed time", () => {
	assert.equal(measure({ ...base, firstToken: T0 + 1000, end: T0 + 5000, deltas: 80, streamedChars: 1600, tokens: 0 }), undefined);
	assert.equal(measure({ ...base, firstToken: 0, end: T0, deltas: 0, streamedChars: 0, tokens: 10 }), undefined);
});

test("reasoning is clamped to the output tokens", () => {
	const speed = measure({ ...base, firstToken: T0 + 1000, end: T0 + 5000, deltas: 80, streamedChars: 1600, tokens: 400, reasoning: 999 });
	assert.equal(speed?.reasoning, 400);
});

test("the status line marks end-to-end rates and shows the reasoning share", () => {
	assert.equal(formatStatus({ tps: 84.24, ms: 4000, ttftMs: 1340, streamed: true, tokens: 400, reasoning: 0 }), "⚡ 84.2 t/s · 1.3s TTFT");
	assert.equal(formatStatus({ tps: 99.7, ms: 34_000, ttftMs: 9200, streamed: false, tokens: 3391, reasoning: 1356 }), "⚡ 99.7 t/s e2e · 9.2s TTFT · 🧠 40%");
});

test("session averages keep streamed and end-to-end responses apart", () => {
	const stats = new SessionStats();
	assert.equal(stats.size, 0);
	stats.add("m", { tps: 100, ms: 4000, ttftMs: 1000, streamed: true, tokens: 400, reasoning: 0 });
	stats.add("m", { tps: 50, ms: 2000, ttftMs: 500, streamed: true, tokens: 100, reasoning: 0 });
	stats.add("m", { tps: 20, ms: 10_000, ttftMs: 8000, streamed: false, tokens: 200, reasoning: 70 });
	stats.add("other", { tps: 10, ms: 1000, ttftMs: 1000, streamed: false, tokens: 10, reasoning: 0 });
	assert.deepEqual(stats.lines(), [
		"m: 83.3 t/s stream (2) · 20.0 t/s e2e (1) · 10% reasoning · 700 tokens",
		"other: — stream (0) · 10.0 t/s e2e (1) · 10 tokens",
	]);
});
