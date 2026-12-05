// Ollama, local or Ollama Cloud (https://ollama.com with an API key from ollama.com/settings/keys).
// Chat goes to Ollama's OpenAI-compatible /v1/chat/completions, which handles streaming, tools, JSON mode and
// images itself; models come from the native /api/tags, which carries size and family details.
import { upstreamHeaders, UpstreamError, type Adapter, type ProviderConfig } from './types.ts';

// Accept the address with or without a trailing /v1 or /api.
export const ollamaRoot = (baseUrl: string) => baseUrl.replace(/\/+$/, '').replace(/\/(v1|api)$/, '');

type Tag = { name?: string; model?: string; size?: number; modified_at?: string;
  details?: { family?: string; parameter_size?: string; quantization_level?: string } };

export const ollama: Adapter = {
  chat(provider, body, signal) {
    return fetch(`${ollamaRoot(provider.baseUrl)}/v1/chat/completions`, {
      method: 'POST', headers: upstreamHeaders(provider), body: JSON.stringify(body), signal, redirect: 'error',
    });
  },
  async listModels(provider: ProviderConfig, signal) {
    const response = await fetch(`${ollamaRoot(provider.baseUrl)}/api/tags`, { headers: upstreamHeaders(provider), signal, redirect: 'error' });
    if (!response.ok) throw new UpstreamError(response.status, `Ollama answered ${response.status} when listing models.`);
    const data = await response.json() as { models?: Tag[] };
    return (data.models ?? []).flatMap((tag) => {
      const id = tag.model ?? tag.name;
      if (!id) return [];
      return [{ id, details: {
        family: tag.details?.family, parameterSize: tag.details?.parameter_size,
        quantization: tag.details?.quantization_level, sizeBytes: tag.size, modifiedAt: tag.modified_at,
      } }];
    });
  },
};
