// One Opti turn over the stream: the contract (mirrors server/opti.ts Event), the parser and a runner that calls
// a handler per event. No DOM and no audio in here, so the Opti panel, the Mac HUD and the tests share it.

export type Card = {
  kind: 'status' | 'table' | 'stat' | 'chart'
  id?: string // reuse to update a card in place
  gone?: boolean // take the card with this id off the screen
  title: string
  text?: string
  step?: string // status
  columns?: string[]; rows?: string[][] // table
  value?: string; label?: string; delta?: string // stat: "$41.20", "this week", "+12%"
  chart?: 'line' | 'bar'; labels?: string[]; series?: { name: string; values: number[] }[]; unit?: string // chart
}
export type Proposal = { id: number; summary: string; state: 'pending' | 'approved' | 'declined'; result?: string | null }
export type DoneEvent = { type: 'done'; text: string; usd: number; end: boolean; did: string[]; undo?: number; brain: 'claude' | 'offline' | 'instant'; ignored?: boolean; screen?: string }
export type Event =
  | { type: 'start'; thread_id: number; message_id: number }
  | { type: 'text'; text: string }
  | { type: 'working'; tool: string; label: string }
  | { type: 'audio'; url: string; text: string; seq: number }
  | { type: 'card'; card: Card }
  | { type: 'ask'; proposal: Proposal }
  | DoneEvent
  | { type: 'error'; message: string }

export async function* events(res: Response): AsyncGenerator<Event> {
  const reader = res.body!.getReader()
  const dec = new TextDecoder()
  let buf = ''
  for (;;) {
    const { value, done } = await reader.read()
    if (done) return
    buf += dec.decode(value, { stream: true })
    let i
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const line = buf.slice(0, i)
      buf = buf.slice(i + 2)
      if (line.startsWith('data: ')) yield JSON.parse(line.slice(6))
    }
  }
}

/** The cards on screen after one more event: new, updated in place, or taken away. */
export const putCard = (cards: Record<string, Card>, key: string, card: Card) => { const { [key]: _, ...rest } = cards; return card.gone ? rest : { ...cards, [key]: card } }

/** threadId 'voice': the server picks Opti.app's own conversation, never a typed one. */
export type TurnOpts = { threadId?: number | 'voice' | null; device: 'phone' | 'web' | 'mac'; voice?: boolean; interrupts?: boolean; followup?: boolean; speak?: boolean }
export type TurnHandlers = {
  start?: (threadId: number) => void
  text?: (delta: string) => void
  working?: (label: string) => void
  audio?: (url: string, text: string) => void
  card?: (card: Card) => void
  ask?: (p: Proposal) => void
  done?: (e: DoneEvent) => void
  error?: (message: string) => void
}

/** Runs one turn; resolves when the stream ends (audio may still be playing). Throws the server's text on a failed
 *  request. Once `signal` is aborted nothing more is called, but the server still gets the message: aborting a request that
 *  is on its way would lose your words. */
export async function runTurn(text: string, opts: TurnOpts, on: TurnHandlers, signal: AbortSignal, doFetch: typeof fetch = fetch): Promise<void> {
  const net = new AbortController()
  const res = await doFetch('/api/opti/turn', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: net.signal,
    body: JSON.stringify({ text, thread_id: opts.threadId ?? undefined, device: opts.device, voice: opts.voice || undefined, interrupts: opts.interrupts || undefined, followup: opts.followup || undefined, speak: opts.speak === false ? false : undefined }),
  })
  if (signal.aborted) return net.abort()
  signal.addEventListener('abort', () => net.abort())
  if (!res.ok) throw new Error(await res.text())
  for await (const e of events(res)) {
    if (signal.aborted) return
    if (e.type === 'start') on.start?.(e.thread_id)
    else if (e.type === 'text') on.text?.(e.text)
    else if (e.type === 'working') on.working?.(e.label)
    else if (e.type === 'audio') on.audio?.(e.url, e.text)
    else if (e.type === 'card') on.card?.(e.card)
    else if (e.type === 'ask') on.ask?.(e.proposal)
    else if (e.type === 'done') on.done?.(e)
    else if (e.type === 'error') on.error?.(e.message)
  }
}
