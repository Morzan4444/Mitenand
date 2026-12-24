import { bigint, date, integer, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core'

// Mirrors the SQL files in migrations/, which are the source of truth for constraints and indexes.

const instant = (name: string) => timestamp(name, { withTimezone: true })

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  email: text('email').notNull(),
  name: text('name').notNull(),
  passwordHash: text('password_hash').notNull(),
  emailVerifiedAt: instant('email_verified_at'),
  createdAt: instant('created_at').notNull().defaultNow(),
})

export const sessions = pgTable('sessions', {
  tokenHash: text('token_hash').primaryKey(),
  userId: uuid('user_id').notNull(),
  createdAt: instant('created_at').notNull().defaultNow(),
  expiresAt: instant('expires_at').notNull(),
})

export const emailTokens = pgTable('email_tokens', {
  tokenHash: text('token_hash').primaryKey(),
  userId: uuid('user_id').notNull(),
  purpose: text('purpose', { enum: ['verify', 'reset'] }).notNull(),
  expiresAt: instant('expires_at').notNull(),
  name: text('name'),
  passwordHash: text('password_hash'),
})

export const throttles = pgTable('throttles', {
  key: text('key').primaryKey(),
  attempts: instant('attempts').array().notNull(),
  expiresAt: instant('expires_at').notNull(),
})

export const emailOutbox = pgTable('email_outbox', {
  id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
  to: text('to').notNull(),
  subject: text('subject').notNull(),
  text: text('text'),
  priority: text('priority', { enum: ['account', 'notice'] }).notNull(),
  createdAt: instant('created_at').notNull().defaultNow(),
  attempts: integer('attempts').notNull().default(0),
  lockedUntil: instant('locked_until'),
  nextAttemptAt: instant('next_attempt_at'),
  lastError: text('last_error'),
  sentAt: instant('sent_at'),
})

export const households = pgTable('households', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  currency: text('currency', { enum: ['CHF', 'EUR', 'USD', 'GBP'] }).notNull().default('CHF'),
  timezone: text('timezone').notNull().default('Europe/Zurich'),
  lastActivityAt: instant('last_activity_at').notNull(),
})

export const memberships = pgTable('memberships', {
  id: uuid('id').primaryKey().defaultRandom(),
  householdId: uuid('household_id').notNull(),
  userId: uuid('user_id').notNull(),
  role: text('role', { enum: ['admin', 'member'] }).notNull(),
  joinedOn: date('joined_on').notNull(),
  leftOn: date('left_on'),
  closedAt: instant('closed_at'),
})

export const invites = pgTable('invites', {
  id: uuid('id').primaryKey().defaultRandom(),
  householdId: uuid('household_id').notNull(),
  code: text('code').notNull(),
  expiresAt: instant('expires_at').notNull(),
  revokedAt: instant('revoked_at'),
})
