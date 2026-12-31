import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { parse as parseToml } from 'smol-toml'

export type DiscoveredRelayCredential = {
  vendorKey: string
  name: string
  origin: string
  apiKey: string
  maskedKey: string
  labels: string[]
}

type RawRelayCandidate = {
  name?: string
  baseUrl: string
  apiKey: string
  label?: string
}

const SKIPPED_OFFICIAL_HOSTS = new Set([
  'api.openai.com',
  'chatgpt.com',
  'api.anthropic.com',
  'claude.ai',
  'generativelanguage.googleapis.com',
  'api.deepseek.com',
  'localhost',
  '127.0.0.1',
  '::1',
  '0.0.0.0'
])

export function maskRelayApiKey(rawKey: string): string {
  const key = rawKey.trim()
  if (key.length <= 12) {
    return '***'
  }
  return `${key.slice(0, 7)}…${key.slice(-4)}`
}

export function normalizeRelayOrigin(rawUrl: string): {
  origin: string
  hostname: string
} | null {
  const trimmed = rawUrl.trim()
  if (!trimmed) {
    return null
  }
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null
    }
    const hostname = parsed.hostname.toLowerCase()
    if (!hostname || SKIPPED_OFFICIAL_HOSTS.has(hostname)) {
      return null
    }
    return { origin: parsed.origin, hostname }
  } catch {
    return null
  }
}

export function inferRelayVendor(
  hostname: string,
  explicitName?: string
): { vendorKey: string; displayName: string } {
  if (
    hostname === 'api.aixhan.com' ||
    hostname.endsWith('.aixhan.com') ||
    hostname === 'aixhan.com'
  ) {
    const custom = explicitName?.trim()
    const displayName =
      custom && !isGenericRelayLabel(custom) && custom.toLowerCase() !== 'aixhan' ? custom : 'axhan'
    return { vendorKey: 'axhan', displayName }
  }
  if (
    hostname === '4router.ai' ||
    hostname.endsWith('.4router.ai') ||
    hostname === '4router.net' ||
    hostname.endsWith('.4router.net')
  ) {
    return { vendorKey: '4router', displayName: '4router' }
  }
  const cleanExplicit = explicitName?.trim()
  if (cleanExplicit && !isGenericRelayLabel(cleanExplicit)) {
    return { vendorKey: cleanExplicit.toLowerCase(), displayName: cleanExplicit }
  }
  const stripped = hostname.replace(/^(?:api|open|gateway|proxy|relay)\./i, '')
  const brand = stripped.split('.')[0] || hostname
  return { vendorKey: brand.toLowerCase(), displayName: brand }
}

function isGenericRelayLabel(label: string): boolean {
  const lower = label.trim().toLowerCase()
  return (
    lower === '' ||
    lower === 'default' ||
    lower === 'relay' ||
    lower === 'proxy' ||
    lower === 'claude' ||
    lower === 'codex' ||
    lower === 'openai' ||
    lower === 'anthropic'
  )
}

async function readTextIfPresent(filePath: string): Promise<string | null> {
  try {
    const text = await readFile(filePath, 'utf8')
    const trimmed = text.trim()
    return trimmed.length > 0 ? trimmed : null
  } catch {
    return null
  }
}

async function readJsonIfPresent(filePath: string): Promise<unknown> {
  const text = await readTextIfPresent(filePath)
  if (!text) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(text)
    return parsed
  } catch {
    return null
  }
}

function expandHomePath(rawPath: string, homeDir: string): string {
  const trimmed = rawPath.trim()
  if (trimmed === '~') {
    return homeDir
  }
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return join(homeDir, trimmed.slice(2))
  }
  return isAbsolute(trimmed) ? trimmed : resolve(homeDir, trimmed)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

async function resolveKeyFromObject(
  entry: Record<string, unknown>,
  homeDir: string
): Promise<string | null> {
  for (const field of ['apiKey', 'key', 'token', 'authToken']) {
    const inline = entry[field]
    if (typeof inline === 'string' && inline.trim().length > 0) {
      return inline.trim()
    }
  }
  for (const pathField of ['keyPath', 'apiKeyPath', 'tokenPath']) {
    const keyPath = entry[pathField]
    if (typeof keyPath === 'string' && keyPath.trim().length > 0) {
      const resolved = await readTextIfPresent(expandHomePath(keyPath, homeDir))
      if (resolved) {
        return resolved.split(/\r?\n/, 1)[0]?.trim() ?? null
      }
    }
  }
  return null
}

