import { parseNexaPosSaleEvent, type NexaPosSale } from './nexapos';

export interface NexaPosConfig {
  baseUrl: string;
  apiKey?: string;
}

export interface NexaPosSalesPage {
  sales: NexaPosSale[];
  rejected: Array<{ index: number; error: string }>;
  nextCursor: string | null;
  rawCount: number;
}

export type FetchLike = typeof fetch;

export function getNexaPosConfig(env: Record<string, string | undefined> = process.env): NexaPosConfig | null {
  const baseUrl = env.NEXAPOS_API_BASE_URL?.trim();
  if (!baseUrl) return null;
  return { baseUrl: baseUrl.replace(/\/+$/, ''), apiKey: env.NEXAPOS_API_KEY?.trim() || undefined };
}

/**
 * Pull-based nexaPOS API client.
 * Contract: GET {baseUrl}/api/sales?limit=&since=&cursor=
 *   → { data: [sale event envelopes], nextCursor?: string | null }
 * Each element of `data` uses the same envelope as the webhook (`id`, `type`,
 * `createdAt`, `data`) so one parser/validator guards both ingestion paths.
 */
export class NexaPosClient {
  private readonly config: NexaPosConfig;
  private readonly fetchImpl: FetchLike;

  constructor(config: NexaPosConfig, fetchImpl: FetchLike = fetch) {
    this.config = config;
    this.fetchImpl = fetchImpl;
  }

  async fetchSalesPage(options: { since?: Date; cursor?: string | null; limit?: number } = {}): Promise<NexaPosSalesPage> {
    const params = new URLSearchParams({ limit: String(Math.min(options.limit ?? 100, 200)) });
    if (options.since) params.set('since', options.since.toISOString());
    if (options.cursor) params.set('cursor', options.cursor);

    const res = await this.fetchImpl(`${this.config.baseUrl}/api/sales?${params.toString()}`, {
      headers: {
        Accept: 'application/json',
        ...(this.config.apiKey ? { Authorization: `Bearer ${this.config.apiKey}` } : {}),
      },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`nexaPOS API ${res.status}: ${text.slice(0, 200)}`);
    }
    const body = (await res.json()) as { data?: unknown[]; nextCursor?: string | null };
    const raw = Array.isArray(body.data) ? body.data : [];
    const sales: NexaPosSale[] = [];
    const rejected: NexaPosSalesPage['rejected'] = [];
    raw.forEach((item, index) => {
      const parsed = parseNexaPosSaleEvent(item);
      if (parsed.ok) sales.push(parsed.value);
      else rejected.push({ index, error: parsed.error });
    });
    return { sales, rejected, nextCursor: body.nextCursor ?? null, rawCount: raw.length };
  }
}
