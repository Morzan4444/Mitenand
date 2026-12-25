import type { ReactNode } from 'react'
import { Link, useNavigate } from 'react-router'
import type { Task } from '../../api/lists'
import type { Household, Member } from '../../api/queries'
import { ErrorNotice } from '../../components/ErrorNotice'
import { Field, TextField } from '../../components/Field'
import { Form, SubmitButton } from '../../components/Form'
import { MemberPicker } from '../../components/MemberPicker'
import { Notice } from '../../components/Notice'
import { t } from '../../i18n/de'
import { FormEnd } from '../money/FormEnd'
import { People } from '../money/people'
import { OpenTaskFacts } from './OpenTaskFacts'
import { hasMovedOut } from './tasks'
import { useTaskForm } from './useTaskForm'
import { useToday } from './useToday'

const NOBODY = ''

interface Props {
  household: Household
  members: Member[]
  /** Nothing for a new one. */
  task?: Task
  isOpen?: boolean
  /** Below the form, as long as the task exists. */
  children?: ReactNode
}

export function TaskForm({ household, members, task, isOpen = true, children }: Props) {
  const list = `/h/${household.id}/lists/tasks`
  const navigate = useNavigate()
  const { draft, setDraft, save, submit, conflict, gone } = useTaskForm({
    hid: household.id,
    task,
    isOpen,
    // Not among the open ones any more, where everybody would look for it.
    onSaved: (saved) => navigate(list, { replace: true, state: saved?.doneAt ? { savedDone: true } : { saved: true } }),
  })
  const set = (changes: Partial<typeof draft>) => setDraft((current) => ({ ...current, ...changes }))
  // Whoever moved out can stay assigned, but not be chosen anew.
  const kept = [draft.assigneeId, task?.assigneeId]
  const choices = members.flatMap(({ id, name }) => {
    if (!hasMovedOut(id, members)) return [{ id, name }]
    return kept.includes(id) ? [{ id, name: t('tasks.movedOut', { name }) }] : []
  })
  return (
    <>
      <Form onSubmit={submit}>
        <TextField
          label={t('tasks.name')}
          value={draft.title}
          onChange={(event) => set({ title: event.target.value })}
          required
          maxLength={200}
          pattern=".*\S.*"
          autoComplete="off"
        />
        <Field label={t('tasks.note')}>
          {(control) => (
            <textarea
              {...control}
              value={draft.note}
              onChange={(event) => set({ note: event.target.value })}
              maxLength={2000}
              rows={3}
            />
          )}
        </Field>
        <MemberPicker
          legend={t('tasks.assignee')}
          members={[{ id: NOBODY, name: t('tasks.nobody') }, ...choices]}
          value={draft.assigneeId ?? NOBODY}
          onChange={(id) => set({ assigneeId: id === NOBODY ? null : id })}
        />
        <TextField
          label={t('tasks.dueOn')}
          hint={t('tasks.dueOnHint')}
          type="date"
          value={draft.dueOn}
          min="1900-01-01"
          max="9999-12-31"
          onChange={(event) => set({ dueOn: event.target.value })}
        />
        {conflict && !gone && <Theirs task={conflict} household={household} members={members} />}
        <FormEnd>
          {gone === 'afterCreating' ? (
            <Notice>{t('tasks.gone.afterCreating')}</Notice>
          ) : (
            <ErrorNotice error={save.error} {...(gone && { texts: { NOT_FOUND: t('tasks.gone.whileEditing') } })} />
          )}
          {gone ? (
            <Link to={list} className="button primary">
              {t('tasks.toList')}
            </Link>
          ) : (
            <SubmitButton pending={save.isPending}>{t('common.save')}</SubmitButton>
          )}
        </FormEnd>
      </Form>
      {!gone && children}
    </>
  )
}

/** What somebody else has saved while the form was open. */
function Theirs({ task, household, members }: { task: Task; household: Household; members: Member[] }) {
  const today = useToday(household.timezone)
  return (
    <section className="notice" aria-labelledby="theirs">
      <h2 id="theirs">{t('tasks.theirs')}</h2>
      <div>
        <strong>{task.title}</strong>
        <p>
          <OpenTaskFacts task={task} members={members} people={new People(members, household)} today={today} />
        </p>
      </div>
      {task.note && <p className="note">{task.note}</p>}
      <p>{t('tasks.merged')}</p>
    </section>
  )
}
