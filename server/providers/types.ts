// The provider boundary. A provider type only has to say how to send an OpenAI-format chat request and how
// to list its models; keys, limits, logging and streaming are the gateway's. Add a type by writing an
// adapter and registering it in ./index.ts (and in the providers.type check in db/schema.sql).
export type ProviderType = 'ollama' | 'openai';

export interface ProviderConfig {
  id: string;
  name: string;
  type: ProviderType;
  baseUrl: string;
  apiKey?: string;
  headers?: Record<string, string>;
  timeoutMs: number;
}

export interface UpstreamModel {
  id: string;
  details: Record<string, unknown>;
}

export interface Adapter {
  // POSTs an OpenAI chat completion body (model already set to the upstream name) and returns the raw
  // response: JSON, or text/event-stream when body.stream is true.
  chat(provider: ProviderConfig, body: Record<string, unknown>, signal: AbortSignal): Promise<Response>;
  listModels(provider: ProviderConfig, signal: AbortSignal): Promise<UpstreamModel[]>;
}

export function upstreamHeaders(provider: ProviderConfig, json = true): Record<string, string> {
  return {
    ...provider.headers,
    accept: json ? 'application/json' : '*/*',
    ...(json ? { 'content-type': 'application/json' } : {}),
    ...(provider.apiKey ? { authorization: `Bearer ${provider.apiKey}` } : {}),
  };
}

export class UpstreamError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}
