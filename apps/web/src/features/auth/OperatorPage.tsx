import { useQuery } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { hasCode } from '../../api/client'
import { operatorQuery } from '../../api/queries'
import { Loaded } from '../../components/Loading'
import { NotFoundPage } from '../../components/NotFoundPage'
import { Page } from '../../components/Page'
import { formatBytes, formatNumber, t } from '../../i18n/de'

/** How much of the server is in use, for the people who run it. */
export function OperatorPage() {
  const query = useQuery(operatorQuery)
  if (hasCode(query.error, 'NOT_FOUND')) return <NotFoundPage />
  return (
    <Page title={t('operator.title')} lead={t('operator.lead')} back="/account">
      <Loaded query={query}>
        {({ accounts, households, storage, receipts, emailsToday }) => (
          <>
            <Usage title={t('operator.households')} {...households} format={formatNumber} />
            <Usage title={t('operator.photosTotal')} {...storage} format={formatBytes} />
            <Usage
              title={t('operator.photos')}
              used={receipts.largestHouseholdBytes}
              limit={receipts.limitPerHouseholdBytes}
              warning={receipts.warning}
              format={formatBytes}
            >
              {receipts.householdsNearLimit > 0 && (
                <p>{t('operator.photosNear', { count: formatNumber(receipts.householdsNearLimit) })}</p>
              )}
            </Usage>
            <Usage title={t('operator.emails')} {...emailsToday} format={formatNumber}>
              <p>{t('operator.emailsWaiting', { count: formatNumber(emailsToday.waiting) })}</p>
            </Usage>
            <section className="stack">
              <h2>{t('operator.accounts')}</h2>
              <p>{t('operator.accountsCount', { count: formatNumber(accounts) })}</p>
            </section>
          </>
        )}
      </Loaded>
    </Page>
  )
}

interface UsageProps {
  title: string
  used: number
  /** Null: turned off. */
  limit: number | null
  warning: boolean
  format: (value: number) => string
  children?: ReactNode
}

function Usage({ title, used, limit, warning, format, children }: UsageProps) {
  return (
    <section className={warning ? 'usage stack notice warning' : 'usage stack'}>
      <h2>{title}</h2>
      {warning && (
        <p>
          <strong>{t(limit !== null && used >= limit ? 'operator.reached' : 'operator.nearlyReached')}</strong>
        </p>
      )}
      {limit === null ? (
        <p>{t('operator.noLimit', { used: format(used) })}</p>
      ) : (
        <>
          <p>
            {t('operator.ofLimit', {
              used: format(used),
              limit: format(limit),
              percent: String(Math.floor((used / limit) * 100)),
            })}
          </p>
          <progress max={limit} value={Math.min(used, limit)} aria-label={title} />
        </>
      )}
      {children}
    </section>
  )
}
