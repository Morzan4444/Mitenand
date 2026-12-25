import { useQuery } from '@tanstack/react-query'
import { membersQuery } from '../../api/queries'
import { Loaded } from '../../components/Loading'
import { Page } from '../../components/Page'
import { t } from '../../i18n/de'
import { useHousehold } from '../household/HouseholdLayout'
import { TaskForm } from './TaskForm'

export function NewTaskPage() {
  const household = useHousehold()
  return (
    <Page title={t('tasks.new')} back={`/h/${household.id}/lists/tasks`}>
      <Loaded query={useQuery(membersQuery(household.id))}>
        {(members) => <TaskForm household={household} members={members} />}
      </Loaded>
    </Page>
  )
}
