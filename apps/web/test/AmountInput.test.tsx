import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { AmountInput } from '../src/components/AmountInput'

/** Holds the value like a form does and shows what it received. */
function Harness({ initial = null }: { initial?: number | null }) {
  const [value, setValue] = useState(initial)
  return (
    <>
      <AmountInput label="Betrag" currency="CHF" value={value} onChange={setValue} />
      <output>{String(value)}</output>
      <button onClick={() => setValue(500)}>Fünf</button>
    </>
  )
}
const input = () => screen.getByRole<HTMLInputElement>('textbox', { name: 'Betrag' })
const value = () => screen.getByRole('status').textContent

test('meldet Rappen und schreibt den Betrag beim Verlassen schön', async () => {
  render(<Harness />)
  await userEvent.type(input(), '1234,5')
  expect(value()).toBe('123450')
  expect(input().value).toBe('1234,5')
  await userEvent.tab()
  expect(input().value).toBe('1’234.50')
  expect(value()).toBe('123450')
})

test('meldet null bei einer ungültigen Eingabe und erklärt sie erst beim Verlassen', async () => {
  render(<Harness initial={1000} />)
  expect(input().value).toBe('10.00')
  await userEvent.clear(input())
  await userEvent.type(input(), '12.345')
  expect(value()).toBe('null')
  expect(input().getAttribute('aria-invalid')).toBeNull()

  await userEvent.tab()
  expect(input().value).toBe('12.345')
  expect(input().getAttribute('aria-invalid')).toBe('true')
  const hint = document.getElementById(input().getAttribute('aria-describedby')!)
  expect(hint?.textContent).toMatch('Bitte gib einen Betrag wie 12.50 ein, höchstens eine Million.')

  await userEvent.clear(input())
  await userEvent.type(input(), '12.34')
  expect(input().getAttribute('aria-invalid')).toBeNull()
  expect(value()).toBe('1234')
})

test('leer ist null und kein Fehler', async () => {
  render(<Harness initial={1000} />)
  await userEvent.clear(input())
  await userEvent.tab()
  expect(value()).toBe('null')
  expect(input().getAttribute('aria-invalid')).toBeNull()
})

test('übernimmt einen Wert, der von aussen kommt', async () => {
  render(<Harness />)
  await userEvent.type(input(), 'abc')
  await userEvent.click(screen.getByRole('button', { name: 'Fünf' }))
  expect(input().value).toBe('5.00')
  expect(input().getAttribute('aria-invalid')).toBeNull()
})
