import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { hashPassword } from '../services/auth.js';
import type { Db } from './client.js';

const staffSchema = z.object({
  STAFF_EMAIL: z.email().transform((s) => s.trim().toLowerCase()),
  STAFF_NAME: z.string().trim().min(1),
  STAFF_ROLE: z.enum(['REQUESTER', 'QC', 'SCM', 'FINANCE', 'ADMIN']),
  STAFF_PASSWORD: z.string().min(12),
});

/** Explicit operator command: creates an employee without enabling demo accounts. */
export async function createStaff(db: Db, env: NodeJS.ProcessEnv = process.env) {
  const parsed = staffSchema.safeParse(env);
  if (!parsed.success) throw new Error('Set STAFF_EMAIL, STAFF_NAME, STAFF_ROLE (REQUESTER/QC/SCM/FINANCE/ADMIN), and STAFF_PASSWORD (12+ characters).');
  const staff = parsed.data;
  const passwordHash = await hashPassword(staff.STAFF_PASSWORD);
  await db.query(
    `INSERT INTO users (id, name, email, roles, kind, password_hash) VALUES ($1, $2, $3, $4, 'staff', $5)`,
    [`u_${randomUUID()}`, staff.STAFF_NAME, staff.STAFF_EMAIL, [staff.STAFF_ROLE], passwordHash],
  );
}
