import type { UseQueryResult } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { t } from '../i18n/de'
import { ErrorNotice } from './ErrorNotice'
import { Page } from './Page'

export function Loading() {
  return (
    <p role="status" className="loading">
      {t('common.loading')}
    </p>
  )
}

export function LoadingPage() {
  return (
    <main className="page">
      <Loading />
    </main>
  )
}

interface LoadedProps<T> {
  query: UseQueryResult<T>
  /** For use outside of a `Page`. */
  fullPage?: boolean
  children: (data: T) => ReactNode
}

/** Shows the data of a query, or that it is loading or has failed. */
export function Loaded<T>({ query, fullPage, children }: LoadedProps<T>) {
  if (query.data !== undefined) return children(query.data)
  if (!query.error) return fullPage ? <LoadingPage /> : <Loading />
  const notice = <ErrorNotice error={query.error} onRetry={() => void query.refetch()} />
  return fullPage ? <Page title={t('common.failed')}>{notice}</Page> : notice
}
