import { ollama } from './ollama.ts';
import { openaiCompatible } from './openai.ts';
import type { Adapter, ProviderType } from './types.ts';

export const adapters: Record<ProviderType, Adapter> = { ollama, openai: openaiCompatible };
export const providerTypes = Object.keys(adapters) as ProviderType[];
