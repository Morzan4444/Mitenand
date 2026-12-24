import { Link } from 'react-router'
import { t } from '../i18n/de'
import { Page } from './Page'

export function NotFoundPage() {
  return (
    <Page title={t('notFound.title')} lead={t('notFound.lead')}>
      <Link to="/" className="button primary">
        {t('common.toStart')}
      </Link>
    </Page>
  )
}