async function collectFromRelaySettingsJson(
  filePath: string,
  homeDir: string,
  out: RawRelayCandidate[]
): Promise<void> {
  const parsed = await readJsonIfPresent(filePath)
  if (!isRecord(parsed)) {
    return
  }
  if (Array.isArray(parsed.relays)) {
    for (const item of parsed.relays) {
      if (!isRecord(item)) {
        continue
      }
      const baseUrl =
        typeof item.baseUrl === 'string'
          ? item.baseUrl
          : typeof item.url === 'string'
            ? item.url
            : null
      const apiKey = await resolveKeyFromObject(item, homeDir)
      if (baseUrl && apiKey) {
        const name = typeof item.name === 'string' ? item.name : undefined
        const label = typeof item.label === 'string' ? item.label : name
        out.push({ name, baseUrl, apiKey, label })
      }
    }
  } else if (isRecord(parsed.relays)) {
    for (const [relayName, item] of Object.entries(parsed.relays)) {
      if (!isRecord(item)) {
        continue
      }
      const baseUrl =
        typeof item.baseUrl === 'string'
          ? item.baseUrl
          : typeof item.url === 'string'
            ? item.url
            : null
      const apiKey = await resolveKeyFromObject(item, homeDir)
      if (baseUrl && apiKey) {
        const label = typeof item.label === 'string' ? item.label : relayName
        out.push({ name: relayName, baseUrl, apiKey, label })
      }
    }
  }

  if (typeof parsed.relayBaseUrl === 'string' && typeof parsed.relayKeyPath === 'string') {
    const apiKey = await readTextIfPresent(expandHomePath(parsed.relayKeyPath, homeDir))
    const firstLine = apiKey?.split(/\r?\n/, 1)[0]?.trim()
    if (firstLine) {
      out.push({ baseUrl: parsed.relayBaseUrl, apiKey: firstLine })
    }
  }
}

async function collectFromKnownKeyFiles(homeDir: string, out: RawRelayCandidate[]): Promise<void> {
  const knownFiles: readonly {
    relPath: string
    name: string
    baseUrl: string
    label: string
  }[] = [
    {
      relPath: join('.codex', 'company', 'aixhan-key'),
      name: 'axhan',
      baseUrl: 'https://api.aixhan.com',
      label: 'codex'
    },
    {
      relPath: join('.codex', 'company', 'axhan-key'),
      name: 'axhan',
      baseUrl: 'https://api.aixhan.com',
      label: 'codex'
    },
    {
      relPath: join('.codex', 'company', '4router-key'),
      name: '4router',
      baseUrl: 'https://4router.ai',
      label: 'codex'
    },
    {
      relPath: join('.config', 'codex-proxy', 'api-key'),
      name: 'axhan',
      baseUrl: 'https://api.aixhan.com',
      label: 'codex'
    },
    {
      relPath: join('.config', 'codex-proxy', 'api-key-weekly'),
      name: 'axhan',
      baseUrl: 'https://api.aixhan.com',
      label: 'weekly'
    },
    {
      relPath: join('.config', 'codex-proxy', 'api-key-4router'),
      name: '4router',
      baseUrl: 'https://4router.ai',
      label: 'codex'
    }
  ]

  await Promise.all(
    knownFiles.map(async (spec) => {
      const content = await readTextIfPresent(join(homeDir, spec.relPath))
      const apiKey = content?.split(/\r?\n/, 1)[0]?.trim()
      if (apiKey) {
        out.push({
          name: spec.name,
          baseUrl: spec.baseUrl,
          apiKey,
          label: spec.label
        })
      }
    })
  )
}

function extractBearerToken(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null
  }
  const match = /^Bearer\s+(\S+)$/i.exec(value.trim())
  return match ? match[1] : null
}

async function collectFromCodexConfigToml(
  homeDir: string,
  env: NodeJS.ProcessEnv,
  out: RawRelayCandidate[]
): Promise<void> {
  const rawToml = await readTextIfPresent(join(homeDir, '.codex', 'config.toml'))
  if (!rawToml) {
    return
  }
  let parsed: unknown
  try {
    parsed = parseToml(rawToml)
  } catch {
    return
  }
  if (!isRecord(parsed)) {
    return
  }
  const providers = parsed.model_providers
  if (!isRecord(providers)) {
    return
  }
  for (const [providerId, providerValue] of Object.entries(providers)) {
    if (!isRecord(providerValue)) {
      continue
    }
    const baseUrl = typeof providerValue.base_url === 'string' ? providerValue.base_url : null
    if (!baseUrl || !normalizeRelayOrigin(baseUrl)) {
      continue
    }
    let apiKey: string | null = null
    if (isRecord(providerValue.http_headers)) {
      apiKey =
        extractBearerToken(providerValue.http_headers.Authorization) ??
        extractBearerToken(providerValue.http_headers.authorization)
    }
    if (!apiKey && typeof providerValue.env_key === 'string') {
      const envVal = env[providerValue.env_key]?.trim()
      if (envVal) {
        apiKey = envVal
      }
    }
    if (apiKey) {
      out.push({
        name: providerId,
        baseUrl,
        apiKey,
        label: providerId
      })
    }
  }
}

