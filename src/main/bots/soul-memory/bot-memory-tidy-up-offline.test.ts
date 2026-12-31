import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { Bot } from '#shared/bot-types'
import { LOOK_FAILURES_TO_TURN_OFF } from '../look-around/bot-look-around-failures'
import { EMPTY_BOT_LOOK, type BotLookState } from '../look-around/bot-look-around-state'
import type { BotTurnEnd } from '../runs/bot-run-turn-watch'
import type { TidyUpFiles } from './bot-memory-ops-pilot'
import { createBotMemoryRecord } from './bot-memory-record'
import { tidyUpFailureLimitReached } from './bot-memory-tidy-up-failures'
import { BotTidyUpRunner } from './bot-memory-tidy-up-runner'
import type { BotTidyUpRunnerDeps } from './bot-memory-tidy-up-runner-deps'
import { tidyUpState } from './bot-memory-tidy-up'

const DAY_AFTERNOON = new Date(2026, 11, 31, 14, 30).getTime()

function buildTestDeps() {
  const bot: Bot = {
    id: 'bot-offline-test',
    name: 'Infra Bot',
    hostId: 'local',
    folder: 'bot-offline-test',
    folderWorkspaceId: 'fw-offline',
    agent: 'antigravity',
    tidyUp: { on: true, every: 'night', at: '13:00' },
    avatar: null,
    paused: false,
    permissionMode: 'ask',
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    chatSessionId: null,
    linear: null,
    github: null,
    createdAt: 0,
    updatedAt: 0
  }
  const states = new Map<string, BotLookState>()
  const ends = new Map<string, (end: BotTurnEnd) => void>()
  const memoryText = new Map<string, string>([[join('/homes/bot-offline-test', 'MEMORY.md'), '']])
  const fs: TidyUpFiles = {
    readText: async (p) => memoryText.get(p) ?? '',
    statFile: async () => null,
    writeText: async (p, text) => (memoryText.set(p, text), true),
    replaceText: async (p, _before, after) => (memoryText.set(p, after), true),
    makeDirectory: async () => {}
  }
  const turnOff = vi.fn(async () => {})
  const startConversation = vi.fn(
    async (_b: Bot, input: { sessionId?: string; beforeDelivery?: () => void }) => {
      input.beforeDelivery?.()
      return { sessionId: input.sessionId!, clientMessageId: 'm', fingerprint: 'f' }
    }
  )

  const deps: BotTidyUpRunnerDeps = {
    bots: () => [bot],
    store: {
      get: (botId) => states.get(botId) ?? EMPTY_BOT_LOOK,
      update: (botId, change) => {
        const { state, result } = change(states.get(botId) ?? EMPTY_BOT_LOOK)
        states.set(botId, state)
        return result
      }
    },
    newChats: async () => [{ title: null, lines: [{ by: 'owner', text: 'remember NPU triage' }] }],
    busy: () => false,
    memory: createBotMemoryRecord(fs),
    fs,
    memoryFiles: async () => [],
    ownSkills: async () => '',
    homeFolder: (b) => `/homes/${b.id}`,
    sessions: {
      startConversation,
      release: async () => {}
    },
    watchTurns: async () => ({
      next: (send) =>
        new Promise<BotTurnEnd>((resolve) => {
          ends.set(send.sessionId, resolve)
        }),
      dispose: () => {}
    }),
    stopTurn: async () => ({ outcome: 'accepted' }),
    turnRunning: () => false,
    usageLimitOf: async () => null,
    noteTidied: () => {},
    turnOff,
    power: {
      settled: () => true,
      checkFullWake: async () => true,
      suspends: () => 0,
      epoch: () => 0,
      awakeNow: () => 0,
      wallNow: () => DAY_AFTERNOON,
      holdAwake: () => () => {}
    },
    now: () => DAY_AFTERNOON
  }

  return { bot, states, ends, deps, turnOff, startConversation }
}

describe('BotTidyUpRunner offline deferral and no-auto-disable guard', () => {
  it('quietly defers scheduled Tidy-up while offline and runs once network recovers', async () => {
    const { states, ends, deps, startConversation } = buildTestDeps()
    let online = false
    deps.networkReachable = vi.fn(async () => online)

    const runner = new BotTidyUpRunner(deps)
    await runner.tick()

    expect(startConversation).not.toHaveBeenCalled()
    expect(tidyUpState(states.get('bot-offline-test') ?? {}).runs).toHaveLength(0)

    // Network comes back online later in the afternoon: scheduled Tidy-up now runs cleanly.
    online = true
    await runner.tick()
    await vi.waitFor(() => expect(startConversation).toHaveBeenCalledTimes(1))

    const sessionId = [...ends.keys()][0]!
    ends.get(sessionId)?.({
      outcome: 'success',
      message: 'BEGIN MEMORY.md\n- 2026-12-31 User prefers NPU triage notes\nEND MEMORY.md'
    })
    await vi.waitFor(() =>
      expect(tidyUpState(states.get('bot-offline-test') ?? {}).through).toBe(DAY_AFTERNOON)
    )
  })

  it('never automatically disables Tidy-up even after many consecutive failed runs', async () => {
    const { bot, states, ends, deps, turnOff, startConversation } = buildTestDeps()
    const priorFailures = Array.from({ length: LOOK_FAILURES_TO_TURN_OFF + 5 }, (_, i) => ({
      sessionId: `fail-${i}`,
      startedAt: DAY_AFTERNOON - (i + 2) * 86_400_000,
      endedAt: DAY_AFTERNOON - (i + 2) * 86_400_000 + 1000,
      error: 'failed'
    }))
    states.set('bot-offline-test', { ...EMPTY_BOT_LOOK, tidyUp: { runs: priorFailures } })

    expect(tidyUpFailureLimitReached({ runs: priorFailures }, bot)).toBe(false)

    const runner = new BotTidyUpRunner(deps)
    await runner.tick()
    await vi.waitFor(() => expect(startConversation).toHaveBeenCalledTimes(1))

    const sessionId = [...ends.keys()][0]!
    ends.get(sessionId)?.({ outcome: 'error', errorMessage: 'network error' })
    await vi.waitFor(() => expect(runner.slots.holds('bot-offline-test')).toBe(false))

    expect(turnOff).not.toHaveBeenCalled()
  })
})
