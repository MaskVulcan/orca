import { useCallback, useEffect, useRef, useState } from 'react'
import type { RelayBalancesSnapshot } from '#shared/agent-usage/relay-balance/relay-balance-types'
import { isWslHostRuntimeEnvironment } from '#shared/remote-runtime/host-catalog/runtime-environments'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { RELAY_BALANCE_FORCE_REFRESH_EVENT } from './relay-balance-refresh-event'

const RELAY_BALANCE_POLL_INTERVAL_MS = 5 * 60_000
const REMOTE_FALLBACK_TIMEOUT_MS = 10_000

export type RelayBalanceViewState = {
  snapshot: RelayBalancesSnapshot | null
  sourceHostLabel: string | null
  isRefreshing: boolean
  refresh: (forceRefresh?: boolean) => Promise<void>
}

async function resolveRelayBalancesSnapshot(forceRefresh: boolean): Promise<{
  snapshot: RelayBalancesSnapshot | null
  hostLabel: string | null
}> {
  let resolvedSnapshot: RelayBalancesSnapshot | null = null
  let resolvedHostLabel: string | null = null

  try {
    resolvedSnapshot = await callRuntimeRpc(
      { kind: 'local' },
      'accounts.relayBalances',
      { forceRefresh },
      { background: !forceRefresh }
    )
  } catch {
    resolvedSnapshot = null
  }

  // Thin-client fallback (e.g. a home desktop without local key files paired to a cloud Orca server).
  if (!resolvedSnapshot || resolvedSnapshot.configuredCount === 0) {
    const envs = useAppStore.getState().runtimeEnvironments
    for (const env of envs) {
      if (isWslHostRuntimeEnvironment(env)) {
        continue
      }
      try {
        const remoteSnap = await callRuntimeRpc(
          { kind: 'environment', environmentId: env.id },
          'accounts.relayBalances',
          { forceRefresh },
          {
            background: true,
            wake: false,
            skipCompatibilityCheck: true,
            timeoutMs: REMOTE_FALLBACK_TIMEOUT_MS
          }
        )
        if (remoteSnap.configuredCount > 0) {
          resolvedSnapshot = remoteSnap
          resolvedHostLabel = env.name.trim() || env.id
          break
        }
      } catch {
        // Older or offline remote servers safely skip fallback.
      }
    }
  }

  return { snapshot: resolvedSnapshot, hostLabel: resolvedHostLabel }
}

async function runRelayRefreshWithLock(
  forceRefresh: boolean,
  inFlightRef: { current: boolean },
  mountedRef: { current: boolean },
  setIsRefreshing: (value: boolean) => void,
  onResolved: (snapshot: RelayBalancesSnapshot, hostLabel: string | null) => void
): Promise<void> {
  if (inFlightRef.current) {
    return
  }
  inFlightRef.current = true
  if (mountedRef.current) {
    setIsRefreshing(true)
  }
  try {
    const { snapshot, hostLabel } = await resolveRelayBalancesSnapshot(forceRefresh)
    if (mountedRef.current && snapshot) {
      onResolved(snapshot, hostLabel)
    }
  } finally {
    inFlightRef.current = false
    if (mountedRef.current) {
      setIsRefreshing(false)
    }
  }
}

export function useRelayBalances(): RelayBalanceViewState {
  const runtimeEnvironments = useAppStoreKey('runtimeEnvironments')
  const [snapshot, setSnapshot] = useState<RelayBalancesSnapshot | null>(null)
  const [sourceHostLabel, setSourceHostLabel] = useState<string | null>(null)
  const [isRefreshing, setIsRefreshing] = useState(false)
  const mountedRef = useRef(true)
  const inFlightRef = useRef(false)

  const refresh = useCallback(async (forceRefresh = false): Promise<void> => {
    await runRelayRefreshWithLock(
      forceRefresh,
      inFlightRef,
      mountedRef,
      setIsRefreshing,
      (nextSnapshot, nextHostLabel) => {
        setSnapshot(nextSnapshot)
        setSourceHostLabel(nextHostLabel)
      }
    )
  }, [])

  useEffect(() => {
    mountedRef.current = true
    void refresh(false)
    const onForceRefresh = (): void => {
      void refresh(true)
    }
    window.addEventListener(RELAY_BALANCE_FORCE_REFRESH_EVENT, onForceRefresh)
    const stopInterval = installWindowVisibilityInterval({
      run: () => void refresh(false),
      intervalMs: RELAY_BALANCE_POLL_INTERVAL_MS,
      slowWhileUnfocused: true
    })
    return () => {
      mountedRef.current = false
      window.removeEventListener(RELAY_BALANCE_FORCE_REFRESH_EVENT, onForceRefresh)
      stopInterval()
    }
  }, [refresh, runtimeEnvironments.length])

  return {
    snapshot,
    sourceHostLabel,
    isRefreshing,
    refresh
  }
}
