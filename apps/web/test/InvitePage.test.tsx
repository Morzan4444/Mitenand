import { QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router'
import { client } from '../src/api/client'
import { createQueryClient, inviteQuery, meQuery } from '../src/api/queries'
import { InvitePage } from '../src/features/household/InvitePage'

afterEach(() => vi.restoreAllMocks())

test('bleibt in der WG keine Admin-Person, sagt die Einladung, wer helfen kann', async () => {
  const queryClient = createQueryClient()
  queryClient.setQueryData(meQuery.queryKey, { id: 'u', name: 'Ben', email: 'ben@example.com' })
  queryClient.setQueryData(inviteQuery('abc').queryKey, { householdName: 'WG Sonnenweg', valid: true })
  vi.spyOn(client, 'POST').mockResolvedValue({
    error: { error: { code: 'HOUSEHOLD_WITHOUT_ADMIN', message: 'x' } },
    response: new Response(null, { status: 409 }),
  } as never)
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/invite/abc']}>
        <Routes>
          <Route path="/invite/:code" element={<InvitePage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  await userEvent.click(screen.getByRole('button', { name: 'Beitreten' }))
  const text = (await screen.findByRole('alert')).textContent
  expect(text).toContain('keine Admin-Person bleibt')
  expect(text).toContain('Bitte jemanden aus der WG')
})
