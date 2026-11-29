import { loadConfig } from '../config.js';
import { createDb } from './client.js';
import { migrate } from './migrations.js';
import { seed } from './seed.js';
import { createStaff } from './staff.js';

const cmd = process.argv[2];
const cfg = loadConfig();
const db = await createDb({ databaseUrl: cfg.DATABASE_URL, pgliteDir: cfg.PGLITE_DIR });
try {
  if (cmd === 'migrate' || cmd === 'seed' || cmd === 'staff') {
    const ran = await migrate(db);
    console.log(ran.length ? `Applied migrations: ${ran.join(', ')}` : 'Schema up to date');
  }
  if (cmd === 'seed') {
    if (cfg.NODE_ENV === 'production') throw new Error('Demo seeding is disabled in production. Use staff:create for individual employee accounts.');
    await seed(db);
    console.log('Seeded demo users');
  }
  if (cmd === 'staff') {
    await createStaff(db);
    console.log('Staff account created');
  }
  if (cmd !== 'migrate' && cmd !== 'seed' && cmd !== 'staff') {
    console.error('Usage: db:migrate | db:seed | staff:create');
    process.exitCode = 1;
  }
} finally {
  await db.close();
}
