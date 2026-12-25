import type { Rhythm, Share, Split } from '@wg-app/money'
import { bigint, boolean, date, integer, jsonb, pgTable, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core'

// Mirrors the SQL files in migrations/, which are the source of truth for constraints and indexes.

const instant = (name: string) => timestamp(name, { withTimezone: true })

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  /** Null only after the account was deleted, like the password. */
  email: text('email'),
  name: text('name').notNull(),
  passwordHash: text('password_hash'),
  emailVerifiedAt: instant('email_verified_at'),
  createdAt: instant('created_at').notNull().defaultNow(),
  deletedAt: instant('deleted_at'),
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
  /** In the order of sending: for confirmed accounts, for registrations, and everything else. */
  priority: text('priority', { enum: ['confirmed', 'account', 'notice'] }).notNull(),
  createdAt: instant('created_at').notNull().defaultNow(),
  attempts: integer('attempts').notNull().default(0),
  lockedUntil: instant('locked_until'),
  nextAttemptAt: instant('next_attempt_at'),
  lastError: text('last_error'),
  sentAt: instant('sent_at'),
  /** Of the link in the mail. */
  expiresAt: instant('expires_at'),
  inactivityWarningId: uuid('inactivity_warning_id'),
})

/** One for each person who was warned. */
export const inactivityWarnings = pgTable('inactivity_warnings', {
  id: uuid('id').primaryKey().defaultRandom(),
  householdId: uuid('household_id').notNull(),
  stage: integer('stage').notNull(),
  userId: uuid('user_id').notNull(),
  queuedAt: instant('queued_at').notNull(),
  /** Stays when the warning is replaced because it did not arrive. */
  firstQueuedAt: instant('first_queued_at').notNull(),
  /** When the mail really went out. */
  deliveredAt: instant('delivered_at'),
})

/** A single row, kept up to date by triggers on `receipts`. */
export const storageUsage = pgTable('storage_usage', {
  id: boolean('id').primaryKey().default(true),
  receiptBytes: bigint('receipt_bytes', { mode: 'number' }).notNull(),
})

/** When a job last ran, for those that have to notice that the server was down. */
export const jobRuns = pgTable('job_runs', {
  name: text('name').primaryKey(),
  ranAt: instant('ran_at').notNull(),
})

export const operatorWarnings = pgTable(
  'operator_warnings',
  { limitName: text('limit_name').notNull(), day: date('day').notNull() },
  (t) => [primaryKey({ columns: [t.limitName, t.day] })],
)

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
  /** An admin entered it for somebody else. */
  exitSetByAdmin: boolean('exit_set_by_admin').notNull().default(false),
  /** When the exit was entered or its date last changed; null also for those from before this column. */
  exitSetAt: instant('exit_set_at'),
  closedAt: instant('closed_at'),
})

export const invites = pgTable('invites', {
  id: uuid('id').primaryKey().defaultRandom(),
  householdId: uuid('household_id').notNull(),
  code: text('code').notNull(),
  createdAt: instant('created_at').notNull().defaultNow(),
  expiresAt: instant('expires_at').notNull(),
  revokedAt: instant('revoked_at'),
})

export const entries = pgTable(
  'entries',
  {
    id: uuid('id').notNull(),
    householdId: uuid('household_id').notNull(),
    seq: bigint('seq', { mode: 'number' }).notNull().generatedAlwaysAsIdentity(),
    version: integer('version').notNull().default(1),
    kind: text('kind', { enum: ['expense', 'payment', 'writeOff'] }).notNull(),
    date: date('date').notNull(),
    description: text('description').notNull(),
    amount: integer('amount').notNull(),
    payerId: uuid('payer_id').notNull(),
    toId: uuid('to_id'),
    direction: text('direction', { enum: ['debt', 'credit'] }),
    split: jsonb('split').$type<Split>(),
    createdBy: uuid('created_by'),
    createdAt: instant('created_at').notNull(),
    deletedAt: instant('deleted_at'),
    recurringId: uuid('recurring_id'),
    recurringDueOn: date('recurring_due_on'),
  },
  (t) => [primaryKey({ columns: [t.householdId, t.id] })],
)

