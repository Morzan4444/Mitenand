import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { MemberPicker } from '../src/components/MemberPicker'

const members = [
  { id: 'a', name: 'Anna' },
  { id: 'b', name: 'Ben' },
  { id: 'c', name: 'Chiara' },
]

test('eine Person: genau eine ist gewählt', async () => {
  function Harness() {
    const [value, setValue] = useState<string | null>(null)
    return (
      <>
        <MemberPicker legend="Bezahlt von" members={members} value={value} onChange={setValue} />
        <output>{value}</output>
      </>
    )
  }
  render(<Harness />)
  expect(screen.getByRole('group', { name: 'Bezahlt von' })).toBeTruthy()
  await userEvent.click(screen.getByRole('radio', { name: 'Anna' }))
  await userEvent.click(screen.getByRole('radio', { name: 'Ben' }))
  expect(screen.getByRole('status').textContent).toBe('b')
  expect(screen.getAllByRole<HTMLInputElement>('radio').map((r) => r.checked)).toEqual([false, true, false])
})

test('mehrere Personen: in der Reihenfolge der Mitglieder, auch mit der Tastatur', async () => {
  function Harness() {
    const [value, setValue] = useState(['b'])
    return (
      <>
        <MemberPicker multiple legend="Für wen" members={members} value={value} onChange={setValue} />
        <output>{value.join()}</output>
      </>
    )
  }
  render(<Harness />)
  await userEvent.click(screen.getByRole('checkbox', { name: 'Chiara' }))
  await userEvent.click(screen.getByRole('checkbox', { name: 'Anna' }))
  expect(screen.getByRole('status').textContent).toBe('a,b,c')
  await userEvent.tab()
  await userEvent.keyboard(' ')
  expect(screen.getByRole('status').textContent).toBe('a,c')
})

test('zwei Auswahlen auf einer Seite stören sich nicht', async () => {
  const onChange = vi.fn()
  render(
    <>
      <MemberPicker legend="Von" members={members} value="a" onChange={onChange} />
      <MemberPicker legend="An" members={members} value="b" onChange={onChange} />
    </>,
  )
  expect(screen.getAllByRole<HTMLInputElement>('radio').filter((r) => r.checked)).toHaveLength(2)
})
