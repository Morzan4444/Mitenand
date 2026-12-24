import { Page } from '../../components/Page'
import { t } from '../../i18n/de'

/** Replaces a form that has sent a mail. `lead` must not claim more than the server reveals. */
export function MailSent({ lead, onAgain }: { lead: string; onAgain: () => void }) {
  return (
    <Page title={t('mailSent.title')} lead={lead}>
      <p>{t('mailSent.nothing')}</p>
      <button type="button" className="button" onClick={onAgain}>
        {t('mailSent.again')}
      </button>
    </Page>
  )
}
