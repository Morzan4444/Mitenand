import { Page } from '../../components/Page'
import { t } from '../../i18n/de'

export function MoneyPage() {
  return (
    <Page title={t('money.title')}>
      <section className="empty">
        <h2>{t('money.empty.title')}</h2>
        <p>{t('money.empty.lead')}</p>
      </section>
    </Page>
  )
}
