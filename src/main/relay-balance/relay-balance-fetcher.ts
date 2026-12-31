import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { readFetchResponseJsonWithinLimit } from '#shared/network/fetch-response-body'
import type {
  RelayBalanceEntry,
  RelayBalanceSourceKind
} from '#shared/agent-usage/relay-balance/relay-balance-types'
import { getMainHttpClient, type MainHttpClient } from '../network/http-client'
import type { DiscoveredRelayCredential } from './relay-balance-discovery'

const RELAY_REQUEST_TIMEOUT_MS = 8_000
const RELAY_MAX_RESPONSE_BYTES = 65_536
const NEWAPI_UNITS_PER_USD = 500_000
const CENTS_PER_USD = 100
const BILLING_LOOKBACK_DAYS = 90

const FiniteNumberLike = lazyZodSchema(() =>
  z.union([z.number(), z.string()]).transform((val, ctx) => {
    const num = typeof val === 'number' ? val : Number(val)
    if (!Number.isFinite(num)) {
      ctx.addIssue({ code: 'custom', message: 'Expected finite number' })
      return z.NEVER
    }
    return num
  })
)

const NewApiTokenUsageSchema = lazyZodSchema(() =>
  z.object({
    code: z.union([z.literal(true), z.literal(1), z.literal(200)]),
    data: z.object({
      name: z.string().optional(),
      total_available: FiniteNumberLike,
      total_granted: FiniteNumberLike,
      total_used: FiniteNumberLike,
      unlimited_quota: z.boolean().optional()
    })
  })
)

const OpenAiBillingSubscriptionSchema = lazyZodSchema(() =>
  z.object({
    hard_limit_usd: FiniteNumberLike.optional(),
    soft_limit_usd: FiniteNumberLike.optional(),
    system_hard_limit_usd: FiniteNumberLike.optional()
  })
)

const OpenAiBillingUsageSchema = lazyZodSchema(() =>
  z.object({
    total_usage: FiniteNumberLike
  })
)

function roundUsd(value: number): number {
  return Math.round(value * 100) / 100
}

function formatUtcDate(epochMs: number): string {
  return new Date(epochMs).toISOString().slice(0, 10)
}

type FetchedCredentialReading = {
  credential: DiscoveredRelayCredential
  remainingUsd: number | null
  usedUsd: number | null
  grantedUsd: number | null
  unlimitedTokenQuota: boolean
  remoteTokenName: string | null
  sourceKind: RelayBalanceSourceKind | null
  error: string | null
  updatedAt: number
}

async function fetchJsonWithBearer(
  httpClient: MainHttpClient,
  url: string,
  apiKey: string,
  signal: AbortSignal
): Promise<
  { ok: true; status: number; data: unknown } | { ok: false; status: number | null; error: string }
> {
  let response: Response
  try {
    response = await httpClient.fetch(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: 'application/json'
      },
      redirect: 'follow',
      credentials: 'omit',
      signal
    })
  } catch {
    return {
      ok: false,
      status: null,
      error: signal.aborted ? 'Request timed out' : 'Network request failed'
    }
  }

  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    if (response.status === 401 || response.status === 403) {
      return {
        ok: false,
        status: response.status,
        error: `Authentication rejected (HTTP ${response.status})`
      }
    }
    return { ok: false, status: response.status, error: `HTTP ${response.status}` }
  }

  try {
    const data = await readFetchResponseJsonWithinLimit<unknown>(response, RELAY_MAX_RESPONSE_BYTES)
    return { ok: true, status: response.status, data }
  } catch {
    return {
      ok: false,
      status: response.status,
      error: signal.aborted ? 'Request timed out' : 'Invalid JSON payload'
    }
  }
}

