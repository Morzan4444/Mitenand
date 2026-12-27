import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { taskQuery, type ListedTask } from '../../api/lists'
import { Loaded } from '../../components/Loading'
import { t } from '../../i18n/de'

/** The lists do not contain the notes, so it is only loaded once it is unfolded. */
export function TaskNote({ hid, task: { id, title } }: { hid: string; task: ListedTask }) {
  const [isOpen, setIsOpen] = useState(false)
  return (
    <details onToggle={(event) => setIsOpen(event.currentTarget.open)}>
      <summary aria-label={t('tasks.noteOf', { title })}>{t('tasks.note')}</summary>
      {isOpen && <Note hid={hid} id={id} />}
    </details>
  )
}

function Note({ hid, id }: { hid: string; id: string }) {
  // Nothing if the task was just deleted; the list is about to notice.
  return <Loaded query={useQuery(taskQuery(hid, id))}>{(task) => task && <p className="note">{task.note}</p>}</Loaded>
}
