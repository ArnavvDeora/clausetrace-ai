export interface LlmMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface LlmRequest {
  /** Names the caller in logs, and keys scripted replies in FakeLlm. */
  tag: string;
  messages: LlmMessage[];
  maxTokens?: number;
  json?: boolean;
}

export interface LlmResponse {
  text: string;
  provider: string;
}

export interface Llm {
  complete(req: LlmRequest): Promise<LlmResponse>;
}

export interface LlmProvider {
  readonly name: string;
  complete(req: LlmRequest, signal: AbortSignal): Promise<string>;
}

export class ProviderError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
    readonly retryAfterMs: number | null,
  ) {
    super(message);
    this.name = 'ProviderError';
  }
}

/** Every configured provider failed. Callers degrade; they never crash the meeting. */
export class LlmUnavailableError extends Error {
  constructor(readonly failures: string[]) {
    super(`no language model answered: ${failures.join('; ')}`);
    this.name = 'LlmUnavailableError';
  }
}

export class LlmInvalidOutputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LlmInvalidOutputError';
  }
}
