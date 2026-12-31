// Small screens agents build to ask things faster than chat (fleet tool; the server's tools.ts). The app has the same in Tools.swift.
import { useEffect, useRef, useState } from 'react'
import { api, usePoll, type ToolAsk } from './api.ts'

/** The card on an agent's page: open its tool, or, once answered, keep it for every agent. */
export function ToolCard({ ask, agent }: { ask: ToolAsk; agent: string }) {
  const [open, setOpen] = useState(false)
  const [error, setError] = useState('')
  const run = (p: Promise<unknown>) => { setError(''); p.catch(e => setError(e.message)) }
  return (
    <div className="comp ask">
      <div className="ask-h">{ask.answered ? 'Sent. Keep this tool?' : ask.count ? `${ask.count} to answer` : 'Needs your answers'}</div>
      <p className="hint">{!ask.answered ? ask.why : ask.kept ? `This is a changed version of “${ask.name}”. Keep replaces the one agents use now.` : `Agents can use “${ask.name}” again if you keep it.`}</p>
      {error && <div className="ask-err" role="alert">{error}</div>}
      <div className="form-actions">
        <button className="btn" onClick={() => run(api.del(`/api/tool-asks/${ask.id}`))}>{ask.answered ? 'No thanks' : 'Not now'}</button>
        <button className="btn primary" onClick={() => (ask.answered ? run(api.post(`/api/tool-asks/${ask.id}/keep`)) : setOpen(true))}>{ask.answered ? 'Keep' : ask.started ? 'Continue' : 'Open'}</button>
      </div>
      {open && !ask.answered && <ToolScreen ask={ask} agent={agent} onClose={() => setOpen(false)} />}
    </div>
  )
}

/** The tool in a sandboxed frame: scripts only, no cookies, and (index.html's policy) no way to another site. */
function ToolScreen({ ask, agent, onClose }: { ask: ToolAsk; agent: string; onClose: () => void }) {
  const [page, setPage] = useState('')
  const [problem, setProblem] = useState('')
  const [unsent, setUnsent] = useState<{ value: unknown } | null>(null) // the answer, until the Mac has it
  const frame = useRef<HTMLIFrameElement>(null)
  useEffect(() => { api.get<{ page: string }>(`/api/tool-asks/${ask.id}`).then(r => setPage(r.page)).catch(e => setProblem(e.message)) }, [ask.id])
  const answer = (value: unknown) => {
    setUnsent({ value })
    setProblem('')
    api.post(`/api/tool-asks/${ask.id}/answer`, { value }).then(onClose).catch(e => setProblem(e.message))
  }
  useEffect(() => {
    let newest: { value: unknown } | null = null, saving = false, answered = false
    // one save at a time, only the newest matters: an older one can't land last
    const save = async () => {
      if (saving) return
      saving = true
      while (newest && !answered) {
        const v = newest
        newest = null
        await api.put(`/api/tool-asks/${ask.id}/state`, v).then(() => setProblem('')).catch(e => setProblem(`Not saved: ${e.message}`))
      }
      saving = false
    }
    const got = (e: MessageEvent) => {
      const m = e.data?.fleet
      if (!m || e.source !== frame.current?.contentWindow || typeof m.value !== 'string' || answered) return
      const value = JSON.parse(m.value)
      if (m.kind === 'save') { newest = { value }; save() }
      if (m.kind === 'answer') { answered = true; answer(value) }
    }
    addEventListener('message', got)
    return () => removeEventListener('message', got)
  }, [ask.id])
  return (
    <div className="overlay tool-overlay" role="dialog" aria-modal="true" aria-label={`From ${agent}`}>
      <div className="tool-screen">
        <div className="tool-h"><button className="btn" onClick={onClose}>Close</button><b>From {agent}</b></div>
        {problem && <div className="ask-err" role="alert">{problem}{unsent && <button className="btn small" onClick={() => answer(unsent.value)}>Send again</button>}</div>}
        {page && <iframe ref={frame} title={ask.why} sandbox="allow-scripts" srcDoc={page} inert={!!unsent} />}
      </div>
    </div>
  )
}

/** More → Tools: the ones you kept, which any agent can open. */
export function KeptTools({ onBack, onError }: { onBack: () => void; onError: (e: Error) => void }) {
  const { data: tools, error, refresh } = usePoll<{ name: string; about: string }[]>('/api/tools', 15000, onError)
  return (
    <section className="list">
      <div className="lh"><button className="back" onClick={onBack} aria-label="Back">‹</button><h4>Tools</h4></div>
      <div className="scroll">
        {!tools && <div className="empty">{error ? `Couldn't load your tools: ${error}` : 'Loading…'}</div>}
        {tools?.length === 0 && <div className="empty">No tools yet. An agent adds one when it needs many quick answers from you.</div>}
        {!!tools?.length && <div className="card">
          {tools.map(t => (
            <div className="it plain row" key={t.name}>
              <div style={{ minWidth: 0 }}><div className="nm">{t.name}</div><div className="hint">{t.about}</div></div>
              <button className="btn small" aria-label={`Delete ${t.name}`} onClick={() => api.del(`/api/tools/${t.name}`).then(refresh).catch(onError)}>Delete</button>
            </div>
          ))}
        </div>}
      </div>
    </section>
  )
}
