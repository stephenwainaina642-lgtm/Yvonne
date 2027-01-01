import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { ROLE_DEFINITIONS } from '@yvonne/permissions';
import { ensureSubscriptionPlans, ensureSystemRoles } from '../src/foundation';

const prisma = new PrismaClient();

async function main() {
  await ensureSystemRoles(prisma, ROLE_DEFINITIONS);
  await ensureSubscriptionPlans(prisma);
  console.log(`✓ System roles ready (${ROLE_DEFINITIONS.length})`);
  console.log('✓ Subscription plans ready (configurable via PLAN_* environment variables)');

  const demoPassword = process.env.SEED_DEMO_PASSWORD;
  const seedDemo = process.env.SEED_DEMO_DATA === 'true';
  if (seedDemo && !demoPassword) {
    console.log('! SEED_DEMO_DATA=true but SEED_DEMO_PASSWORD is not set — demo account skipped');
  }
  if (seedDemo && demoPassword) {
    console.log(
      '! Demo data seeding is available through the API onboarding flow; no demo financial records are inserted by default.',
    );
  }
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
