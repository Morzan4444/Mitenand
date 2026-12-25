import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { ApiError, call, client, hasCode } from '../../api/client'
import { sameContent } from '../../api/content'
import { entryKeys, entryQuery, historyQuery, type Change, type Entry, type EntryContent } from '../../api/money'
import { fetchForWrite, type Household } from '../../api/queries'
import type { paths } from '../../api/schema'
import { mergeDraft } from './expense'

type Body = paths['/api/v1/households/{hid}/entries/{id}']['put']['requestBody']['content']['application/json']
type WithoutVersion<T> = T extends unknown ? Omit<T, 'version'> : never
/** What to save, without the version. */
type Content = WithoutVersion<Body>

interface Options<Draft> {
  household: Household
  id: string
  /** The stored entry, or nothing for a new one. */
  entry?: Entry
  draft: Draft
  toDraft: (entry: Entry) => Draft
  /** Can refuse with errors like those of the server. */
  read: (draft: Draft) => Content
  /** What belongs to saving. Always called, also if the form was left in the meantime. */
  onStored?: (entry: Entry) => void
  /** Where to go next. Only called while the form is on the screen. */
  onSaved: (entry: Entry) => unknown
}

/**
 * Creating and editing an entry. An answer can get lost and others can change the same entry, so
 * this remembers what it has sent: finding exactly that on the server is no reason to stop, but
 * nothing that somebody else has done is ever overwritten.
 */
export function useEntryForm<Draft extends object>({ household, id, entry, read, onStored, onSaved, ...options }: Options<Draft>) {
  const hid = household.id
  const path = { hid, id }
  const queryClient = useQueryClient()
  const [draft, setDraft] = useState(options.draft)
  /** The state that the changes are based on; stays, even if the page loads the entry again. */
  const [base, setBase] = useState(entry && { version: entry.version, draft: options.draft })
  /** Everything sent since then. Whether it arrived is not certain. */
  const [sent, setSent] = useState<{ content: Content; draft: Draft }[]>([])
  /** What others did since the form was opened. */
  const [missed, setMissed] = useState<Change[]>([])

  const create = (content: Content) => {
    const params = { path: { hid } }
    return content.kind === 'expense'
      ? call(client.POST('/api/v1/households/{hid}/expenses', { params, body: { id, ...content } }))
      : call(client.POST('/api/v1/households/{hid}/payments', { params, body: { id, ...content } }))
  }
  const update = (content: Content, version: number) =>
    call(client.PUT('/api/v1/households/{hid}/entries/{id}', { params: { path }, body: { ...content, version } }))

  const load = async () => {
    const [current, history] = await Promise.all([
      fetchForWrite(queryClient, entryQuery(hid, id)),
      fetchForWrite(queryClient, historyQuery(hid, id)),
    ])
    if (current.deletedAt) throw new ApiError(404, 'NOT_FOUND')
    // Every change adds one version and one item to the history.
    return { current, changes: history.slice(base ? base.version - 1 : 0) }
  }
  const findSent = (list: typeof sent, content: EntryContent) =>
    list.find((attempt) => sameContent(contentOf(attempt.content), contentOf(content)))
  const isOwn = (list: typeof sent, { actorId, after }: Change) =>
    actorId === household.me.id && after !== null && findSent(list, after) !== undefined

  const save = useMutation({
    mutationFn: async () => {
      const content = read(draft)
      const attempts = [...sent, { content, draft }]
      setSent(attempts)
      try {
        return await (base ? update(content, base.version) : create(content))
      } catch (error) {
        if (!hasCode(error, base ? 'ENTRY_CHANGED' : 'ID_IN_USE')) throw error
        // Perhaps only an earlier attempt from here, whose answer got lost.
        const { current, changes } = await load()
        if (!findSent(attempts, current) || !changes.every((change) => isOwn(attempts, change))) {
          throw new ApiError(409, 'ENTRY_CHANGED')
        }
        return await update(content, current.version)
      }
    },
    meta: { affects: entryKeys(hid) },
    onSuccess: (saved) => {
      // So that the next page does not start with the old amount.
      queryClient.setQueryData(entryQuery(hid, id).queryKey, saved)
      onStored?.(saved)
    },
  })
  const submit = () => save.mutate(undefined, { onSuccess: (saved) => onSaved(saved) })

  /** Takes over what others have changed and keeps what was entered here. */
  const catchUp = useMutation({
    mutationFn: load,
    meta: { affects: [] },
    onSuccess: ({ current, changes }) => {
      // An own attempt that did arrive is what the inputs are compared with. Otherwise a value that
      // was taken back afterwards would look as if nobody had touched it.
      const first = base ? [] : [changes[0]?.before ?? current]
      const own = [...first, ...changes.filter((change) => isOwn(sent, change)).map(({ after }) => after!)]
      const arrived = own.map((content) => findSent(sent, content)).filter((attempt) => attempt !== undefined).at(-1)
      const before = arrived?.draft ?? base?.draft ?? options.toDraft(current)
      const now = options.toDraft(current)
      setDraft((mine) => mergeDraft(mine, before, now))
      setMissed(changes.filter((change) => !isOwn(sent, change)))
      setBase({ version: current.version, draft: now })
      setSent([])
      save.reset()
    },
  })
  return { draft, setDraft, missed, save, submit, catchUp }
}

/** What an entry says, from a request, the history or the entry itself. */
const contentOf = ({ date, description, amount, payerId, split, toId }: Partial<EntryContent>) => ({
  date,
  description,
  amount,
  payerId,
  split: split ?? null,
  toId: toId ?? null,
})
