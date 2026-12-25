import { NavLink, Outlet } from 'react-router'
import { t, type TextKey } from '../../i18n/de'
import { useHousehold } from '../household/HouseholdLayout'

const pages: { path: string; label: TextKey }[] = [
  { path: 'shopping', label: 'lists.shopping' },
  { path: 'tasks', label: 'lists.tasks' },
]

/** The frame around the lists of a household. */
export function ListsLayout() {
  const household = useHousehold()
  return (
    <div className="lists">
      <nav className="subnav" aria-label={t('lists.nav')}>
        {pages.map(({ path, label }) => (
          <NavLink key={path} to={path}>
            {t(label)}
          </NavLink>
        ))}
      </nav>
      <Outlet context={household} />
    </div>
  )
}
