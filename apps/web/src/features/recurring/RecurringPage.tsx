import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router'
import { recurringQuery, type Template } from '../../api/money'
import { membersQuery } from '../../api/queries'
import { Loaded } from '../../components/Loading'
import { Page } from '../../components/Page'
import { formatDay, t } from '../../i18n/de'
import { useHousehold } from '../household/HouseholdLayout'
import { People } from '../money/people'
import { PausedTemplates } from './PausedTemplates'
import { capitalized, describeRhythm } from './rhythm'

export function RecurringPage() {
  const household = useHousehold()
  const members = useQuery(membersQuery(household.id))
  const recurring = useQuery(recurringQuery(household.id))
  return (
    <Page title={t('recurring.title')} lead={t('recurring.lead')} back={`/h/${household.id}/money`}>
      <Loaded query={members}>
        {(list) => (
          <Loaded query={recurring}>
            {(templates) => {
              const people = new People(list, household)
              if (templates.length === 0) {
                return (
                  <section className="empty">
                    <h2>{t('recurring.empty.title')}</h2>
                    <p>{t('recurring.empty.lead')}</p>
                  </section>
                )
              }
              return (
                <>
                  <PausedTemplates templates={templates} people={people} hid={household.id} />
                  <ul className="plates" aria-label={t('recurring.title')}>
                    {templates.map((template) => (
                      <TemplatePlate key={template.id} template={template} people={people} />
                    ))}
                  </ul>
                </>
              )
            }}
          </Loaded>
        )}
      </Loaded>
      <Link to="new" className="button primary">
        {t('recurring.new')}
      </Link>
    </Page>
  )
}

function TemplatePlate({ template, people }: { template: Template; people: People }) {
  const { id, description, amount, payerId, rhythm, startOn, nextDueOn, pausedReason } = template
  const state = pausedReason
    ? t('recurring.isPaused')
    : nextDueOn
      ? t('recurring.next', { date: formatDay(nextDueOn) })
      : t('recurring.ended')
  return (
    <li className="plate entry">
      <strong>{description}</strong>
      <span className="money">{people.money(amount)}</span>
      <span>{`${capitalized(describeRhythm(rhythm, startOn))} · ${people.say('recurring.pays', payerId)}`}</span>
      <span>{state}</span>
      <Link to={id} aria-label={t('recurring.editNamed', { description })}>
        {t('common.edit')}
      </Link>
    </li>
  )
}
