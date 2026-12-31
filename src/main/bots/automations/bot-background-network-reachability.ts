import { createConnection } from 'node:net'
import { getMainHttpClient, type MainHttpClient } from '../../network/http-client'
import { fetchWithNodeEnvProxy } from '../../network/node-env-proxy-fetch'

const GOOGLE_PROBE_URLS = ['https://www.googleapis.com/generate_204'] as const
const GENERAL_PROBE_URLS = [
  'https://www.googleapis.com/generate_204',
  'https://cloudflare.com/cdn-cgi/trace'
] as const

const COMMON_LOCAL_PROXY_PORTS = [17890, 17891, 7890, 7897, 10809] as const
const LOCAL_PORT_PROBE_TIMEOUT_MS = 350
const HTTPS_PROBE_TIMEOUT_MS = 3_500
const REACHABILITY_CACHE_TTL_MS = 15_000

type ProbeFamily = 'google' | 'general'

const cachedByFamily = new Map<ProbeFamily, { reachable: boolean; checkedAt: number }>()
const inFlightByFamily = new Map<ProbeFamily, Promise<boolean>>()

function probeFamilyForAgent(agent: string): ProbeFamily {
  return agent === 'antigravity' || agent === 'gemini' ? 'google' : 'general'
}

function isTcpPortListening(host: string, port: number, timeoutMs: number): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let settled = false
    const finish = (ok: boolean): void => {
      if (settled) {
        return
      }
      settled = true
      socket.destroy()
      resolve(ok)
    }
    const socket = createConnection({ host, port })
    socket.setTimeout(timeoutMs)
    socket.once('connect', () => finish(true))
    socket.once('timeout', () => finish(false))
    socket.once('error', () => finish(false))
  })
}

async function discoverOpenLocalProxyUrls(): Promise<string[]> {
  const configured =
    process.env.ORCA_BACKGROUND_PROXY_URL?.trim() ||
    process.env.HTTPS_PROXY?.trim() ||
    process.env.https_proxy?.trim() ||
    process.env.HTTP_PROXY?.trim() ||
    process.env.http_proxy?.trim()

  const checks = await Promise.all(
    COMMON_LOCAL_PROXY_PORTS.map(async (port) =>
      (await isTcpPortListening('127.0.0.1', port, LOCAL_PORT_PROBE_TIMEOUT_MS))
        ? `http://127.0.0.1:${port}`
        : null
    )
  )
  const urls: string[] = []
  if (configured && /^https?:\/\//i.test(configured)) {
    urls.push(configured)
  }
  for (const candidate of checks) {
    if (candidate && !urls.includes(candidate)) {
      urls.push(candidate)
    }
  }
  return urls
}

async function probeUrlThroughProxy(url: string, proxyUrl: string): Promise<boolean> {
  try {
    const response = await fetchWithNodeEnvProxy(
      url,
      {
        method: 'HEAD',
        redirect: 'manual',
        signal: AbortSignal.timeout(HTTPS_PROBE_TIMEOUT_MS)
      },
      {
        HTTPS_PROXY: proxyUrl,
        HTTP_PROXY: proxyUrl,
        NO_PROXY: ''
      }
    )
    await response.body?.cancel().catch(() => undefined)
    return response.status >= 200 && response.status < 500
  } catch {
    return false
  }
}

async function probeUrlDirect(httpClient: MainHttpClient, url: string): Promise<boolean> {
  try {
    const response = await httpClient.fetch(url, {
      method: 'HEAD',
      redirect: 'manual',
      credentials: 'omit',
      signal: AbortSignal.timeout(HTTPS_PROBE_TIMEOUT_MS)
    })
    await response.body?.cancel().catch(() => undefined)
    return response.status >= 200 && response.status < 500
  } catch {
    return false
  }
}

export async function probeBotBackgroundNetwork(
  agent: string,
  options?: {
    httpClient?: MainHttpClient
    proxyUrls?: readonly string[]
  }
): Promise<boolean> {
  const family = probeFamilyForAgent(agent)
  const urls = family === 'google' ? GOOGLE_PROBE_URLS : GENERAL_PROBE_URLS
  const proxyUrls = options?.proxyUrls ?? (await discoverOpenLocalProxyUrls())

  // Probe via active local proxy tunnels first so firewalled/proxied hosts answer in ~150ms.
  for (const proxyUrl of proxyUrls) {
    for (const url of urls) {
      if (await probeUrlThroughProxy(url, proxyUrl)) {
        return true
      }
    }
  }

  const httpClient = options?.httpClient ?? getMainHttpClient()
  for (const url of urls) {
    if (await probeUrlDirect(httpClient, url)) {
      return true
    }
  }

  return false
}

/**
 * Checks whether external upstream AI endpoints are reachable before starting a scheduled
 * background Bot run (Tidy-up / Look around). When offline or when a required proxy bridge
 * is down, callers quietly defer the run to a later tick without recording a failure.
 */
export async function isBotBackgroundNetworkReachable(agent: string): Promise<boolean> {
  const family = probeFamilyForAgent(agent)
  const now = Date.now()
  const cached = cachedByFamily.get(family)
  if (cached && now - cached.checkedAt < REACHABILITY_CACHE_TTL_MS) {
    return cached.reachable
  }
  const existing = inFlightByFamily.get(family)
  if (existing) {
    return existing
  }
  const task = probeBotBackgroundNetwork(agent).then((reachable) => {
    cachedByFamily.set(family, { reachable, checkedAt: Date.now() })
    return reachable
  })
  inFlightByFamily.set(family, task)
  try {
    return await task
  } finally {
    if (inFlightByFamily.get(family) === task) {
      inFlightByFamily.delete(family)
    }
  }
}