export const entryShares = pgTable(
  'entry_shares',
  {
    householdId: uuid('household_id').notNull(),
    entryId: uuid('entry_id').notNull(),
    memberId: uuid('member_id').notNull(),
    amount: integer('amount').notNull(),
  },
  (t) => [primaryKey({ columns: [t.householdId, t.entryId, t.memberId] })],
)

/** What an entry says, without how it came about; this is also what the history keeps. */
export type EntryContent = Pick<
  typeof entries.$inferSelect,
  'date' | 'description' | 'amount' | 'payerId' | 'toId' | 'direction' | 'split'
> & { shares: Share[] }

export const entryHistory = pgTable('entry_history', {
  id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
  householdId: uuid('household_id').notNull(),
  entryId: uuid('entry_id').notNull(),
  actorId: uuid('actor_id'),
  at: instant('at').notNull(),
  before: jsonb('before').$type<EntryContent>().notNull(),
  after: jsonb('after').$type<EntryContent>(),
})

/** 'all' stands for everybody who lives in the household on the due date. */
export type RecurringSplit = Split | { mode: 'equal'; memberIds: 'all' }

export const recurringExpenses = pgTable(
  'recurring_expenses',
  {
    id: uuid('id').notNull(),
    householdId: uuid('household_id').notNull(),
    description: text('description').notNull(),
    amount: integer('amount').notNull(),
    payerId: uuid('payer_id').notNull(),
    split: jsonb('split').$type<RecurringSplit>().notNull(),
    rhythm: jsonb('rhythm').$type<Rhythm>().notNull(),
    startOn: date('start_on').notNull(),
    endOn: date('end_on'),
    lastBookedOn: date('last_booked_on'),
    missedOn: date('missed_on').array().notNull().default([]),
    pausedReason: text('paused_reason', { enum: ['PAYER_LEFT', 'SPLIT_INVALID', 'ENTRY_LIMIT'] }),
    createdBy: uuid('created_by').notNull(),
  },
  (t) => [primaryKey({ columns: [t.householdId, t.id] })],
)

/** Tells whether a request to create a template is a repeated one, also after its deletion. */
export const recurringRequests = pgTable(
  'recurring_requests',
  {
    householdId: uuid('household_id').notNull(),
    id: uuid('id').notNull(),
    contentHash: text('content_hash').notNull(),
    createdAt: instant('created_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.householdId, t.id] })],
)

export const receipts = pgTable(
  'receipts',
  {
    id: uuid('id').notNull(),
    householdId: uuid('household_id').notNull(),
    entryId: uuid('entry_id').notNull(),
    fileId: uuid('file_id').notNull(),
    bytes: integer('bytes').notNull(),
    createdBy: uuid('created_by').notNull(),
    createdAt: instant('created_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.householdId, t.id] })],
)

/** Removed items stay for a while, so that a repeated request does not bring them back. */
export const shoppingItems = pgTable(
  'shopping_items',
  {
    id: uuid('id').notNull(),
    householdId: uuid('household_id').notNull(),
    name: text('name').notNull(),
    quantity: text('quantity'),
    addedBy: uuid('added_by').notNull(),
    createdAt: instant('created_at').notNull(),
    checkedAt: instant('checked_at'),
    checkedBy: uuid('checked_by'),
    removedAt: instant('removed_at'),
  },
  (t) => [primaryKey({ columns: [t.householdId, t.id] })],
)

export const tasks = pgTable(
  'tasks',
  {
    id: uuid('id').notNull(),
    householdId: uuid('household_id').notNull(),
    version: integer('version').notNull().default(1),
    title: text('title').notNull(),
    note: text('note').notNull().default(''),
    assigneeId: uuid('assignee_id'),
    dueOn: date('due_on'),
    createdBy: uuid('created_by').notNull(),
    createdAt: instant('created_at').notNull(),
    doneAt: instant('done_at'),
    doneBy: uuid('done_by'),
  },
  (t) => [primaryKey({ columns: [t.householdId, t.id] })],
)

/** Tells whether a request to create a task is a repeated one, also after its deletion. */
export const taskRequests = pgTable(
  'task_requests',
  {
    householdId: uuid('household_id').notNull(),
    id: uuid('id').notNull(),
    contentHash: text('content_hash').notNull(),
    createdAt: instant('created_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.householdId, t.id] })],
)
