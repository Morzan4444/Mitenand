import { useQuery } from '@tanstack/react-query'
import { Fragment } from 'react'
import { Navigate, Outlet, useLocation, useSearchParams } from 'react-router'
import { meQuery, type User } from '../../api/queries'
import { Loaded } from '../../components/Loading'

/** Sends guests to the login page and brings them back afterwards. */
export function SignedInOnly() {
  const { pathname } = useLocation()
  return (
    <Loaded fullPage query={useQuery(meQuery)}>
      {(me) =>
        me ? (
          // Another person starts with fresh screens, without what the previous one has typed.
          <Fragment key={me.id}>
            <Outlet />
          </Fragment>
        ) : (
          <Navigate to="/login" replace state={{ from: pathname }} />
        )
      }
    </Loaded>
  )
}

/** Also what happens right after signing in: on to the invite, the page asked for, or the start. */
export function GuestsOnly() {
  const state = useLocation().state as { from?: string } | null
  const invite = useInviteCode()
  return (
    <Loaded fullPage query={useQuery(meQuery)}>
      {(me) => (me ? <Navigate to={invite ? `/invite/${invite}` : (state?.from ?? '/')} replace /> : <Outlet />)}
    </Loaded>
  )
}

/** The invite that somebody follows while signing in or up, from "?invite=…". */
export function useInviteCode(): string | undefined {
  return validInviteCode(useSearchParams()[0].get('invite'))
}

/** Anything else would only make the server reject the whole registration. */
export const validInviteCode = (code: string | null) => (code && /^[\w-]{1,100}$/.test(code) ? code : undefined)

/** The signed-in person; only below `SignedInOnly`. */
export function useMe(): User {
  const { data } = useQuery(meQuery)
  if (!data) throw new Error('useMe needs SignedInOnly')
  return data
}
