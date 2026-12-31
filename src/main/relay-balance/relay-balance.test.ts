import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { MainHttpClient } from '../network/http-client'
import { discoverRelayCredentials, maskRelayApiKey } from './relay-balance-discovery'
import { computeRelayBalancesSnapshot } from './relay-balance-service'

const tempDirs: string[] = []

async function makeTempHome(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'orca-relay-balance-test-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      await rm(dir, { recursive: true, force: true })
    }
  }
})

describe('relay-balance discovery and billing aggregation', () => {
  it('masks API keys without exposing raw middle characters', () => {
    expect(maskRelayApiKey('sk-fake1234567890abcdef9876')).toBe('sk-fake…9876')
    expect(maskRelayApiKey('shortkey')).toBe('***')
  })

  it('discovers and deduplicates relay credentials across router settings, key files, and Claude tokens', async () => {
    const homeDir = await makeTempHome()
    await mkdir(join(homeDir, '.codex', 'company', 'router'), { recursive: true })
    await mkdir(join(homeDir, '.claude'), { recursive: true })

    const fakeAxhanKey = 'sk-fakeaxhan0000000000001111'
    const fake4RouterCodexKey = 'sk-fake4routercodex000002222'
    const fake4RouterClaudeA = 'sk-fake4routerclaudea0003333'
    const fake4RouterClaudeB = 'sk-fake4routerclaudeb0004444'

    await writeFile(join(homeDir, '.codex', 'company', 'aixhan-key'), `${fakeAxhanKey}\n`, 'utf8')
    await mkdir(join(homeDir, '.config', 'codex-proxy'), { recursive: true })
    await writeFile(
      join(homeDir, '.config', 'codex-proxy', 'api-key-weekly'),
      'sk-fakestaleaxhan00000009999\n',
      'utf8'
    )
    await writeFile(
      join(homeDir, '.codex', 'company', '4router-key'),
      `${fake4RouterCodexKey}\n`,
      'utf8'
    )
    await writeFile(
      join(homeDir, '.codex', 'company', 'router', 'settings.json'),
      JSON.stringify({
        relays: {
          axhan: {
            baseUrl: 'https://api.aixhan.com/v1',
            keyPath: join(homeDir, '.codex', 'company', 'aixhan-key')
          },
          '4router': {
            baseUrl: 'https://4router.ai/v1',
            keyPath: join(homeDir, '.codex', 'company', '4router-key')
          }
        }
      }),
      'utf8'
    )

    await writeFile(
      join(homeDir, '.claude', 'settings.json'),
      JSON.stringify({
        env: {
          ANTHROPIC_BASE_URL: 'https://4router.net',
          ANTHROPIC_AUTH_TOKEN: fake4RouterClaudeA
        }
      }),
      'utf8'
    )
    await writeFile(
      join(homeDir, '.claude', 'tokens.json'),
      JSON.stringify({
        cheapClaude: fake4RouterClaudeA,
        ClaudeMax: fake4RouterClaudeB
      }),
      'utf8'
    )

    const discovered = await discoverRelayCredentials({
      homeDir,
      orcaHomeDir: join(homeDir, '.orca'),
      etcRouterSettingsPath: null,
      env: {}
    })

    expect(discovered).toHaveLength(5)
    expect(discovered.map((c) => c.vendorKey)).toEqual([
      'axhan',
      '4router',
      'axhan',
      '4router',
      '4router'
    ])

    const mockHttpClient: MainHttpClient = {
      proxySession: () => null,
      fetch: async (url, init) => {
        const auth = new Headers(init?.headers).get('Authorization') ?? ''
        if (url.startsWith('https://api.aixhan.com/api/usage/token/')) {
          return new Response('Not Found', { status: 404 })
        }
        if (auth.includes('9999')) {
          return new Response('Unauthorized', { status: 401 })
        }
        if (url.startsWith('https://api.aixhan.com/v1/dashboard/billing/subscription')) {
          return Response.json({ hard_limit_usd: 2665, soft_limit_usd: 2665 })
        }
        if (url.startsWith('https://api.aixhan.com/v1/dashboard/billing/usage')) {
          return Response.json({ object: 'list', total_usage: 232087.56 })
        }
        if (url.includes('/api/usage/token/')) {
          const tokenName = auth.includes('2222')
            ? 'gpt'
            : auth.includes('3333')
              ? 'cc-cheap'
              : 'cc-max'
          return Response.json({
            code: true,
            data: {
              name: tokenName,
              total_available: 170_655_000,
              total_granted: 1_361_500_000,
              total_used: 1_190_845_000,
              unlimited_quota: true
            }
          })
        }
        return new Response('Unexpected URL', { status: 500 })
      }
    }

    const snapshot = await computeRelayBalancesSnapshot({
      discovery: {
        homeDir,
        orcaHomeDir: join(homeDir, '.orca'),
        etcRouterSettingsPath: null,
        env: {}
      },
      httpClient: mockHttpClient,
      nowMs: Date.UTC(2026, 11, 31)
    })

    expect(snapshot.configuredCount).toBe(5)
    expect(snapshot.entries).toHaveLength(2)

    const axhan = snapshot.entries.find((e) => e.name === 'axhan')
    expect(axhan).toBeDefined()
    expect(axhan?.remainingUsd).toBe(344.12)
    expect(axhan?.usedUsd).toBe(2320.88)
    expect(axhan?.grantedUsd).toBe(2665)
    expect(axhan?.sourceKind).toBe('openai-billing')
    expect(axhan?.maskedKeys).toEqual(['sk-fake…1111'])

    const fourRouter = snapshot.entries.find((e) => e.name === '4router')
    expect(fourRouter).toBeDefined()
    expect(fourRouter?.remainingUsd).toBe(341.31)
    expect(fourRouter?.usedUsd).toBe(2381.69)
    expect(fourRouter?.grantedUsd).toBe(2723)
    expect(fourRouter?.sourceKind).toBe('newapi-token')
    expect(fourRouter?.tokenLabels).toEqual(
      expect.arrayContaining(['gpt', 'cc-cheap', 'cheapClaude', 'cc-max', 'ClaudeMax'])
    )
    expect(fourRouter?.maskedKeys).toHaveLength(3)
    // Ensure raw secrets never appear anywhere in serialized output.
    const serialized = JSON.stringify(snapshot)
    expect(serialized).not.toContain(fakeAxhanKey)
    expect(serialized).not.toContain(fake4RouterCodexKey)
    expect(serialized).not.toContain(fake4RouterClaudeA)
    expect(serialized).not.toContain(fake4RouterClaudeB)
  })
})
