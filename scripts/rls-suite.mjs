// Runs the RLS suite (SEC-12 / Fase 1.4) against a local Supabase stack.
//
// The suite is an ordinary vitest file, skipped unless RLS_SUITE=1, so
// `npm test` stays offline. This script supplies the keys from
// `supabase status -o env` and fails with a clear message when the stack
// is not running.
//
// Usage:
//   npm run test:rls
//   RLS_SUPABASE_URL=... RLS_ANON_KEY=... RLS_SERVICE_ROLE_KEY=... npm run test:rls
//
// The suite creates throwaway users/accounts and deletes them at the end.
// Never point it at a database that holds real data.

import { execFileSync, spawnSync } from 'node:child_process'

function readStatusEnv() {
  try {
    const out = execFileSync('npx', ['supabase', 'status', '-o', 'env'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    const env = {}
    for (const line of out.split('\n')) {
      const match = /^([A-Z0-9_]+)="?(.*?)"?$/.exec(line.trim())
      if (match) env[match[1]] = match[2]
    }
    return env
  } catch {
    return null
  }
}

const status = readStatusEnv()
const url =
  process.env.RLS_SUPABASE_URL || status?.API_URL || status?.REST_URL?.replace(/\/rest\/v1$/, '')
const anonKey = process.env.RLS_ANON_KEY || status?.ANON_KEY
const serviceKey = process.env.RLS_SERVICE_ROLE_KEY || status?.SERVICE_ROLE_KEY

if (!url || !anonKey || !serviceKey) {
  console.error(
    'RLS suite needs a running local Supabase.\n' +
      'Start it with:  npx supabase start -x studio && npx supabase db reset --local\n' +
      'Or pass RLS_SUPABASE_URL, RLS_ANON_KEY and RLS_SERVICE_ROLE_KEY explicitly.',
  )
  process.exit(1)
}

console.log(`RLS suite against ${url}`)

const result = spawnSync(
  'npx',
  ['vitest', 'run', 'src/lib/security/rls-suite.test.ts'],
  {
    stdio: 'inherit',
    env: {
      ...process.env,
      RLS_SUITE: '1',
      RLS_SUPABASE_URL: url,
      RLS_ANON_KEY: anonKey,
      RLS_SERVICE_ROLE_KEY: serviceKey,
    },
  },
)

process.exit(result.status ?? 1)
