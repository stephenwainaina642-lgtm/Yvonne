import { getNexaPosConfig, NexaPosClient, type NexaPosSalesPage } from '@yvonne/integrations';

export { getNexaPosConfig, NexaPosClient, type NexaPosSalesPage };

/**
 * Pull-based nexaPOS sync contract.
 * GET {NEXAPOS_API_BASE_URL}/api/sales?since=<iso>&limit=100
 * Authorization: Bearer <apiKey>
 * Response: { data: [sale objects], nextCursor?: string | null }
 */
export function createNexaPosClientFromEnv(env: Record<string, string | undefined> = process.env) {
  const config = getNexaPosConfig(env);
  if (!config) return null;
  return new NexaPosClient(config);
}
