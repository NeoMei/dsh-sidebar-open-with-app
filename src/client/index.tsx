/**
 * dsh-sidebar-open-with-app client half: registers better-sidebar file viewers.
 * - docx/xlsx/pptx: wrapper viewer that shows a "open with system app" button
 *   and delegates the preview to the Office preview plugin.
 * - pdf: pdf.js (bundled, main-thread fake worker) inline preview with page
 *   navigation, because the DSH Desktop Electron shell disables the native
 *   PDF viewer (webPreferences.plugins unset), so iframes cannot render PDFs.
 */
import { createElement, useEffect, useRef, useState, type CSSProperties } from 'react'
import * as pdfjsLib from 'pdfjs-dist'
// Side-effect import: sets globalThis.pdfjsWorker so pdf.js uses its
// main-thread "fake worker" (no separate worker file is emitted).
import 'pdfjs-dist/build/pdf.worker.mjs'

/** Services required before mounting: better-sidebar's client service. */
export const inject = ['betterSidebar']

/** POST the absolute path to the host route that opens it with the OS default app. */
function openWithApp(path: string): Promise<void> {
  return fetch('/sidebar-open-with-app/open', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ path }),
  }).then((response) => {
    if (!response.ok) throw new Error('open-with-app failed: HTTP ' + response.status)
  }).catch((error) => {
    console.error('[dsh-sidebar-open-with-app]', error)
  })
}

// ── Shared styles (inline; themed via DSH CSS vars with neutral fallbacks) ──
const WRAPPER: CSSProperties = {
  display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0, minHeight: 0,
}
const TOOLBAR: CSSProperties = {
  flex: 'none', display: 'flex', alignItems: 'center', gap: '8px',
  padding: '6px 10px',
  borderBottom: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.25))',
  background: 'var(--dsw-alias-bg-layer-1, transparent)',
}
const BUTTON: CSSProperties = {
  display: 'inline-flex', alignItems: 'center', padding: '4px 12px',
  borderRadius: '6px',
  border: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.35))',
  background: 'var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,0.08))',
  color: 'var(--dsw-alias-label-primary, inherit)', cursor: 'pointer',
  fontSize: '12px', lineHeight: '18px',
}
const FALLBACK: CSSProperties = {
  flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center',
  padding: '16px', textAlign: 'center',
  color: 'var(--dsw-alias-label-secondary, #888)',
}
const PDF_STAGE: CSSProperties = {
  flex: 1, minHeight: 0, overflow: 'auto',
  background: 'var(--dsw-alias-bg-base, #525659)',
  padding: '16px',
}

interface ViewerProps {
  ctx: { betterSidebar?: { getFileViewers(): any[]; isViewerEnabled(id: string): boolean } }
  scope: any
  path: string
  title: string
  mediaUrl?: string
  [key: string]: unknown
}

/** Office wrapper viewer: button + delegated preview (docx/xlsx/pptx). */
function makeViewer(id: string, ext: string, delegateId: string) {
  return {
    id,
    title: () => '用系统默认程序打开',
    exts: [ext],
    priority: 10,
    fetchStrategy: 'mediaUrl' as const,
    component: function OpenWithAppViewer(props: ViewerProps) {
      const { ctx, path, title } = props
      const sidebar = ctx.betterSidebar
      const office = sidebar !== undefined && sidebar.isViewerEnabled(delegateId)
        ? sidebar.getFileViewers().find((v) => v.id === delegateId)
        : undefined
      return (
        <div style={WRAPPER}>
          <div style={TOOLBAR}>
            <button type="button" style={BUTTON} title={path} onClick={() => { void openWithApp(path) }}>
              用系统默认程序打开
            </button>
            <span style={{ fontSize: '12px', opacity: 0.7 }}>{title ?? ext}</span>
          </div>
          {office !== undefined
            ? createElement(office.component, props)
            : <div style={FALLBACK}>该文件暂无内嵌预览（未安装 Office 预览插件），请点击上方按钮用系统默认程序打开</div>}
        </div>
      )
    },
  }
}

type PdfState =
  | { status: 'loading' }
  | { status: 'ready'; pageCount: number }
  | { status: 'error'; message: string }

