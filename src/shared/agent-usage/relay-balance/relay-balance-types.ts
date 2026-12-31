export type RelayBalanceSourceKind = 'newapi-token' | 'openai-billing'

export type RelayBalanceEntry = {
  /** Stable identifier for this relay pool or token row. */
  id: string
  /** Short display name (e.g. "axhan", "4router"). */
  name: string
  /** Canonical relay origin (e.g. "https://api.aixhan.com"). */
  origin: string
  /** Remaining USD balance, or null if the query failed. */
  remainingUsd: number | null
  /** Used USD balance, or null when unavailable. */
  usedUsd: number | null
  /** Total granted / hard-limit USD balance, or null when unavailable. */
  grantedUsd: number | null
  /** True when the token draws from an account-wide pool rather than a dedicated sub-quota. */
  unlimitedTokenQuota: boolean
  /** Friendly token/profile labels covered by this entry. */
  tokenLabels: string[]
  /** Masked API key fingerprints (never raw secrets). */
  maskedKeys: string[]
  /** Billing endpoint protocol that answered. */
  sourceKind: RelayBalanceSourceKind | null
  /** Human-readable error message when fetching failed. */
  error: string | null
  /** Epoch milliseconds when this entry was fetched. */
  updatedAt: number
}

export type RelayBalancesSnapshot = {
  /** Number of unique relay credentials discovered on this host. */
  configuredCount: number
  /** Deduplicated relay balance entries. */
  entries: RelayBalanceEntry[]
  /** Epoch milliseconds when this snapshot was produced. */
  fetchedAt: number
}

export function formatRelayUsd(amount: number | null): string {
  if (amount === null || !Number.isFinite(amount)) {
    return '—'
  }
  const sign = amount < 0 ? '-' : ''
  const abs = Math.abs(amount)
  return `${sign}$${abs.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  })}`
}

export function formatRelayCompactText(entries: readonly RelayBalanceEntry[]): string {
  return entries
    .map(
      (entry) =>
        `${entry.name} ${entry.remainingUsd !== null ? formatRelayUsd(entry.remainingUsd) : 'ERR'}`
    )
    .join(' · ')
}
