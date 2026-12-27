import { useState } from 'react'
import { Link } from 'react-router'
import type { ListedTask } from '../../api/lists'
import type { Household } from '../../api/queries'
import { Loaded } from '../../components/Loading'
import { t } from '../../i18n/de'
import { OpenTaskFacts } from '../lists/OpenTaskFacts'
import { TaskRow } from '../lists/TaskRow'
import { tasksForHome } from '../lists/tasks'
import { useRepeatedTap } from '../lists/useRepeatedTap'
import { useTasks } from '../lists/useTasks'
import { useToday } from '../lists/useToday'
import { People } from '../money/people'

/** The tasks that this person should do or take over soon, and the one just done; nothing if there are none. */
export function DueTasks({ household }: { household: Household }) {
  const { tasks, members } = useTasks(household.id)
  const today = useToday(household.timezone)
  const taps = useRepeatedTap()
  const [finished, setFinished] = useState<ListedTask>()
  return (
    <Loaded query={members}>
      {(list) => (
        <Loaded query={tasks}>
          {(open) => {
            const due = tasksForHome(open, household.me.id, list, today)
            // Not if somebody has opened it again.
            const told = finished && !open.some(({ id }) => id === finished.id) ? finished : undefined
            if (due.length === 0 && !told) return null
            const people = new People(list, household)
            return (
              <section className="stack" aria-labelledby="due">
                <div>
                  <h2 id="due">{t('tasks.home')}</h2>
                  {/* Always there, so that screen readers notice the change. */}
                  <p role="status">{told && <span key={told.id}>{t('tasks.finished', { title: told.title })}</span>}</p>
                </div>
                {due.length > 0 && (
                  <ul className="plates" aria-labelledby="due" {...taps.handlers}>
                    {due.map((task) => (
                      <TaskRow
                        key={task.id}
                        hid={household.id}
                        task={task}
                        onCheck={taps.remember}
                        onStored={setFinished}
                        facts={<OpenTaskFacts task={task} members={list} people={people} today={today} />}
                      />
                    ))}
                  </ul>
                )}
                <div className="links">
                  <Link to="lists/tasks">{t('tasks.toList')}</Link>
                </div>
              </section>
            )
          }}
        </Loaded>
      )}
    </Loaded>
  )
}
