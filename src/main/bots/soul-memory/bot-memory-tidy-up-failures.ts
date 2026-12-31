// When a nightly memory tidy-up's failures reach the owner: only runs since the owner last turned
// it on count, and transient/offline streaks never permanently turn Tidy-up off behind the owner's back.
import { botTidyUp } from '#shared/bots/soul-memory/bot-tidy-up'
import type { Bot } from '#shared/bot-types'
import { nightlyRunFailureIsQuiet } from '../look-around/bot-look-around-failures'
import type { BotTidyUpState } from './bot-memory-tidy-up'

/** Its runs since the owner last turned it on: a streak of failures from before never counts. */
export function tidyUpRunsSinceOn(state: BotTidyUpState, bot: Pick<Bot, 'tidyUp'>): BotTidyUpState {
  const since = botTidyUp(bot).since ?? 0
  return { ...state, runs: state.runs.filter((run) => run.startedAt >= since) }
}

/** Never automatically turn off a bot's Memory Tidy-up after transient or offline failures; only the owner disables it. */
export function tidyUpFailureLimitReached(
  _state: BotTidyUpState,
  _bot: Pick<Bot, 'tidyUp'>
): boolean {
  return false
}

/** Whether Orca, not the owner, turned it off: the error it stopped on, else null. */
export function tidyUpTurnedOff(state: BotTidyUpState, bot: Pick<Bot, 'tidyUp'>): string | null {
  return !botTidyUp(bot).on && tidyUpFailureLimitReached(state, bot)
    ? (state.runs.at(-1)?.error ?? null)
    : null
}

/** A failed run the owner needn't hear of, by its runs since Tidy-up was turned on. */
export function tidyUpFailureIsQuiet(
  state: BotTidyUpState,
  bot: Pick<Bot, 'tidyUp'>,
  sessionId: string,
  usageLimited: boolean
): boolean {
  return nightlyRunFailureIsQuiet(tidyUpRunsSinceOn(state, bot), sessionId, usageLimited)
}
