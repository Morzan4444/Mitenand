import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useNavigate } from 'react-router'
import { ApiError, call, client } from '../../api/client'
import { entriesChanged, entryQuery, historyQuery, type Change, type Entry } from '../../api/money'
import type { paths } from '../../api/schema'
import { mergeDraft } from './expense'

type Body = paths['/api/v1/households/{hid}/entries/{id}']['put']['requestBody']['content']['application/json']
type WithoutVersion<T> = T extends unknown ? Omit<T, 'version'> : never

/** Editing an entry that others can change at the same time. `toDraft` turns it into the state of the form. */
export function useEntryEdit<Draft extends object>(hid: string, entry: Entry, toDraft: (entry: Entry) => Draft) {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  // What the changes are based on; stays, even if the page loads the entry again.
  const [base, setBase] = useState(entry)
  const [draft, setDraft] = useState(() => toDraft(entry))
  /** What others did since the form was opened. */
  const [missed, setMissed] = useState<Change[]>([])

  const save = useMutation({
    // Takes a function, so that it can refuse with errors like those of the server.
    mutationFn: async (read: () => WithoutVersion<Body>) => {
      const body = { ...read(), version: base.version }
      const params = { path: { hid, id: entry.id } }
      return call(client.PUT('/api/v1/households/{hid}/entries/{id}', { params, body }))
    },
    onSuccess: () => {
      void entriesChanged(queryClient, hid)
      return navigate(`/h/${hid}/money/entries/${entry.id}`, { replace: true })
    },
  })

  const catchUp = useMutation({
    mutationFn: async () => {
      const [current, history] = await Promise.all([
        queryClient.fetchQuery({ ...entryQuery(hid, entry.id), staleTime: 0 }),
        queryClient.fetchQuery({ ...historyQuery(hid, entry.id), staleTime: 0 }),
      ])
      if (current.deletedAt) throw new ApiError(404, 'NOT_FOUND')
      return { current, history }
    },
    onSuccess: ({ current, history }) => {
      setDraft((mine) => mergeDraft(mine, toDraft(base), toDraft(current)))
      // Every change adds one version and one item to the history.
      setMissed(history.slice(base.version - 1))
      setBase(current)
      save.reset()
    },
  })
  return { draft, setDraft, missed, save, catchUp }
}
