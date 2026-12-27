import type { ListedTask } from '../../api/lists'
import type { Member } from '../../api/queries'
import type { People } from '../money/people'
import { assigneeLabel, dueLabel } from './tasks'

interface Props {
  task: ListedTask
  members: Member[]
  people: People
  today: string
}

/** Who does it, and until when. */
export function OpenTaskFacts({ task: { assigneeId, dueOn }, members, people, today }: Props) {
  const due = dueOn === null ? undefined : dueLabel(dueOn, today)
  return (
    <span className="task-facts">
      {due && <span className={due.overdue ? 'overdue' : undefined}>{due.text}</span>}{' '}
      <span>{assigneeLabel(assigneeId, members, people)}</span>
    </span>
  )
}
