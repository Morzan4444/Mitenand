import type { ReactNode } from 'react'
import { t } from '../../i18n/de'
import type { People } from './people'

/** The own balance, in words and as an amount. */
export function OwnBalance({ cents, people, children }: { cents: number; people: People; children?: ReactNode }) {
  const direction = cents > 0 ? 'gets' : cents < 0 ? 'owes' : 'even'
  return (
    <section className={`own-balance ${direction}`} aria-label={t('balance.own')}>
      <p>{t(`balance.own.${direction}`)}</p>
      {cents !== 0 && <p className="money">{people.money(Math.abs(cents))}</p>}
      {children}
    </section>
  )
}
