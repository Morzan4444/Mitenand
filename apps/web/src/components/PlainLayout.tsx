import { Link, Outlet } from 'react-router'
import { PhotoNotice } from '../features/money/photos'
import { t } from '../i18n/de'
import { SiteLinks } from './SiteLinks'

/** For screens outside of a household: just the name of the app and one column. */
export function PlainLayout() {
  return (
    <div className="plain">
      <header>
        <Link to="/" className="brand">
          <img src="/icon.svg" alt="" width="32" height="32" />
          {t('app.name')}
        </Link>
      </header>
      <PhotoNotice />
      <Outlet />
      <SiteLinks />
    </div>
  )
}