async function collectFromClaudeConfigs(homeDir: string, out: RawRelayCandidate[]): Promise<void> {
  const claudeDir = join(homeDir, '.claude')
  const [settings, tokens] = await Promise.all([
    readJsonIfPresent(join(claudeDir, 'settings.json')),
    readJsonIfPresent(join(claudeDir, 'tokens.json'))
  ])

  let defaultClaudeBaseUrl: string | null = null
  if (isRecord(settings) && isRecord(settings.env)) {
    const baseUrl =
      typeof settings.env.ANTHROPIC_BASE_URL === 'string' ? settings.env.ANTHROPIC_BASE_URL : null
    if (baseUrl && normalizeRelayOrigin(baseUrl)) {
      defaultClaudeBaseUrl = baseUrl
      const authToken =
        typeof settings.env.ANTHROPIC_AUTH_TOKEN === 'string'
          ? settings.env.ANTHROPIC_AUTH_TOKEN.trim()
          : typeof settings.env.ANTHROPIC_API_KEY === 'string'
            ? settings.env.ANTHROPIC_API_KEY.trim()
            : null
      if (authToken) {
        out.push({
          baseUrl,
          apiKey: authToken,
          label: 'claude'
        })
      }
    }
  }

  if (isRecord(tokens)) {
    for (const [tokenLabel, tokenEntry] of Object.entries(tokens)) {
      if (typeof tokenEntry === 'string' && tokenEntry.trim().length > 0) {
        if (defaultClaudeBaseUrl) {
          out.push({
            baseUrl: defaultClaudeBaseUrl,
            apiKey: tokenEntry.trim(),
            label: tokenLabel
          })
        }
      } else if (isRecord(tokenEntry)) {
        const entryUrl =
          typeof tokenEntry.baseUrl === 'string'
            ? tokenEntry.baseUrl
            : typeof tokenEntry.url === 'string'
              ? tokenEntry.url
              : defaultClaudeBaseUrl
        const apiKey = await resolveKeyFromObject(tokenEntry, homeDir)
        if (entryUrl && apiKey) {
          out.push({
            baseUrl: entryUrl,
            apiKey,
            label: tokenLabel
          })
        }
      }
    }
  }
}

export type DiscoverRelayOptions = {
  homeDir?: string
  orcaHomeDir?: string
  etcRouterSettingsPath?: string | null
  env?: NodeJS.ProcessEnv
}

export async function discoverRelayCredentials(
  options: DiscoverRelayOptions = {}
): Promise<DiscoveredRelayCredential[]> {
  const env = options.env ?? process.env
  const homeDir = options.homeDir ?? homedir()
  const orcaHomeDir = options.orcaHomeDir ?? (env.ORCA_HOME?.trim() || join(homeDir, '.orca'))
  const etcSettingsPath =
    options.etcRouterSettingsPath !== undefined
      ? options.etcRouterSettingsPath
      : process.platform === 'win32'
        ? null
        : '/etc/codex-router/settings.json'

  const rawCandidates: RawRelayCandidate[] = []

  await collectFromRelaySettingsJson(
    join(orcaHomeDir, 'relay-balances.json'),
    homeDir,
    rawCandidates
  )
  await collectFromRelaySettingsJson(
    join(homeDir, '.codex', 'company', 'router', 'settings.json'),
    homeDir,
    rawCandidates
  )
  if (etcSettingsPath) {
    await collectFromRelaySettingsJson(etcSettingsPath, homeDir, rawCandidates)
  }
  await collectFromRelaySettingsJson(
    join(homeDir, '.config', 'codex-proxy', 'relays.json'),
    homeDir,
    rawCandidates
  )
  await collectFromKnownKeyFiles(homeDir, rawCandidates)
  await collectFromCodexConfigToml(homeDir, env, rawCandidates)
  await collectFromClaudeConfigs(homeDir, rawCandidates)

  const byVendorAndKey = new Map<string, DiscoveredRelayCredential>()
  for (const candidate of rawCandidates) {
    const normalized = normalizeRelayOrigin(candidate.baseUrl)
    const apiKey = candidate.apiKey.trim()
    if (!normalized || !apiKey) {
      continue
    }
    const { vendorKey, displayName } = inferRelayVendor(normalized.hostname, candidate.name)
    const dedupeKey = `${vendorKey}\0${apiKey}`
    const existing = byVendorAndKey.get(dedupeKey)
    const cleanLabel = candidate.label?.trim()
    if (existing) {
      if (cleanLabel && !existing.labels.includes(cleanLabel)) {
        existing.labels.push(cleanLabel)
      }
      continue
    }
    byVendorAndKey.set(dedupeKey, {
      vendorKey,
      name: displayName,
      origin: normalized.origin,
      apiKey,
      maskedKey: maskRelayApiKey(apiKey),
      labels: cleanLabel ? [cleanLabel] : []
    })
  }

  return [...byVendorAndKey.values()]
}
