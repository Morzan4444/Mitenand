import { useQueryClient, type UseQueryResult } from '@tanstack/react-query'
import { createContext, useContext, type ReactNode } from 'react'
import { ApiError, isUnreachable } from '../api/client'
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
  /** Does not report a missing connection while there is data, because the screen does so itself. */
  quiet?: boolean
  children: (data: T) => ReactNode
}

/** Set below a `Loaded` that already says that the shown data may be outdated. */
const Reported = createContext(false)

/**
 * Shows the data of a query, or that it is loading or has failed. When refreshing fails, the data
 * stays with a notice, unless the server says that this person may not see it (any more).
 */
export function Loaded<T>({ query, fullPage, quiet = false, children }: LoadedProps<T>) {
  const { data, error } = query
  const queryClient = useQueryClient()
  const reported = useContext(Reported)
  if (data === undefined && !error) return fullPage ? <LoadingPage /> : <Loading />
  if (data === undefined || isRefusal(error)) {
    const notice = <ErrorNotice error={error} onRetry={() => void query.refetch()} />
    return fullPage ? <Page title={t('common.failed')}>{notice}</Page> : notice
  }
  const isReported = error !== null && !(quiet && isUnreachable(error))
  // One notice speaks for all parts of the screen, so it also repeats their requests.
  const retry = () =>
    void queryClient.refetchQueries({ type: 'active', predicate: ({ state }) => state.status === 'error' })
  return (
    <>
      {isReported && !reported && <ErrorNotice error={error} note={t('common.outdated')} onRetry={retry} />}
      <Reported value={reported || isReported}>{children(data)}</Reported>
    </>
  )
}

const isRefusal = (error: unknown) =>
  error instanceof ApiError && [403, 404].includes(error.status) && !isUnreachable(error)
