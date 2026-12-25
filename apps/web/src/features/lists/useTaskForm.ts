import { useState } from 'react'
import { ApiError, call, client, hasCode, newId } from '../../api/client'
import { sameContent } from '../../api/content'
import { loadTask, type Task } from '../../api/lists'
import { useTaskWrite } from './taskWrites'

export interface TaskDraft {
  title: string
  note: string
  assigneeId: string | null
  /** Empty without a due date. */
  dueOn: string
}

const emptyDraft: TaskDraft = { title: '', note: '', assigneeId: null, dueOn: '' }
const draftOf = ({ title, note, assigneeId, dueOn }: Task): TaskDraft => ({ title, note, assigneeId, dueOn: dueOn ?? '' })

/** The server refuses tabs, which come along when something is pasted from a table. */
const clean = (text: string) => text.replaceAll('\t', ' ').trim()
const contentOf = ({ title, note, assigneeId, dueOn }: TaskDraft) => ({
  title: clean(title),
  note: clean(note),
  assigneeId,
  dueOn: dueOn || null,
})
const isSame = (a: TaskDraft, b: TaskDraft) => sameContent(contentOf(a), contentOf(b))

/** Takes over what others have changed, except for fields that differ from anything they had here before. */
function merge(mine: TaskDraft, before: TaskDraft[], now: TaskDraft): TaskDraft {
  const untouched = (Object.keys(now) as (keyof TaskDraft)[]).filter((key) => before.every((draft) => draft[key] === mine[key]))
  return { ...mine, ...Object.fromEntries(untouched.map((key) => [key, now[key]])) }
}

interface Options {
  hid: string
  /** The stored task, or nothing for a new one. */
  task?: Task | undefined
  /** Whether it is still among the open ones, as far as this window knows. */
  isOpen: boolean
  /** Only called while the form is on the screen. Without a task, nothing had to be saved. */
  onSaved: (task: Task | null | undefined) => unknown
}

/**
 * Creating and editing a task. An answer can get lost and others can change the same task: what
 * was typed here stays, and nothing by others is overwritten before it was shown.
 */
export function useTaskForm({ hid, task, isOpen, onSaved }: Options) {
  // Stays the same until it is saved, so that trying again never creates it twice.
  const [createdId] = useState(newId)
  const id = task?.id ?? createdId
  const [draft, setDraft] = useState(task ? draftOf(task) : emptyDraft)
  /** The stored task that the changes are based on; none until one is known to exist. */
  const [base, setBase] = useState(task)
  /** Everything sent since then. Whether it arrived is not certain. */
  const [sent, setSent] = useState<TaskDraft[]>([])
  /** What others have saved in the meantime, once it stood in the way. */
  const [conflict, setConflict] = useState<Task>()

  const update = (content: ReturnType<typeof contentOf>, version: number) =>
    call(
      client.PUT('/api/v1/households/{hid}/tasks/{id}', { params: { path: { hid, id } }, body: { ...content, version } }),
    )
  const save = useTaskWrite(
    hid,
    id,
    async () => {
      if (isOpen && base && sent.length === 0 && isSame(draft, draftOf(base))) return undefined
      const content = contentOf(draft)
      const attempts = [...sent, draft]
      setSent(attempts)
      try {
        if (base) return await update(content, base.version)
        return await call(
          client.POST('/api/v1/households/{hid}/tasks', { params: { path: { hid } }, body: { id, ...content } }),
        )
      } catch (error) {
        if (!hasCode(error, base ? 'TASK_CHANGED' : 'ID_IN_USE')) throw error
      }
      const current = await loadTask(hid, id)
      if (!current) throw new ApiError(404, 'NOT_FOUND')
      // Perhaps only an earlier attempt from here, whose answer got lost.
      const isNext = current.version === (base?.version ?? 0) + 1
      if (isNext && attempts.some((attempt) => isSame(attempt, draftOf(current)))) {
        // This attempt can get lost as well, and must be recognised next time.
        setBase(current)
        return await update(content, current.version)
      }
      const before = base ? [draftOf(base), ...attempts] : attempts
      setDraft((mine) => merge(mine, before, draftOf(current)))
      setBase(current)
      setConflict(current)
      setSent([])
      throw new ApiError(409, 'TASK_CHANGED')
    },
  )
  const submit = () => save.mutate(undefined, { onSuccess: (saved) => onSaved(saved) })

  // Nothing was typed or sent here, so the form simply follows the changes of others.
  if (task && base && task.version > base.version && sent.length === 0 && isSame(draft, draftOf(base))) {
    setBase(task)
    setDraft(draftOf(task))
  }

  const isMissing = hasCode(save.error, 'NOT_FOUND')
  // The first attempt to create a task can only fail like this if the whole household is gone.
  const gone = !isMissing ? undefined : base ? 'whileEditing' : sent.length > 1 ? 'afterCreating' : undefined
  return { draft, setDraft, save, submit, conflict, /** Deleted by somebody, so saving makes no sense. */ gone } as const
}
