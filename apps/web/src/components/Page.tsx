import { useEffect, useRef, type ReactNode } from 'react'
import { Link } from 'react-router'
import { t } from '../i18n/de'
import { Icon } from './Icon'

interface Props {
  title: string
  /** For screens whose title is already visible elsewhere; screen readers still get it. */
  titleHidden?: boolean
  /** A few words above the title. */
  eyebrow?: string
  /** A sentence below the title. */
  lead?: string
  /** Where the link above the title leads; without it there is none. */
  back?: string
  children?: ReactNode
}

// The first page of a visit is announced by the browser itself.
let firstPage = true

/** The content of a screen. Sets the window title and tells screen readers about the new page. */
export function Page({ title, titleHidden, eyebrow, lead, back, children }: Props) {
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    document.title = `${title} · ${t('app.name')}`
    if (!firstPage) heading.current?.focus()
    firstPage = false
  }, [title])
  return (
    <main className="page">
      {back && (
        <Link to={back} className="back">
          <Icon name="back" />
          {t('common.back')}
        </Link>
      )}
      {eyebrow && <p className="eyebrow">{eyebrow}</p>}
      <h1 ref={heading} tabIndex={-1} className={titleHidden ? 'visually-hidden' : undefined}>
        {title}
      </h1>
      {lead && <p className="lead">{lead}</p>}
      {children}
    </main>
  )
}
