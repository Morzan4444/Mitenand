import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { taskQuery, type Task } from '../../api/lists'
import type { Household, Member } from '../../api/queries'
import { ConfirmButton } from '../../components/ConfirmButton'
import { ErrorNotice } from '../../components/ErrorNotice'
import { Loaded, Loading } from '../../components/Loading'
import { Page } from '../../components/Page'
import { t } from '../../i18n/de'
import { useHousehold } from '../household/HouseholdLayout'
import { TaskForm } from './TaskForm'
import { deleteTask, useTaskWrite } from './taskWrites'
import { useAssignees } from './useTasks'

export function EditTaskPage() {
  const household = useHousehold()
  const { tid = '' } = useParams()
  const query = useQuery(taskQuery(household.id, tid))
  const members = useAssignees(household.id, query.data ? [query.data] : undefined)
  return (
    <Page title={t('tasks.edit')} back={`/h/${household.id}/lists/tasks`}>
      <Loaded query={members}>
        {(list) => (
          <Loaded query={query}>
            {(task) => (
              <EditTask
                key={tid}
                household={household}
                members={list}
                task={task && !task.doneAt ? task : undefined}
                isFetching={query.isFetching}
              />
            )}
          </Loaded>
        )}
      </Loaded>
    </Page>
  )
}

interface Props {
  household: Household
  members: Member[]
  /** Nothing if it is done or deleted. */
  task: Task | undefined
  isFetching: boolean
}

function EditTask({ household, members, task, isFetching }: Props) {
  const list = `/h/${household.id}/lists/tasks`
  // If somebody finishes or deletes it while the form is open, the inputs stay.
  const [last, setLast] = useState(task)
  if (task && task !== last) setLast(task)
  if (!last) {
    // The answer may be from before somebody opened the task again.
    if (isFetching) return <Loading />
    return (
      <>
        <p>{t('tasks.notOpen')}</p>
        <Link to={list}>{t('tasks.toList')}</Link>
      </>
    )
  }
  return (
    <TaskForm household={household} members={members} task={last} isOpen={task !== undefined}>
      <DeleteTask hid={household.id} id={last.id} list={list} />
    </TaskForm>
  )
}

function DeleteTask({ hid, id, list }: { hid: string; id: string; list: string }) {
  const navigate = useNavigate()
  const remove = useTaskWrite(hid, id, () => deleteTask(hid, id))
  return (
    <section className="aside stack">
      <ErrorNotice error={remove.error} />
      <div>
        <ConfirmButton
          label={t('common.delete')}
          confirmLabel={t('common.deleteConfirm')}
          disabled={remove.isPending}
          onConfirm={() => remove.mutate(undefined, { onSuccess: () => navigate(list, { replace: true }) })}
        />
      </div>
    </section>
  )
}
