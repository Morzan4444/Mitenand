import { Link } from 'react-router'
import type { Member } from '../../api/queries'
import { t } from '../../i18n/de'

/** The house of the household: a lit window for everybody who lives there. */
export function Facade({ residents, mayInvite }: { residents: Member[]; mayInvite: boolean }) {
  return (
    <section className="facade" aria-labelledby="residents">
      <h2 id="residents" className="visually-hidden">
        {t('home.residents')}
      </h2>
      <div className="roof" aria-hidden="true" />
      <ul>
        {residents.map(({ id, name }) => (
          <li key={id}>
            <span className="window lit" aria-hidden="true" />
            <span className="sill">{name}</span>
          </li>
        ))}
        {mayInvite && (
          <li>
            <Link to="household">
              <span className="window" aria-hidden="true" />
              <span className="sill">{t('home.invite')}</span>
            </Link>
          </li>
        )}
      </ul>
    </section>
  )
}
