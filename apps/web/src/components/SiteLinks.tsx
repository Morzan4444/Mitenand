import { useQuery } from '@tanstack/react-query'
import { siteQuery } from '../api/queries'
import { t } from '../i18n/de'

/** Texts by the people who run this server. While they are unknown, nothing is missing on the page. */
export function SiteLinks() {
  const { data } = useQuery(siteQuery)
  if (!data) return null
  const links = [
    [t('site.imprint'), data.imprintUrl],
    [t('site.privacy'), data.privacyUrl],
    [t('site.source'), data.sourceUrl],
  ] as const
  return (
    <footer>
      {links.map(
        ([label, href]) =>
          href && (
            // In a new tab, so that a half-filled registration is still there afterwards.
            <a key={label} href={href} target="_blank" rel="noreferrer">
              {label}
            </a>
          ),
      )}
    </footer>
  )
}
