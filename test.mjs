// Regression check for dsh-sidebar-open-with-app (host + client halves).
// Run: node test.mjs
import assert from 'node:assert'

const base = new URL('.', import.meta.url)

// pdf.js's browser build touches a few DOM globals at module load; stub the
// ones needed just to materialize the bundle in Node (the real rendering runs
// in the browser, not here).
globalThis.DOMMatrix = class DOMMatrix {
  constructor() { this.a = 1; this.b = 0; this.c = 0; this.d = 1; this.e = 0; this.f = 0 }
  multiply() { return this }
  translate() { return this }
  scale() { return this }
  rotate() { return this }
  flipX() { return this }
  flipY() { return this }
  inverse() { return this }
}
globalThis.ImageData = class ImageData {}
globalThis.Path2D = class Path2D {}

// ---------- Client half ----------
// Capture the module-loader registration, then drive the factory by hand.
let clientSpec
globalThis.window = {
  __ModuleLoader__: { load: (spec) => { clientSpec = spec } },
}
await import(new URL('./lib/client.js', base))
assert.ok(clientSpec, 'client bundle must register via __ModuleLoader__.load')
assert.strictEqual(clientSpec.id, 'dsh-sidebar-open-with-app')

const fakeReact = { createElement: (type, props, ...children) => ({ type, props, children }) }
const fakeJsxRuntime = {
  jsx: (type, props) => ({ type, props }),
  jsxs: (type, props) => ({ type, props }),
  Fragment: 'Fragment',
}
const clientMod = clientSpec.factory((name) => {
  if (name === 'react') return fakeReact
  if (name === 'react/jsx-runtime') return fakeJsxRuntime
  throw new Error('unexpected require: ' + name)
})
assert.deepEqual(clientMod.inject, ['betterSidebar'])

const registered = []
const officeViewer = { id: 'docx', component: (p) => fakeReact.createElement('OfficeDocx', p) }
const mockSidebar = {
  registerFileViewer: (d) => { registered.push(d); return () => {} },
  getFileViewers: () => [officeViewer],
  isViewerEnabled: (id) => id === 'docx',
}
const mockCtx = { betterSidebar: mockSidebar, effect: (fn) => { fn() } }
clientMod.apply(mockCtx)

assert.strictEqual(registered.length, 4, 'four viewers registered')
assert.deepEqual(registered.map((v) => v.id).sort(), ['open-with-app:docx', 'open-with-app:pdf', 'open-with-app:pptx', 'open-with-app:xlsx'])
for (const v of registered) {
  assert.strictEqual(v.priority, 10, `${v.id} priority`)
  assert.strictEqual(v.fetchStrategy, 'mediaUrl', `${v.id} fetchStrategy`)
  assert.strictEqual(typeof v.component, 'function', `${v.id} has a component`)
}

// docx wrapper delegates to the office viewer.
const docx = registered.find((v) => v.id === 'open-with-app:docx')
const rendered = docx.component({ ctx: mockCtx, path: '/abs/a.docx', title: 'a.docx', viewerId: 'open-with-app:docx' })
assert.strictEqual(rendered.type, 'div')
assert.strictEqual(rendered.props.style.flex, 1, 'wrapper is flex:1')
const [toolbar, officeNode] = rendered.props.children
assert.strictEqual(toolbar.type, 'div')
assert.strictEqual(officeNode.type, officeViewer.component, 'delegates to office viewer')

// PDF viewer component is a function component (returns a React element).
const pdf = registered.find((v) => v.id === 'open-with-app:pdf')
const pdfEl = pdf.component({ ctx: mockCtx, path: '/abs/a.pdf', title: 'a.pdf', mediaUrl: '/sidebar/file?a=1' })
assert.strictEqual(typeof pdfEl.type, 'function', 'PDF component is a function component')
assert.strictEqual(pdfEl.props.mediaUrl, '/sidebar/file?a=1')
console.log('client half: OK')

// ---------- Host half ----------
let hostRoute
const hostCtx = {
  webRuntime: { trustedHosts: [] },
  webServer: { register: (r) => { hostRoute = r } },
  effect: (fn) => { fn() },
}
const hostMod = await import(new URL('./lib/index.js', base))
hostMod.apply(hostCtx)
assert.ok(hostRoute, 'route registered')
assert.strictEqual(hostRoute.kind, 'prefix')
assert.strictEqual(hostRoute.path, '/sidebar-open-with-app/open')

function fakeReq({ method = 'POST', headers = {}, body = '' } = {}) {
  const chunks = [Buffer.from(body)]
  return {
    method,
    headers,
    url: '/sidebar-open-with-app/open',
    [Symbol.asyncIterator]: async function* () { for (const c of chunks) yield c },
  }
}
function fakeRes() {
  return {
    status: 0,
    body: '',
    writeHead(status) { this.status = status },
    end(body) { this.body = body },
  }
}
async function call(req) {
  const res = fakeRes()
  await hostRoute.handler(req, res)
  return res
}

let res = await call(fakeReq({ headers: { host: '127.0.0.1:50080', 'sec-fetch-site': 'cross-site' } }))
assert.strictEqual(res.status, 403, 'cross-site → 403')
res = await call(fakeReq({ headers: { host: 'evil.example.com' } }))
assert.strictEqual(res.status, 403, 'foreign host → 403')
res = await call(fakeReq({ method: 'GET', headers: { host: '127.0.0.1:50080' } }))
assert.strictEqual(res.status, 405, 'GET → 405')
res = await call(fakeReq({ headers: { host: '127.0.0.1:50080' }, body: JSON.stringify({ path: 'relative/file.docx' }) }))
assert.strictEqual(res.status, 400, 'relative path → 400')
res = await call(fakeReq({ headers: { host: '127.0.0.1:50080' }, body: '{not json' }))
assert.strictEqual(res.status, 400, 'invalid json → 400')
res = await call(fakeReq({ headers: { host: '127.0.0.1:50080' }, body: JSON.stringify({}) }))
assert.strictEqual(res.status, 400, 'missing path → 400')

console.log('host half: OK (fence / method / validation)')
console.log('\nALL CHECKS PASSED')
