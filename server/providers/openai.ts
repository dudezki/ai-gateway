// Any OpenAI-compatible server (vLLM, LM Studio, llama.cpp server, OpenRouter, a hosted OpenAI-compatible
// API). The base URL includes the version path, for example https://api.example.com/v1.
import { upstreamHeaders, UpstreamError, type Adapter } from './types.ts';

export const openaiCompatible: Adapter = {
  chat(provider, body, signal) {
    return fetch(`${provider.baseUrl}/chat/completions`, {
      method: 'POST', headers: upstreamHeaders(provider), body: JSON.stringify(body), signal, redirect: 'error',
    });
  },
  async listModels(provider, signal) {
    const response = await fetch(`${provider.baseUrl}/models`, { headers: upstreamHeaders(provider), signal, redirect: 'error' });
    if (!response.ok) throw new UpstreamError(response.status, `The provider answered ${response.status} when listing models.`);
    const data = await response.json() as { data?: { id?: string; owned_by?: string }[] };
    return (data.data ?? []).flatMap((item) => item.id ? [{ id: item.id, details: { ownedBy: item.owned_by } }] : []);
  },
};