export async function fetchSingleRelayCredentialBalance(
  credential: DiscoveredRelayCredential,
  options?: { httpClient?: MainHttpClient; nowMs?: number; signal?: AbortSignal }
): Promise<FetchedCredentialReading> {
  const httpClient = options?.httpClient ?? getMainHttpClient()
  const nowMs = options?.nowMs ?? Date.now()
  const timeout = AbortSignal.timeout(RELAY_REQUEST_TIMEOUT_MS)
  const requestSignal = options?.signal ? AbortSignal.any([options.signal, timeout]) : timeout

  // 1. Try NewAPI `/api/usage/token/` first (fast single round-trip, supported by 4router & NewAPI forks).
  const newApiResp = await fetchJsonWithBearer(
    httpClient,
    `${credential.origin}/api/usage/token/`,
    credential.apiKey,
    requestSignal
  )
  if (newApiResp.ok) {
    const parsed = NewApiTokenUsageSchema.safeParse(newApiResp.data)
    if (parsed.success) {
      const { data } = parsed.data
      return {
        credential,
        remainingUsd: roundUsd(data.total_available / NEWAPI_UNITS_PER_USD),
        usedUsd: roundUsd(data.total_used / NEWAPI_UNITS_PER_USD),
        grantedUsd: roundUsd(data.total_granted / NEWAPI_UNITS_PER_USD),
        unlimitedTokenQuota: data.unlimited_quota === true,
        remoteTokenName: data.name?.trim() || null,
        sourceKind: 'newapi-token',
        error: null,
        updatedAt: Date.now()
      }
    }
  } else if (newApiResp.status === 401 || newApiResp.status === 403) {
    // Wait: some relays reject `/api/usage/token/` with 401/403 while allowing `/v1/dashboard/billing/*`;
    // fall through to try `/v1/dashboard/billing/*` before reporting an auth failure.
  }

  // 2. Fallback to OpenAI / OneAPI `/v1/dashboard/billing/subscription` + `/v1/dashboard/billing/usage`.
  const startDate = formatUtcDate(nowMs - BILLING_LOOKBACK_DAYS * 86_400_000)
  const endDate = formatUtcDate(nowMs + 86_400_000)
  const [subResp, usageResp] = await Promise.all([
    fetchJsonWithBearer(
      httpClient,
      `${credential.origin}/v1/dashboard/billing/subscription`,
      credential.apiKey,
      requestSignal
    ),
    fetchJsonWithBearer(
      httpClient,
      `${credential.origin}/v1/dashboard/billing/usage?start_date=${startDate}&end_date=${endDate}`,
      credential.apiKey,
      requestSignal
    )
  ])

  if (subResp.ok && usageResp.ok) {
    const subParsed = OpenAiBillingSubscriptionSchema.safeParse(subResp.data)
    const usageParsed = OpenAiBillingUsageSchema.safeParse(usageResp.data)
    const limitUsd = subParsed.success
      ? (subParsed.data.hard_limit_usd ??
        subParsed.data.soft_limit_usd ??
        subParsed.data.system_hard_limit_usd ??
        null)
      : null
    if (limitUsd !== null && usageParsed.success) {
      const usedUsd = roundUsd(usageParsed.data.total_usage / CENTS_PER_USD)
      const grantedUsd = roundUsd(limitUsd)
      const remainingUsd = roundUsd(limitUsd - usageParsed.data.total_usage / CENTS_PER_USD)
      return {
        credential,
        remainingUsd,
        usedUsd,
        grantedUsd,
        unlimitedTokenQuota: true,
        remoteTokenName: null,
        sourceKind: 'openai-billing',
        error: null,
        updatedAt: Date.now()
      }
    }
  }

  const failureMessage = !subResp.ok
    ? subResp.error
    : !usageResp.ok
      ? usageResp.error
      : !newApiResp.ok
        ? newApiResp.error
        : 'Unsupported relay billing response'

  return {
    credential,
    remainingUsd: null,
    usedUsd: null,
    grantedUsd: null,
    unlimitedTokenQuota: false,
    remoteTokenName: null,
    sourceKind: null,
    error: failureMessage,
    updatedAt: Date.now()
  }
}

function collectLabels(reading: FetchedCredentialReading): string[] {
  const out: string[] = []
  if (reading.remoteTokenName) {
    out.push(reading.remoteTokenName)
  }
  for (const label of reading.credential.labels) {
    if (
      label &&
      label.toLowerCase() !== reading.credential.name.toLowerCase() &&
      !out.includes(label)
    ) {
      out.push(label)
    }
  }
  return out
}

/**
 * Deduplicate readings that draw from the exact same account-wide relay pool
 * (e.g. multiple unlimited_quota tokens on 4router sharing one master USD balance).
 */
export function aggregateRelayReadings(
  readings: readonly FetchedCredentialReading[]
): RelayBalanceEntry[] {
  const vendorsWithHealthyReading = new Set<string>()
  for (const reading of readings) {
    if (reading.error === null && reading.remainingUsd !== null) {
      vendorsWithHealthyReading.add(reading.credential.vendorKey)
    }
  }

  const grouped = new Map<string, RelayBalanceEntry>()
  let standaloneSeq = 0

  for (const reading of readings) {
    // Skip stale/retired duplicate keys on a relay vendor that already answered with a valid active key.
    if (reading.error !== null && vendorsWithHealthyReading.has(reading.credential.vendorKey)) {
      continue
    }
    const labels = collectLabels(reading)
    const { grantedUsd, remainingUsd } = reading

    const groupKey =
      reading.error === null &&
      reading.unlimitedTokenQuota &&
      remainingUsd !== null &&
      grantedUsd !== null
        ? `pool:${reading.credential.vendorKey}:${grantedUsd.toFixed(2)}:${remainingUsd.toFixed(2)}`
        : `token:${reading.credential.vendorKey}:${standaloneSeq++}`

    const existing = grouped.get(groupKey)
    if (existing) {
      for (const label of labels) {
        if (!existing.tokenLabels.includes(label)) {
          existing.tokenLabels.push(label)
        }
      }
      if (!existing.maskedKeys.includes(reading.credential.maskedKey)) {
        existing.maskedKeys.push(reading.credential.maskedKey)
      }
      existing.updatedAt = Math.max(existing.updatedAt, reading.updatedAt)
      continue
    }

    grouped.set(groupKey, {
      id: groupKey,
      name: reading.credential.name,
      origin: reading.credential.origin,
      remainingUsd: reading.remainingUsd,
      usedUsd: reading.usedUsd,
      grantedUsd: reading.grantedUsd,
      unlimitedTokenQuota: reading.unlimitedTokenQuota,
      tokenLabels: labels,
      maskedKeys: [reading.credential.maskedKey],
      sourceKind: reading.sourceKind,
      error: reading.error,
      updatedAt: reading.updatedAt
    })
  }

  // Disambiguate entries that share the same vendor display name (e.g. main pool vs dedicated sub-quota key).
  const countByName = new Map<string, number>()
  for (const entry of grouped.values()) {
    countByName.set(entry.name, (countByName.get(entry.name) ?? 0) + 1)
  }
  for (const entry of grouped.values()) {
    if ((countByName.get(entry.name) ?? 0) > 1 && entry.tokenLabels.length > 0) {
      entry.name = `${entry.name} (${entry.tokenLabels[0]})`
    }
  }

  return [...grouped.values()]
}
