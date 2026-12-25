import { Link } from 'react-router'
import type { Template } from '../../api/money'
import { t } from '../../i18n/de'
import type { People } from '../money/people'
import { pauseReason } from './rhythm'

/** Nothing is booked during a pause, so this stands out wherever money is shown. */
export function PausedTemplates({ templates, people, hid }: { templates: Template[]; people: People; hid: string }) {
  return templates
    .filter(({ pausedReason }) => pausedReason !== null)
    .map((template) => (
      <section key={template.id} className="notice warning">
        <h2>{t('recurring.paused', { description: template.description })}</h2>
        <p>{pauseReason(template, people.name)}</p>
        <Link to={`/h/${hid}/money/recurring/${template.id}`} className="button">
          {t(template.pausedReason === 'ENTRY_LIMIT' ? 'recurring.editNamed' : 'recurring.correct', {
            description: template.description,
          })}
        </Link>
      </section>
    ))
}
