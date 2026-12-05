// Fetch wrapper for the admin API. Writes carry the x-gateway-admin header the server requires (CSRF guard).
import { ref } from 'vue';

export const signedIn = ref<boolean | null>(null);

export class ApiError extends Error {
  status: number; code: string;
  constructor(status: number, code: string, message: string) { super(message); this.status = status; this.code = code; }
}

export async function api<T = unknown>(path: string, options: { method?: string; body?: unknown } = {}): Promise<T> {
  const response = await fetch(`/api/admin${path}`, {
    method: options.method ?? 'GET',
    credentials: 'same-origin',
    headers: { 'x-gateway-admin': '1', ...(options.body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = (data as { error?: { code?: string; message?: string } }).error ?? {};
    if (response.status === 401 && error.code === 'not_signed_in') signedIn.value = false;
    throw new ApiError(response.status, error.code ?? 'error', error.message ?? `Request failed (${response.status})`);
  }
  return data as T;
}

export const errorText = (error: unknown) => error instanceof Error ? error.message : 'Something went wrong.';

const numberFormat = new Intl.NumberFormat();
export const fmt = (value: number | null | undefined) => value === null || value === undefined ? '—' : numberFormat.format(value);
export const compact = (value: number) => new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(value);

export function ago(value: string | null | undefined) {
  if (!value) return 'never';
  const seconds = Math.round((Date.now() - new Date(value).getTime()) / 1000);
  const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
  if (Math.abs(seconds) < 60) return rtf.format(-seconds, 'second');
  if (Math.abs(seconds) < 3600) return rtf.format(-Math.round(seconds / 60), 'minute');
  if (Math.abs(seconds) < 86400) return rtf.format(-Math.round(seconds / 3600), 'hour');
  return rtf.format(-Math.round(seconds / 86400), 'day');
}

export const dateTime = (value: string) => new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export async function copy(text: string) {
  try { await navigator.clipboard.writeText(text); return true; } catch { return false; }
}
