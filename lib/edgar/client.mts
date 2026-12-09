import { cik, companyFacts, registry, submissions } from './schema.mts';

export type EdgarError = 'unconfigured' | 'unavailable' | 'rate_limited' | 'timeout' | 'not_found' | 'invalid_response' | 'identity_mismatch';
export type Result<T> = { ok: true; data: T; bytes: number } | { ok: false; error: EdgarError; status?: number };
const fail = (error: EdgarError, status?: number): Result<never> => ({ ok: false, error, ...(status === undefined ? {} : { status }) });
const validAgent = (s: string | undefined): s is string => !!s && s.length <= 200 && /^[\x20-\x7e]+$/.test(s) && /\S+\s+.*\b[^\s@]+@[^\s@]+\.[^\s@]+/.test(s);

// One instance per controlled ingestion process. This is not a distributed rate limiter.
export function createEdgarClient(options: { userAgent?: string; fetcher?: typeof fetch; now?: () => number; sleep?: (ms: number) => Promise<void>; random?: () => number; onCooldown?: (until: number, status: number) => Promise<void>; onRequest?: () => void } = {}) {
  if (typeof window !== 'undefined') throw new Error('EDGAR is server-only');
  const { userAgent, fetcher = fetch, now = Date.now, sleep = ms => new Promise<void>(r => setTimeout(r, ms)), random = Math.random, onCooldown = async () => {}, onRequest = () => {} } = options;
  let tail = Promise.resolve(), next = 0, cooldown = 0, queued = 0;
  const pending = new Map<string, Promise<Result<unknown>>>();
  async function request<T>(url: string, parse: (value: unknown) => T): Promise<Result<T>> {
    if (!validAgent(userAgent)) return fail('unconfigured');
    const existing = pending.get(url); if (existing) return existing as Promise<Result<T>>;
    if (queued >= 128) return fail('unavailable');
    queued++;
    const deadline = now() + 30_000;
    const task = (async (): Promise<Result<T>> => {
      const previous = tail; let release!: () => void; const gate = new Promise<void>(r => { release = r; }); tail = previous.then(() => gate);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const acquired = await Promise.race([previous.then(() => true), new Promise<false>(r => { timer = setTimeout(() => r(false), Math.max(0, deadline - now())); })]);
      if (timer) clearTimeout(timer);
      try {
        if (!acquired || now() >= deadline) return fail('timeout');
        for (let attempt = 0; attempt < 3; attempt++) {
          const delay = Math.max(0, next - now(), cooldown - now());
          if (now() + delay >= deadline) return fail(cooldown > now() ? 'rate_limited' : 'timeout');
          if (delay) await sleep(delay);
          next = now() + 1000;
          const remaining = deadline - now(); if (remaining <= 0) return fail('timeout');
          let response: Response;
          onRequest();
          try { response = await fetcher(url, { method: 'GET', headers: { Accept: 'application/json', 'User-Agent': userAgent }, redirect: 'error', signal: AbortSignal.timeout(Math.min(10_000, remaining)) }); }
          catch (error) { if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) return fail('timeout'); return fail('unavailable'); }
          if (!response.ok) {
            const status = response.status;
            if (status === 404) return fail('not_found', status);
            if (status === 403) { cooldown = Math.max(cooldown, now() + 60_000); await onCooldown(cooldown, status); return fail('unavailable', status); }
            if (status === 429 || status === 503) {
              const header = response.headers.get('retry-after'), seconds = header && /^\d+$/.test(header) ? Number(header) * 1000 : header ? Date.parse(header) - now() : 0;
              cooldown = Math.max(cooldown, now() + Math.max(1000, seconds === Infinity ? Infinity : Number.isFinite(seconds) ? seconds : 0));
              await onCooldown(cooldown, status);
            }
            if (![429, 500, 502, 503, 504].includes(status) || attempt === 2) return fail(status === 429 ? 'rate_limited' : 'unavailable', status);
            const backoff = (2 ** attempt * 500) + Math.floor(random() * 250); if (now() + backoff >= deadline) return fail(status === 429 ? 'rate_limited' : 'timeout', status);
            await sleep(backoff); continue;
          }
          if (!/^application\/(?:[\w.+-]+\+)?json(?:\s*;|\s*$)/i.test(response.headers.get('content-type') ?? '')) return fail('invalid_response', response.status);
          const max = 20_000_000; const length = Number(response.headers.get('content-length')); if (length > max) return fail('invalid_response', response.status);
          if (!response.body) return fail('invalid_response', response.status);
          const reader = response.body.getReader(), chunks: Uint8Array[] = []; let bytes = 0;
          try { for (;;) { const part = await reader.read(); if (part.done) break; bytes += part.value.byteLength; if (bytes > max) { await reader.cancel(); return fail('invalid_response', response.status); } chunks.push(part.value); } }
          catch (error) { return fail(error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError') ? 'timeout' : 'unavailable'); }
          try { const buffer = new Uint8Array(bytes); let offset = 0; for (const part of chunks) { buffer.set(part, offset); offset += part.length; } const decoded = new TextDecoder('utf-8', { fatal: true }).decode(buffer); return { ok: true, data: parse(JSON.parse(decoded)), bytes }; }
          catch (e) { return fail(e instanceof Error && e.message === 'identity_mismatch' ? 'identity_mismatch' : 'invalid_response', response.status); }
        }
        return fail('unavailable');
      } finally { queued--; release(); }
    })();
    pending.set(url, task); void task.then(() => pending.delete(url), () => pending.delete(url)); return task;
  }
  function identifier(input: string | number) { try { return cik(input); } catch { return null; } }
  return {
    registry: () => request('https://www.sec.gov/files/company_tickers_exchange.json', registry),
    submissions: (input: string | number) => { const id = identifier(input); return id ? request(`https://data.sec.gov/submissions/CIK${id}.json`, v => submissions(v, id)) : Promise.resolve(fail('invalid_response')); },
    companyFacts: (input: string | number) => { const id = identifier(input); return id ? request(`https://data.sec.gov/api/xbrl/companyfacts/CIK${id}.json`, v => companyFacts(v, id)) : Promise.resolve(fail('invalid_response')); },
  };
}
