/** Advisory locks. The numbers are arbitrary, but must differ and stay the same across releases. */
export const LOCKS = {
  migrations: 7_305_001,
  outbox: 7_305_002,
  householdTotal: 7_305_003,
  jobs: 7_305_005,
  mailJobs: 7_305_006,
} as const
