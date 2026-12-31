import { defineMethod, notShared } from '../../core'
import { RelayBalancesParams } from '#shared/rpc-contract/accounts/accounts-params'
import { getRelayBalancesSnapshot } from '../../../../relay-balance/relay-balance-service'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'

export const RELAY_BALANCE_METHODS = [
  defineMethod({
    name: 'accounts.relayBalances',
    ...notShared('workspace'),
    callers: { phone: 'paired-desktop', teammate: 'refused' },
    params: RelayBalancesParams,
    handler: async (params): Promise<RpcResultByMethod['accounts.relayBalances']> =>
      getRelayBalancesSnapshot({ forceRefresh: params.forceRefresh === true })
  })
] as const
