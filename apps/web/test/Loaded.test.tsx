import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ApiError } from '../src/api/client'
import { Loaded } from '../src/components/Loading'

const answers = { outer: vi.fn<() => Promise<string>>(), inner: vi.fn<() => Promise<string>>() }

function Part({ name, children }: { name: keyof typeof answers; children?: React.ReactNode }) {
  const query = useQuery({ queryKey: [name], queryFn: answers[name] })
  return (
    <Loaded query={query}>
      {(data) => (
        <>
          <p>{data}</p>
          <input aria-label={name} />
          {children}
        </>
      )}
    </Loaded>
  )
}

async function show() {
  answers.outer.mockResolvedValue('Saldo 30')
  answers.inner.mockResolvedValue('Ausgaben')
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <Part name="outer">
        <Part name="inner" />
      </Part>
    </QueryClientProvider>,
  )
  await screen.findByText('Ausgaben')
  return queryClient
}

test.each([
  [403, 'MOVED_OUT', 'Du bist aus dieser WG ausgezogen'],
  [404, 'NOT_FOUND', 'Das gibt es nicht oder nicht mehr.'],
])('%i beim Aktualisieren: der Fehler ersetzt die Daten', async (status, code, text) => {
  const queryClient = await show()
  answers.outer.mockRejectedValue(new ApiError(status, code))
  await queryClient.refetchQueries()
  expect((await screen.findByRole('alert')).textContent).toContain(text)
  expect(screen.queryByText('Saldo 30')).toBeNull()
})

test.each([
  [0, 'NETWORK_ERROR', 'Keine Verbindung'],
  [500, 'INTERNAL_ERROR', 'Das hat leider nicht geklappt'],
  // From a proxy while the server restarts.
  [404, 'UNKNOWN', 'Das hat leider nicht geklappt'],
])('%i beim Aktualisieren: Daten und Eingaben bleiben, mit einem einzigen Hinweis', async (status, code, text) => {
  const queryClient = await show()
  await userEvent.type(screen.getByLabelText('inner'), 'getippt')
  const error = new ApiError(status, code)
  answers.outer.mockRejectedValue(error)
  answers.inner.mockRejectedValue(error)
  await queryClient.refetchQueries()
  const alert = await screen.findByRole('alert')
  expect(alert.textContent).toContain(text)
  expect(alert.textContent).toContain('Stand')
  expect(screen.getByText('Saldo 30')).toBeTruthy()
  expect(screen.getByLabelText<HTMLInputElement>('inner').value).toBe('getippt')

  answers.outer.mockResolvedValue('Saldo 40')
  answers.inner.mockResolvedValue('Neue Ausgaben')
  await userEvent.click(screen.getByRole('button', { name: 'Nochmals versuchen' }))
  await screen.findByText('Saldo 40')
  await screen.findByText('Neue Ausgaben')
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.getByLabelText<HTMLInputElement>('inner').value).toBe('getippt')
})

test('schlägt nur der innere Teil fehl, steht der Hinweis dort', async () => {
  const queryClient = await show()
  answers.inner.mockRejectedValue(new ApiError(500, 'INTERNAL_ERROR'))
  await queryClient.refetchQueries()
  expect(await screen.findAllByRole('alert')).toHaveLength(1)
})
