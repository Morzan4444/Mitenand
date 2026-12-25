import { useId, useRef, type ReactNode } from 'react'
import { call, client } from '../../api/client'
import type { Task } from '../../api/lists'
import { ConfirmButton } from '../../components/ConfirmButton'
import { ErrorNotice } from '../../components/ErrorNotice'
import { t } from '../../i18n/de'
import { focusNext } from './focusNext'
import { deleteTask, useTaskWrite } from './taskWrites'

interface Props {
  hid: string
  task: Task
  /** Below the title: who and when. */
  facts: ReactNode
  /** Next to the title. */
  action?: ReactNode
  deletable?: boolean
  /** The row leaves its list soon after, see `useRepeatedTap`. */
  onCheck: () => void
  /** The server has confirmed it. The row is about to leave its list. */
  onStored?: (task: Task) => void
}

/** One task in a list. Reports by itself what did not work, so that it is clear which task is meant. */
export function TaskRow({ hid, task, facts, action, deletable = false, onCheck, onStored }: Props) {
  const { id, title, note } = task
  const row = useRef<HTMLLIElement>(null)
  const ids = useId()
  const isDone = task.doneAt !== null
  const check = useTaskWrite(hid, id, async (done: boolean) => {
    const params = { path: { hid, id } }
    const stored = await call(client.PUT('/api/v1/households/{hid}/tasks/{id}/done', { params, body: { done } }))
    focusNext(row.current)
    onStored?.(stored)
    return stored
  })
  const remove = useTaskWrite(hid, id, async () => {
    await deleteTask(hid, id)
    focusNext(row.current)
    return null
  })
  return (
    <li ref={row} className={isDone ? 'item task done' : 'item task'}>
      <label className="check">
        <input
          type="checkbox"
          aria-labelledby={`${ids}-title`}
          aria-describedby={`${ids}-facts`}
          checked={check.isPending ? check.variables : isDone}
          onChange={({ target }) => {
            if (check.isPending) return
            onCheck()
            remove.reset()
            check.mutate(target.checked)
          }}
        />
        <span>
          <span id={`${ids}-title`} className="name">
            {title}
          </span>
          <span id={`${ids}-facts`}>{facts}</span>
        </span>
      </label>
      {action}
      {deletable && (
        <ConfirmButton
          label={t('common.delete')}
          confirmLabel={t('common.deleteConfirm')}
          about={title}
          disabled={remove.isPending}
          onConfirm={() => {
            check.reset()
            remove.mutate()
          }}
        />
      )}
      {note && (
        <details>
          <summary aria-label={t('tasks.noteOf', { title })}>{t('tasks.note')}</summary>
          <p className="note">{note}</p>
        </details>
      )}
      <ErrorNotice error={check.error ?? remove.error} />
    </li>
  )
}
