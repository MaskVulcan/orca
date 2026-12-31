import React, { useState } from 'react'
import { Coins, LoaderCircle, RefreshCw } from 'lucide-react'
import {
  formatRelayCompactText,
  formatRelayUsd,
  type RelayBalanceEntry
} from '#shared/agent-usage/relay-balance/relay-balance-types'
import { SelectedTextCopyMenu } from '@/components/clipboard/SelectedTextCopyMenu'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useLatchedOpen } from '@/hooks/use-latched-open'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS } from '../composition/status-bar-context-menu-policy'
import { STRONG_USAGE_TRACK_CLASS } from '../usage/usage-health-tone'
import { UsageBar } from '../usage/usage-meter'
import { useRelayBalances } from './use-relay-balances'

const LOW_BALANCE_USD = 20
const CRITICAL_BALANCE_USD = 5

function getUsedPercent(entry: RelayBalanceEntry): number | null {
  if (
    entry.grantedUsd === null ||
    entry.grantedUsd <= 0 ||
    entry.usedUsd === null ||
    !Number.isFinite(entry.usedUsd)
  ) {
    return null
  }
  return Math.max(0, Math.min(100, Math.round((entry.usedUsd / entry.grantedUsd) * 100)))
}

function getHostnameLabel(origin: string): string {
  try {
    return new URL(origin).hostname
  } catch {
    return origin
  }
}

function formatUpdatedClock(epochMs: number): string {
  try {
    return new Date(epochMs).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit'
    })
  } catch {
    return ''
  }
}

function RelayBalanceCard({ entry }: { entry: RelayBalanceEntry }): React.JSX.Element {
  const t = useTranslate()
  const usedPercent = getUsedPercent(entry)
  const isCritical =
    entry.error !== null ||
    (entry.remainingUsd !== null && entry.remainingUsd < CRITICAL_BALANCE_USD)

  return (
    <div className="space-y-1.5 border-b border-border/60 px-3 py-2.5 last:border-b-0">
      <div className="flex items-baseline justify-between gap-2">
        <div className="flex min-w-0 items-baseline gap-1.5">
          <span className="truncate text-xs font-semibold text-foreground">{entry.name}</span>
          <span className="truncate text-[10px] text-muted-foreground">
            {getHostnameLabel(entry.origin)}
          </span>
        </div>
        <span
          className={cn(
            'shrink-0 text-xs font-semibold tabular-nums',
            isCritical ? 'text-destructive' : 'text-foreground'
          )}
        >
          {entry.error
            ? t('statusBar.relayBalance.errorShort', 'ERR')
            : formatRelayUsd(entry.remainingUsd)}
        </span>
      </div>

      {entry.error ? (
        <div className="text-[11px] text-destructive">{entry.error}</div>
      ) : (
        <>
          {usedPercent !== null ? (
            <UsageBar
              usedPercent={usedPercent}
              display="remaining"
              tone="health"
              className="h-1.5"
              trackClassName={STRONG_USAGE_TRACK_CLASS}
            />
          ) : null}
          <div className="flex items-center justify-between gap-2 text-[11px] tabular-nums text-muted-foreground">
            <span>
              {t('statusBar.relayBalance.usedOfTotal', 'Used {{used}} / {{total}}', {
                used: formatRelayUsd(entry.usedUsd),
                total: formatRelayUsd(entry.grantedUsd)
              })}
            </span>
            {usedPercent !== null ? (
              <span>
                {t('statusBar.relayBalance.remainingPercent', '{{percent}}% left', {
                  percent: Math.max(0, 100 - usedPercent)
                })}
              </span>
            ) : null}
          </div>
        </>
      )}

      {entry.tokenLabels.length > 0 || entry.maskedKeys.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1 pt-0.5">
          {entry.tokenLabels.map((label) => (
            <span
              key={label}
              className="rounded bg-secondary px-1.5 py-0.5 text-[10px] font-medium text-secondary-foreground"
            >
              {label}
            </span>
          ))}
          {entry.maskedKeys.map((masked) => (
            <span
              key={masked}
              className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground"
            >
              {masked}
            </span>
          ))}
        </div>
      ) : null}
    </div>
  )
}

