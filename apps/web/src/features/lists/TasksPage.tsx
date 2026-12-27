import { useState } from 'react'
import { Link } from 'react-router'
import type { ListedTask } from '../../api/lists'
import type { Household, Member } from '../../api/queries'
import { Icon } from '../../components/Icon'
import { Loaded } from '../../components/Loading'
import { Notice } from '../../components/Notice'
import { Page } from '../../components/Page'
import { formatMoment, t } from '../../i18n/de'
import { useJustSaved, useTold } from '../../useJustSaved'
import { useHousehold } from '../household/HouseholdLayout'
import { MoreButton, shownPages } from '../money/MoneyPage'
import { People } from '../money/people'
import { Choice } from '../money/SplitFields'
import { OpenTaskFacts } from './OpenTaskFacts'
import { TaskRow } from './TaskRow'
import { useDoneTasks } from './useDoneTasks'
import { useRepeatedTap } from './useRepeatedTap'
import { useTasks } from './useTasks'
import { useToday } from './useToday'

export function TasksPage() {
  const household = useHousehold()
  const saved = useJustSaved()
  const savedDone = useTold('savedDone')
  const taps = useRepeatedTap()
  const { tasks, members } = useTasks(household.id)
  return (
    <Page title={t('tasks.title')}>
      {saved && <Notice>{t('common.saved')}</Notice>}
      {savedDone && <Notice>{t('tasks.savedDone')}</Notice>}
      <div className="actions">
        <Link to="new" className="button primary">
          {t('tasks.new')}
        </Link>
      </div>
      <Loaded query={members}>
        {(list) => (
          <Loaded query={tasks}>
            {(open) => (
              <div className="sections" {...taps.handlers}>
                <OpenTasks household={household} members={list} tasks={open} onCheck={taps.remember} />
                <DoneTasks household={household} onCheck={taps.remember} />
              </div>
            )}
          </Loaded>
        )}
      </Loaded>
    </Page>
  )
}

interface SectionProps {
  household: Household
  onCheck: () => void
}

function OpenTasks({ household, members, tasks, onCheck }: SectionProps & { members: Member[]; tasks: ListedTask[] }) {
  const today = useToday(household.timezone)
  const people = new People(members, household)
  const [filter, setFilter] = useState<'all' | 'mine'>('all')
  const shown = filter === 'all' ? tasks : tasks.filter(({ assigneeId }) => assigneeId === household.me.id)
  if (tasks.length === 0) {
    return (
      <section>
        <div className="empty">
          <h2>{t('tasks.empty.title')}</h2>
          <p>{t('tasks.empty.lead')}</p>
        </div>
      </section>
    )
  }
  return (
    <section>
      <h2 id="open">{t('tasks.open')}</h2>
      <Choice
        legend={t('tasks.filter')}
        options={[
          { value: 'all', label: t('tasks.filter.all') },
          { value: 'mine', label: t('tasks.filter.mine') },
        ]}
        value={filter}
        onChange={setFilter}
      />
      {shown.length === 0 ? (
        <p>{t('tasks.noneOfMine')}</p>
      ) : (
        <ul className="plates" aria-labelledby="open">
          {shown.map((task) => (
            <TaskRow
              key={task.id}
              hid={household.id}
              task={task}
              onCheck={onCheck}
              facts={<OpenTaskFacts task={task} members={members} people={people} today={today} />}
              action={
                <Link to={task.id} className="button quiet" aria-label={t('tasks.editNamed', { title: task.title })}>
                  <Icon name="edit" />
                </Link>
              }
            />
          ))}
        </ul>
      )}
    </section>
  )
}

/** Only loads anything once it is opened. */
function DoneTasks(props: SectionProps) {
  const [isOpen, setIsOpen] = useState(false)
  return (
    <section>
      <details className="done-tasks" onToggle={(event) => setIsOpen(event.currentTarget.open)}>
        <summary>
          <h2 id="done">{t('tasks.done')}</h2>
        </summary>
        {isOpen && <DoneList {...props} />}
      </details>
    </section>
  )
}

function DoneList({ household: { id: hid, timezone }, onCheck }: SectionProps) {
  const query = useDoneTasks(hid)
  return (
    <div className="stack">
      <Loaded query={shownPages(query)}>
        {(tasks) =>
          tasks.length === 0 ? (
            <p>{t('tasks.noneDone')}</p>
          ) : (
            <ul className="plates" aria-labelledby="done">
              {tasks.map((task) => (
                <TaskRow
                  key={task.id}
                  hid={hid}
                  task={task}
                  onCheck={onCheck}
                  facts={
                    <span className="task-facts">
                      <span>{task.doneByName}</span> <span>{task.doneAt && formatMoment(task.doneAt, timezone)}</span>
                    </span>
                  }
                  deletable
                />
              ))}
            </ul>
          )
        }
      </Loaded>
      <MoreButton query={query} />
    </div>
  )
}
