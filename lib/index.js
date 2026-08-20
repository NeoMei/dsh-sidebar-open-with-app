/**
 * dsh-sidebar-open-with-app host half: a single fenced JSON route that opens
 * an absolute filesystem path with the Host OS's default application (WPS for
 * .docx when it is the file association). The route carries the same
 * browser-trust fence as better-sidebar's routes (loopback / trusted host +
 * same-origin), so a cross-site page cannot trigger arbitrary `open` calls.
 */
import { execFile } from 'node:child_process'
import { isAbsolute } from 'node:path'

/** Plugin identity for cordis.yml rows. */
export const name = 'dsh-sidebar-open-with-app'

/** Host services required: the webserver (route) + web runtime (trust fence). */
export const inject = ['webServer', 'webRuntime']

/** Body size bound (defense against unbounded reads). */
const MAX_BODY_BYTES = 1 << 20

function header(headers, name) {
  const value = headers[name]
  return typeof value === 'string' ? value : undefined
}

/** Whether a hostname names the local loopback authority (mirror of better-sidebar's fence). */
function isLoopbackHostname(hostname) {
  if (hostname === 'localhost' || hostname === '[::1]') return true
  const parts = hostname.split('.')
  return parts.length === 4
    && parts[0] === '127'
    && parts.every(part => /^\d{1,3}$/.test(part) && Number(part) <= 255)
}

function parseAuthority(authority) {
  try {
    return new URL(`http://${authority}`)
  } catch {
    return undefined
  }
}

/**
 * Canonical authority form: hostname, or hostname:port when a port was written
 * (faithful copy of better-sidebar's fence so a trusted host does not silently
 * match any port).
 */
function canonicalAuthority(entry, entryUrl) {
  const port = entryUrl.port !== '' ? entryUrl.port : new URL(`https://${entry}`).port
  return port === '' ? entryUrl.hostname : `${entryUrl.hostname}:${port}`
}

/** Whether the request authority matches a trustedHosts entry (exact or port-less). */
function isTrustedAuthority(hostUrl, trustedHosts) {
  return trustedHosts.some((entry) => {
    const entryUrl = parseAuthority(entry)
    if (entryUrl === undefined) return false
    return canonicalAuthority(entry, entryUrl) === entryUrl.hostname
      ? entryUrl.hostname === hostUrl.hostname
      : entryUrl.host === hostUrl.host
  })
}

/**
 * Browser-trust fence: Host-header loopback (or a configured trusted host) and
 * same-origin browser markers pass; cross-site markers refuse.
 */
function isTrusted(request, trustedHosts) {
  const host = header(request.headers, 'host')
  if (host === undefined) return false
  const hostUrl = parseAuthority(host)
  if (hostUrl === undefined) return false
  if (!isLoopbackHostname(hostUrl.hostname) && !isTrustedAuthority(hostUrl, trustedHosts)) return false
  if (header(request.headers, 'sec-fetch-site') === 'cross-site') return false
  const origin = header(request.headers, 'origin')
  if (origin === undefined) return true
  try {
    return new URL(origin).host === hostUrl.host
  } catch {
    return false
  }
}

/** The platform's "open with default app" command (darwin/win32/linux). */
function openCommand() {
  switch (process.platform) {
    case 'darwin': return { cmd: 'open', args: path => [path] }
    // ponytail: `cmd /c start` shells the path, so a filename containing `&`/`|`
    // could be interpreted by cmd. Acceptable here (fenced, local-first, and
    // macOS is the primary target); switch to PowerShell Start-Process with
    // argument escaping if Windows hosts with hostile filenames ever matter.
    case 'win32': return { cmd: 'cmd', args: path => ['/c', 'start', '', path] }
    default: return { cmd: 'xdg-open', args: path => [path] }
  }
}

/** Open an absolute path with the OS default application. */
function openWithApp(path) {
  return new Promise((resolve, reject) => {
    const { cmd, args } = openCommand()
    execFile(cmd, args(path), error => {
      if (error) reject(error)
      else resolve()
    })
  })
}

function writeJson(res, status, body) {
  const payload = JSON.stringify(body)
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  res.end(payload)
}

/** Build a 4xx error with its HTTP status carried for the catch handler. */
function httpError(status, message) {
  const error = new Error(message)
  error.status = status
  return error
}

async function readJsonBody(req) {
  const chunks = []
  let total = 0
  for await (const chunk of req) {
    const buffer = Buffer.from(chunk)
    total += buffer.length
    if (total > MAX_BODY_BYTES) throw httpError(400, 'request body too large')
    chunks.push(buffer)
  }
  const text = Buffer.concat(chunks).toString('utf8')
  if (text.trim() === '') return {}
  try {
    return JSON.parse(text)
  } catch {
    throw httpError(400, 'request body is not valid JSON')
  }
}

/**
 * Plugin body: mount the /sidebar-open-with-app/open route.
 * @param {object} ctx - host cordis context (webServer, webRuntime).
 */
export function apply(ctx) {
  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: '/sidebar-open-with-app/open',
    handler: async (req, res) => {
      if (!isTrusted(req, ctx.webRuntime.trustedHosts)) {
        writeJson(res, 403, { ok: false, error: { code: 'forbidden', message: 'forbidden' } })
        return
      }
      if (req.method !== 'POST') {
        writeJson(res, 405, { ok: false, error: { code: 'method-error', message: 'method not allowed' } })
        return
      }
      try {
        const payload = await readJsonBody(req)
        const path = payload.path
        if (typeof path !== 'string' || path === '' || !isAbsolute(path)) {
          writeJson(res, 400, { ok: false, error: { code: 'bad-request', message: 'absolute path required' } })
          return
        }
        await openWithApp(path)
        writeJson(res, 200, { ok: true, value: { ok: true } })
      } catch (error) {
        const status = error && typeof error.status === 'number' ? error.status : 500
        const code = status === 400 ? 'bad-request' : 'internal'
        const message = error instanceof Error ? error.message : String(error)
        writeJson(res, status, { ok: false, error: { code, message } })
      }
    },
  }), 'dsh-sidebar-open-with-app: /sidebar-open-with-app/open route')
}
