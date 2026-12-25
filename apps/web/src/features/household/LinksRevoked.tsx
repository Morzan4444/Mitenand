import { Link } from 'react-router'
import { t } from '../../i18n/de'

/** After an admin has made somebody leave: whoever still has an old link cannot use it any more. */
export function LinksRevoked({ to }: { to: string }) {
  const label = t('invites.makeNew')
  return (
    <div role="status" className="notice">
      <p>{t('invites.allRevoked')}</p>
      {/* On the same page, the browser itself jumps to the section. */}
      {to.startsWith('#') ? (
        <a href={to} className="button">
          {label}
        </a>
      ) : (
        <Link to={to} className="button">
          {label}
        </Link>
      )}
    </div>
  )
}
