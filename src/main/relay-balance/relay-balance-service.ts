import type { RelayBalancesSnapshot } from '#shared/agent-usage/relay-balance/relay-balance-types'
import type { MainHttpClient } from '../network/http-client'
import { discoverRelayCredentials, type DiscoverRelayOptions } from './relay-balance-discovery'
import { aggregateRelayReadings, fetchSingleRelayCredentialBalance } from './relay-balance-fetcher'

const CACHE_TTL_MS = 60_000

let cachedSnapshot: RelayBalancesSnapshot | null = null
let inFlightPromise: Promise<RelayBalancesSnapshot> | null = null

export async function computeRelayBalancesSnapshot(options?: {
  discovery?: DiscoverRelayOptions
  httpClient?: MainHttpClient
  nowMs?: number
  signal?: AbortSignal
}): Promise<RelayBalancesSnapshot> {
  const credentials = await discoverRelayCredentials(options?.discovery)
  if (credentials.length === 0) {
    return {
      configuredCount: 0,
      entries: [],
      fetchedAt: Date.now()
    }
  }

  const readings = await Promise.all(
    credentials.map((credential) =>
      fetchSingleRelayCredentialBalance(credential, {
        httpClient: options?.httpClient,
        nowMs: options?.nowMs,
        signal: options?.signal
      })
    )
  )

  return {
    configuredCount: credentials.length,
    entries: aggregateRelayReadings(readings),
    fetchedAt: Date.now()
  }
}

export async function getRelayBalancesSnapshot(options?: {
  forceRefresh?: boolean
  signal?: AbortSignal
}): Promise<RelayBalancesSnapshot> {
  const forceRefresh = options?.forceRefresh === true
  if (!forceRefresh && cachedSnapshot && Date.now() - cachedSnapshot.fetchedAt < CACHE_TTL_MS) {
    return cachedSnapshot
  }
  if (!forceRefresh && inFlightPromise) {
    return inFlightPromise
  }

  const task = computeRelayBalancesSnapshot({ signal: options?.signal }).then((snapshot) => {
    cachedSnapshot = snapshot
    return snapshot
  })
  inFlightPromise = task
  try {
    return await task
  } finally {
    if (inFlightPromise === task) {
      inFlightPromise = null
    }
  }
}
