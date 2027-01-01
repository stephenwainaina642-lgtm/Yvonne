import dotenv from 'dotenv';
import { prisma } from '@yvonne/database';
import { NexaPosClient, parseNexaPosSaleEvent } from '@yvonne/integrations';

dotenv.config();

const POLL_INTERVAL_MS = Number(process.env.WORKER_POLL_INTERVAL_MS ?? 5000);

async function main() {
  console.log(`� Worker starting with poll interval ${POLL_INTERVAL_MS}ms`);

  while (true) {
    try {
      await processWorkerCycle();
    } catch (error) {
      console.error('❌ Worker cycle failed:', error);
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }
}

async function processWorkerCycle() {
  // 1. Process queued sync jobs (nexaPOS sales)
  await processQueuedSyncJobs();

  // 2. Expire pending approval requests past expiresAt
  await expirePendingApprovals();

  // 3. Expire pending invitations past expiresAt
  await expirePendingInvitations();

  // 4. Expire trialing subscriptions past trialEndsAt
  await expireTrialingSubscriptions();
}

async function processQueuedSyncJobs() {
  // Find QUEUED sync jobs to process
  const queuedJobs = await prisma.syncJob.findMany({
    where: { status: 'QUEUED' },
    take: 5,
    orderBy: { createdAt: 'asc' },
    include: { integration: true, business: true },
  });

  for (const job of queuedJobs) {
    try {
      await processSyncJob(job);
    } catch (error) {
      console.error(`❌ Failed to process sync job ${job.id}:`, error);
    }
  }
}

async function processSyncJob(job: any) {
  const { integration, businessId: _businessId } = job;
  const { provider } = integration;

  if (provider === 'NEXAPOS') {
    await processNexaPosSync(job, integration);
  } else if (provider === 'STRIPE') {
    await processStripeSync(job, integration);
  } else {
    console.log(`⚡ Unsupported integration provider: ${provider}`);
    await prisma.syncJob.update({
      where: { id: job.id },
      data: { status: 'FAILED', error: 'Unsupported integration provider' },
    });
  }
}

async function processNexaPosSync(job: any, integration: any) {
  // Build nexaPOS client from integration config
  const config = (integration.config ?? {}) as Record<string, unknown>;
  const baseUrl = typeof config.baseUrl === 'string' ? config.baseUrl : undefined;
  if (!baseUrl) {
    await prisma.syncJob.update({
      where: { id: job.id },
      data: { status: 'FAILED', error: 'No nexaPOS base URL configured' },
    });
    return;
  }

  const client = new NexaPosClient({
    baseUrl,
    apiKey: typeof config.apiKey === 'string' ? config.apiKey : undefined,
  });

  const cursor = typeof job.cursor === 'string' ? job.cursor : null;
  const page = await client.fetchSalesPage({ cursor });

  if (page.sales.length > 0) {
    // Process each sale
    for (const sale of page.sales) {
      await processNexaPosSale(sale, integration);
    }

    // Update job cursor and stats
    await prisma.syncJob.update({
      where: { id: job.id },
      data: {
        cursor: page.nextCursor ?? null,
        stats: {
          total: (job.stats?.total ?? 0) + page.rawCount,
          success: (job.stats?.success ?? 0) + page.sales.length,
          failed: (job.stats?.failed ?? 0) + page.rejected.length,
        },
      },
    });
  }

  if (page.rawCount === 0) {
    // No more sales - mark job as completed
    await prisma.syncJob.update({
      where: { id: job.id },
      data: { status: 'COMPLETED', completedAt: new Date() },
    });
  }
}

async function processNexaPosSale(sale: any, _integration: any) {
  // Parse the sale event using the shared parser
  const parseResult = parseNexaPosSaleEvent(sale);

  if (!parseResult.ok) {
    console.error(`❌ Failed to parse nexaPOS sale ${sale.saleId}: ${parseResult.error}`);
    return;
  }

  const parsedSale = parseResult.value;
  // Log for now; full mapping/journal creation goes through the API service
  console.log(`📝 Processed nexaPOS sale ${parsedSale.saleId}`);
}

async function processStripeSync(job: any, _integration: any) {
  console.log(`Processing Stripe sync job ${job.id}`);
}

async function expirePendingApprovals() {
  const now = new Date();
  const expiredApprovals = await prisma.approvalRequest.findMany({
    where: {
      status: 'PENDING',
      expiresAt: { lt: now },
    },
  });

  for (const approval of expiredApprovals) {
    await prisma.approvalRequest.update({
      where: { id: approval.id },
      data: { status: 'EXPIRED' },
    });
    console.log(`⏰ Expired approval request ${approval.id} (action: ${approval.actionType})`);
  }
}

async function expirePendingInvitations() {
  const now = new Date();
  const expiredInvitations = await prisma.invitation.findMany({
    where: {
      status: 'PENDING',
      expiresAt: { lt: now },
    },
  });

  for (const invitation of expiredInvitations) {
    await prisma.invitation.update({
      where: { id: invitation.id },
      data: { status: 'EXPIRED' },
    });
    console.log(`⏰ Expired invitation ${invitation.id} for email ${invitation.email}`);
  }
}

async function expireTrialingSubscriptions() {
  const now = new Date();
  const trialingSubscriptions = await prisma.subscription.findMany({
    where: {
      status: 'TRIALING',
      trialEndsAt: { lt: now },
    },
  });

  for (const subscription of trialingSubscriptions) {
    await prisma.subscription.update({
      where: { id: subscription.id },
      data: { status: 'CANCELED' },
    });
    console.log(`⏰ Expired trial subscription for organization ${subscription.organizationId}`);
  }
}

main().catch((error) => {
  console.error('❌ Worker fatal error:', error);
  process.exit(1);
});
