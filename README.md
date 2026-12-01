# pi-tps-meter

Tokens-per-second and time-to-first-token meter for [Pi](https://pi.dev) and [Gentle Shell](https://github.com/Gentleman-Programming/gentle-shell).

After every model response, the status bar shows how fast that response was generated:

```text
⚡ 84.2 t/s · 1.3s TTFT · 🧠 40%
```

- **t/s**: output tokens per second of the last response.
- **TTFT**: time from sending the request to the first streamed token.
- **🧠**: share of the output that was reasoning, when the provider reports it.
- **e2e**: appears after the rate when it was measured end to end (see below).

`/tps` lists the session averages per model, with streamed and end-to-end responses kept apart:

```text
deepseek-v4-flash: 212.4 t/s stream (14) · 61.0 t/s e2e (2) · 31% reasoning · 18230 tokens
claude-sonnet-5-5: — stream (0) · 118.7 t/s e2e (9) · 9120 tokens
```

## Install

```bash
gentle-shell install git:github.com/hectormr206/pi-tps-meter
# or, with plain Pi
pi install git:github.com/hectormr206/pi-tps-meter
```

Restart the session. To try it once without installing: `gentle-shell -e git:github.com/hectormr206/pi-tps-meter`.

## Why not just tokens divided by time

Dividing output tokens by the time since the first chunk works only when the provider streams tokens as it generates them. Three common cases break that and inflate the number, sometimes past 1,000 t/s:

| Case | What happens | What the meter does |
| --- | --- | --- |
| Buffered reply | The provider sends the whole answer in one burst (few chunks, or under a second). | Measures end to end. |
| Hidden reasoning | The model reasons out of sight, then streams a short summary; the chunks carry far fewer characters than the reported tokens. | Measures end to end. |
| Late burst | A long silence, then everything in a second or two. Measured case: 21 s of silence, then 2,060 tokens in 1.9 s, which reads as 1,084 t/s. | Measures end to end: the stream has to last at least a quarter of the silence before it. |

A response counts as **streamed** only when the streaming window is at least 1 s, has at least 10 chunks, carries at least half of the reported tokens as visible text, and lasts at least a quarter of the wait before it. Then the rate is tokens over that window.

Otherwise the rate is tokens over the whole request and the status shows `e2e`. End to end includes prompt processing, so it is a floor for the real generation speed, not an estimate of it.

Some providers relay another agent and hand over grouped chunks faster than the model generates them even when the stream looks normal. Those are always measured end to end. The default list is `claude-bridge`; change it with `PI_TPS_E2E_PROVIDERS`.

## How it differs from Gentle Shell's built-in TPS line

Gentle Shell prints a line after each agent run, such as `TPS 78.8 tok/s. out 3,391, in 8, cache r/w ..., total ..., 43.0s`. The two measure different things, so the numbers do not match:

| | Built-in TPS line | pi-tps-meter |
| --- | --- | --- |
| Unit measured | The whole agent run, all its model calls added up | One model response |
| Time used | Whole run, including the time tools take to execute | Streaming window, or the request when it did not really stream |
| TTFT | No | Yes |
| Streamed versus end to end | No | Yes |
| Reasoning share | No | Yes, when reported |
| Session averages per model | No | `/tps` |
| Input and cache token totals | Yes | No |

Use the built-in line for token totals per run, and this meter for how fast a model generates.

## Configuration

| Variable | Effect |
| --- | --- |
| `PI_TPS_LOG=/path/file.jsonl` | Appends one JSON line per response: `at`, `provider`, `model`, `tokens`, `reasoning`, `ms`, `ttft`, `tps`, `e2e`, `deltas`, `streamedChars`. Useful for benchmarks. |
| `PI_TPS_E2E_PROVIDERS=a,b` | Providers always measured end to end. Replaces the default (`claude-bridge`); an empty value means none. |

## Limits

- Output tokens come from the provider's own usage report. A provider that reports none shows nothing.
- The hidden-reasoning check estimates four characters per token. It only decides between streamed and end to end; it is never used for the rate.
- A model that streams very few tokens (under a second, or under ten chunks) is always shown end to end.
- The meter covers the session it runs in. Subagents run in their own sessions and are not shown in the parent's status bar.

## Development

```bash
npm test   # Node 22.6 or newer; no dependencies
```

The calculation lives in `lib/measure.ts`, has no Pi imports, and is covered by `tests/measure.test.ts`.

## License

MIT