export const RelayBalanceStatusSegment = React.memo(
  function RelayBalanceStatusSegment(): React.JSX.Element | null {
    const t = useTranslate()
    const { snapshot, sourceHostLabel, isRefreshing, refresh } = useRelayBalances()
    const [open, setOpen] = useState(false)
    const hasOpened = useLatchedOpen(open)

    if (!snapshot || snapshot.entries.length === 0) {
      return null
    }

    const entries = snapshot.entries
    const compactSummary = formatRelayCompactText(entries)
    const hasCritical = entries.some(
      (e) => e.error !== null || (e.remainingUsd !== null && e.remainingUsd < CRITICAL_BALANCE_USD)
    )
    const hasLow = entries.some((e) => e.remainingUsd !== null && e.remainingUsd < LOW_BALANCE_USD)

    return (
      <Popover open={open} onOpenChange={setOpen}>
        <Tooltip>
          <TooltipTrigger asChild>
            <PopoverTrigger asChild>
              <button
                type="button"
                {...STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS}
                data-relay-balance-segment=""
                className="inline-flex cursor-pointer items-center gap-1.5 rounded px-1.5 py-0.5 transition-colors hover:bg-accent/70"
                aria-label={t('statusBar.relayBalance.ariaLabel', 'Relay Balance: {{summary}}', {
                  summary: compactSummary
                })}
              >
                {isRefreshing ? (
                  <LoaderCircle className="size-3 shrink-0 animate-spin text-muted-foreground" />
                ) : (
                  <Coins
                    className={cn(
                      'size-3 shrink-0',
                      hasCritical
                        ? 'text-destructive'
                        : hasLow
                          ? 'text-foreground'
                          : 'text-muted-foreground'
                    )}
                  />
                )}
                <span className="inline-flex items-center gap-1.5 text-[11px] font-medium tabular-nums">
                  {entries.map((entry, idx) => {
                    const entryCritical =
                      entry.error !== null ||
                      (entry.remainingUsd !== null && entry.remainingUsd < CRITICAL_BALANCE_USD)
                    return (
                      <React.Fragment key={entry.id}>
                        {idx > 0 ? (
                          <span aria-hidden="true" className="text-muted-foreground/60">
                            ·
                          </span>
                        ) : null}
                        <span
                          className={cn(
                            entryCritical
                              ? 'text-destructive'
                              : hasLow
                                ? 'text-foreground'
                                : 'text-muted-foreground'
                          )}
                        >
                          {entry.name}{' '}
                          {entry.error
                            ? t('statusBar.relayBalance.errorShort', 'ERR')
                            : formatRelayUsd(entry.remainingUsd)}
                        </span>
                      </React.Fragment>
                    )
                  })}
                </span>
              </button>
            </PopoverTrigger>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={6}>
            {t(
              'statusBar.relayBalance.tooltip',
              'Relay Balance — {{summary}} (click for details)',
              { summary: compactSummary }
            )}
          </TooltipContent>
        </Tooltip>

        {hasOpened ? (
          <PopoverContent
            tone="panel"
            wheelScroll
            side="top"
            align="start"
            sideOffset={8}
            {...STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS}
            className="w-[22rem] max-w-[calc(100vw-2rem)]"
            onOpenAutoFocus={(event) => event.preventDefault()}
          >
            <SelectedTextCopyMenu>
              <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-1.5">
                <div className="flex min-w-0 items-center gap-1.5 text-[11px] font-medium text-foreground">
                  <Coins className="size-3 shrink-0 text-muted-foreground" />
                  <span className="truncate">
                    {t('statusBar.relayBalance.popoverTitle', 'Relay Balance')}
                  </span>
                  {sourceHostLabel ? (
                    <span className="truncate rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                      {sourceHostLabel}
                    </span>
                  ) : null}
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  disabled={isRefreshing}
                  onClick={() => void refresh(true)}
                  title={t('statusBar.relayBalance.refreshAction', 'Refresh relay balances')}
                  aria-label={t('statusBar.relayBalance.refreshAction', 'Refresh relay balances')}
                >
                  <RefreshCw className={cn('size-3', isRefreshing && 'animate-spin')} />
                </Button>
              </div>

              <div className="max-h-[24rem] overflow-y-auto scrollbar-sleek">
                {entries.map((entry) => (
                  <RelayBalanceCard key={entry.id} entry={entry} />
                ))}
              </div>

              <div className="flex items-center justify-between border-t border-border/60 px-3 py-1.5 text-[10px] tabular-nums text-muted-foreground">
                <span>
                  {t('statusBar.relayBalance.updatedAt', 'Updated {{time}}', {
                    time: formatUpdatedClock(snapshot.fetchedAt)
                  })}
                </span>
                <span>{t('statusBar.relayBalance.currencyUsd', 'USD')}</span>
              </div>
            </SelectedTextCopyMenu>
          </PopoverContent>
        ) : null}
      </Popover>
    )
  }
)