/** pdf.js inline viewer with prev/next navigation. */
function PdfView(props: { mediaUrl?: string; path: string; title: string }) {
  const { mediaUrl, path, title } = props
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const pdfRef = useRef<any>(null)
  const [state, setState] = useState<PdfState>({ status: 'loading' })
  const [pageNum, setPageNum] = useState(1)

  useEffect(() => {
    let cancelled = false
    setState({ status: 'loading' })
    setPageNum(1)
    ;(async () => {
      try {
        if (mediaUrl === undefined) throw new Error('missing media url')
        const response = await fetch(mediaUrl)
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        const data = await response.arrayBuffer()
        if (cancelled) return
        const pdf = await pdfjsLib.getDocument({ data }).promise
        if (cancelled) { void pdf.destroy(); return }
        pdfRef.current = pdf
        setState({ status: 'ready', pageCount: pdf.numPages })
      } catch (error) {
        if (!cancelled) setState({ status: 'error', message: error instanceof Error ? error.message : String(error) })
      }
    })()
    return () => {
      cancelled = true
      const pdf = pdfRef.current
      pdfRef.current = null
      if (pdf !== null) void pdf.destroy()
    }
  }, [mediaUrl])

  useEffect(() => {
    const pdf = pdfRef.current
    const canvas = canvasRef.current
    if (pdf === null || canvas === null || state.status !== 'ready') return
    let cancelled = false
    ;(async () => {
      try {
        const page = await pdf.getPage(pageNum)
        if (cancelled) return
        const viewport = page.getViewport({ scale: 1.5 })
        const dpr = window.devicePixelRatio || 1
        canvas.width = Math.floor(viewport.width * dpr)
        canvas.height = Math.floor(viewport.height * dpr)
        canvas.style.width = `${Math.floor(viewport.width)}px`
        canvas.style.height = `${Math.floor(viewport.height)}px`
        const context = canvas.getContext('2d')
        if (context === null) return
        const transform = dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined
        await page.render({ canvasContext: context, viewport, transform }).promise
      } catch (error) {
        console.error('[dsh-sidebar-open-with-app] pdf render:', error)
      }
    })()
    return () => { cancelled = true }
  }, [pageNum, state.status])

  const pageCount = state.status === 'ready' ? state.pageCount : 0
  const navigate = (delta: number): void => {
    setPageNum((n) => Math.max(1, Math.min(pageCount, n + delta)))
  }

  return (
    <div style={WRAPPER}>
      <div style={TOOLBAR}>
        <button type="button" style={BUTTON} title={path} onClick={() => { void openWithApp(path) }}>
          用系统默认程序打开
        </button>
        <span style={{ fontSize: '12px', opacity: 0.7 }}>{title}</span>
        {state.status === 'ready' && (
          <>
            <button type="button" style={BUTTON} disabled={pageNum <= 1} onClick={() => { navigate(-1) }}>‹ 上一页</button>
            <span style={{ fontSize: '12px', opacity: 0.7 }}>{pageNum} / {pageCount}</span>
            <button type="button" style={BUTTON} disabled={pageNum >= pageCount} onClick={() => { navigate(1) }}>下一页 ›</button>
          </>
        )}
      </div>
      {state.status === 'loading' && <div style={FALLBACK}>加载中…</div>}
      {state.status === 'error' && <div style={FALLBACK}>PDF 预览失败：{state.message}</div>}
      {state.status === 'ready' && (
        <div style={PDF_STAGE}>
          <canvas ref={canvasRef} style={{ boxShadow: '0 1px 6px rgba(0,0,0,0.3)' }} />
        </div>
      )}
    </div>
  )
}

/** Client plugin body: register the viewers through better-sidebar. */
export function apply(ctx: { betterSidebar?: { registerFileViewer(d: unknown): () => void } } & Record<string, any>): void {
  const betterSidebar = ctx.betterSidebar
  if (betterSidebar === undefined) return
  const viewers = [
    makeViewer('open-with-app:docx', 'docx', 'docx'),
    makeViewer('open-with-app:xlsx', 'xlsx', 'xlsx'),
    makeViewer('open-with-app:pptx', 'pptx', 'pptx'),
    {
      id: 'open-with-app:pdf',
      title: () => 'PDF 预览',
      exts: ['pdf'],
      priority: 10,
      fetchStrategy: 'mediaUrl',
      component: (props: ViewerProps) => <PdfView mediaUrl={props.mediaUrl} path={props.path} title={props.title} />,
    },
  ]
  for (const viewer of viewers) {
    ctx.effect(
      () => betterSidebar.registerFileViewer(viewer),
      `dsh-sidebar-open-with-app: viewer ${(viewer as any).id}`,
    )
  }
}
