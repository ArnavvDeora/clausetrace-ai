# Phase 5e — Local providers: no incident content leaves the deployment

**Status:** design
**Spec sections:** §6 (egress control), §10.1 (demo-day fallback ladder), acceptance criterion 10

## What is being claimed

> "The system runs end-to-end with `LLM_PROVIDER=ollama` and `ASR_PROVIDER=faster-whisper`,
> with no incident content leaving the deployment."

Today neither value is accepted anywhere. `makeTranscriber` throws on anything but
`stub` and `deepgram`; `chooseGenerator` picks Groq or the template and knows nothing
about a local model. The claim is currently false in the plainest way: the flags do
not exist.

§6 also says this row "is not only a privacy control — it is the on-prem product
story, and it is exercised continuously as the demo fallback rather than being
untested contingency code." That sets the bar: the local path has to be built the way
the hosted one is, with the same tests, not sketched as a contingency.

## What is actually different about local

Very little, on the LLM side. Ollama serves the OpenAI chat-completions API at
`/v1/chat/completions`, which is the same API Groq serves and the same one both of our
clients already speak. The clients are not Groq clients; they are OpenAI-compatible
clients that have only ever been pointed at Groq. **They get renamed to say so**, and
the provider becomes configuration:

| | hosted | local |
|---|---|---|
| base URL | `https://api.groq.com/openai/v1` | `http://127.0.0.1:11434/v1` |
| model | `openai/gpt-oss-120b` | `llama3.1:8b` |
| key | required | not required |

The rename is churn, and it buys the thing that matters here: a reader deciding
whether incident text leaves the building should not have to know that a class called
`GroqPostmortemGenerator` is what runs when the provider is Ollama.

ASR is genuinely different. Deepgram streams over a websocket and returns interim
results; `faster-whisper` (via a local server exposing OpenAI's
`/v1/audio/transcriptions`) takes a complete audio file and returns text. So the local
transcriber **buffers**: it accumulates PCM into fixed windows, wraps each in a WAV
header, posts it, and emits one final segment per window.

That is a real degradation and the design says so rather than hiding it:

- **No interim results.** The transcript appears a window at a time instead of
  growing word by word.
- **Latency is the window length, not 300 ms.** A four-second window means a segment
  lands up to four seconds after the words were said, against §2.4's 300 ms for
  Deepgram.
- **Utterance boundaries are arbitrary.** A sentence spanning a window boundary
  becomes two segments. Deepgram's `speech_final` knows where sentences end; a fixed
  window does not.

Four seconds is chosen against the alternative of one: Whisper's accuracy falls off
sharply on very short clips because it has no context to disambiguate with, and
technical identifiers — the words this product exists to catch — are exactly what
suffers. Four seconds of context for four seconds of delay is the trade, and it is
the demo fallback rather than the demo.

## Egress, made checkable

The claim in §6 is about where bytes go, and a claim about where bytes go should be a
test rather than a paragraph. With both providers set to local:

- no Deepgram client is constructed, and no `wss://api.deepgram.com` URL is formed;
- no hosted LLM client is constructed, and no `api.groq.com` URL is formed;
- the defaults for both local providers are loopback addresses.

That last one is the honest limit of what a test can prove: an operator who points
`OLLAMA_BASE_URL` at someone else's server has left the deployment, and no test can
stop them. What the test does establish is that **the default local build talks only
to localhost**, which is the claim actually being made.

## Interfaces

```ts
// packages/nlp — renamed, provider-agnostic
export class OpenAiCompatibleEntityExtractor implements EntityExtractor { … }
export class OpenAiCompatiblePostmortemGenerator implements PostmortemGenerator { … }

// apiKey becomes optional: Ollama needs no authorization header, and sending
// `Bearer undefined` is how you get a confusing 401 from a server that has no auth.
export interface OpenAiCompatibleOptions {
  apiKey?: string;
  model?: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}

// apps/ingest-worker
export class FasterWhisperTranscriber implements AudioTranscriber {
  constructor(opts: { baseUrl?: string; model?: string; windowMs?: number; fetchImpl?: typeof fetch });
}

// packages/shared — a WAV header for a PCM window, which both the worker and its
// tests need to agree on byte for byte
export function pcmToWav(pcm: Uint8Array, sampleRate?: number): Uint8Array;
```

`chooseGenerator(env)` gains an `ollama` branch and keeps its existing precedence:
the template fallback still catches everything, so an unreachable local model
produces a document exactly as an unreachable hosted one does.

## Testing

- **`pcmToWav`** — the 44-byte canonical header, little-endian sizes, `data` chunk
  length matching the payload. A wrong header is a file the server rejects with a
  message about format, which is a slow thing to debug from the other end.
- **`FasterWhisperTranscriber`** against a fake HTTP server: one window in, one
  segment out; a partial final window is still flushed at end of stream; segments
  carry the speaker and a monotonic external id; a server error drops that window
  and keeps the stream alive; the request is `multipart/form-data` with the model
  name and a `.wav` file part.
- **The extractor and generator** — their existing suites, renamed, plus: no
  `authorization` header when no key is configured.
- **The factories** — `ASR_PROVIDER=faster-whisper` and `LLM_PROVIDER=ollama` build
  the local implementations; unknown values still throw by name.
- **Egress** — with both set local, the constructed base URLs are loopback and no
  hosted client is built.

## Out of scope

Streaming ASR from a local model — `whisper_streaming` and friends exist, and wiring
one is a project rather than a phase. Speaker diarisation locally: Deepgram's
per-speaker streams come from Discord's per-user audio, which the WAV path does not
have either, so the local transcriber labels segments with whatever speaker the PCM
chunk carried and does not attempt to split them.

Installing the software. This phase makes the code paths real and tested; the
end-to-end run needs Ollama and a faster-whisper server on the machine, and the
README gets the two commands that put them there.
