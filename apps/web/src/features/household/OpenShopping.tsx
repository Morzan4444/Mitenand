import { Link } from 'react-router'
import { Loaded } from '../../components/Loading'
import { t } from '../../i18n/de'
import { useShopping } from '../lists/useShopping'

/** How many things are still to be bought; nothing if there are none. */
export function OpenShopping({ hid }: { hid: string }) {
  const { query, items } = useShopping(hid)
  const count = items.filter(({ checkedAt }) => !checkedAt).length
  return (
    <Loaded query={query}>
      {() =>
        count > 0 && (
          <Link to="lists/shopping" className="plate alone">
            <strong>{t('shopping.title')}</strong>
            <span>{count === 1 ? t('shopping.count.one') : t('shopping.count', { count: String(count) })}</span>
          </Link>
        )
      }
    </Loaded>
  )
}
