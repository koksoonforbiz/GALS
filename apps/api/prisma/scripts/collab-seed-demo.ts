/**
 * Demo content for the collaborative project course (docs/collab/PROGRESS.md,
 * Prompt 3). Run inside the api container (pnpm is not usable there):
 *
 *   npx --no-install ts-node --transpile-only -P tsconfig.json \
 *     prisma/scripts/collab-seed-demo.ts --actor-email <an existing admin's email>
 *
 * Locally: pnpm --filter @ats/api collab:seed-demo -- --actor-email admin@gals.local
 *
 * Idempotent. Prints the initial (temporary) passwords of accounts it creates,
 * once; they are not stored anywhere else. Demo students must change the
 * password at first sign-in and, where MFA_REQUIRED_ROLES includes student,
 * set up two-factor sign-in, exactly like real students.
 */
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../../src/app.module';
import { seedCollabDemo } from '../../src/collab/demo-seed';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  const actorEmail = arg('actor-email');
  if (!actorEmail) {
    console.error('usage: collab-seed-demo.ts --actor-email <admin email>');
    process.exit(2);
  }
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
  try {
    const r = await seedCollabDemo(app, { actorEmail });
    console.log(`Course: Collaborative Project (Demo)  id=${r.courseId}`);
    console.log(`Created: ${r.created.length ? r.created.join(', ') : 'nothing (already seeded)'}`);
    if (r.existing.length) console.log(`Already there: ${r.existing.join(', ')}`);
    if (r.credentials.length) {
      console.log('\nInitial passwords (shown once; each must be changed at first sign-in):');
      for (const c of r.credentials)
        console.log(`  ${c.role.padEnd(7)} ${c.loginId.padEnd(22)} ${c.password}`);
    }
    if (process.env.COLLAB_ENABLED !== 'true') {
      console.log(
        '\nNote: COLLAB_ENABLED is not "true" here, so the course stays hidden until it is.',
      );
    }
  } finally {
    await app.close();
  }
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
