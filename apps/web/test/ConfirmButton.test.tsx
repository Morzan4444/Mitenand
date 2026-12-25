import { act, fireEvent, render, screen } from '@testing-library/react'
import { ConfirmButton } from '../src/components/ConfirmButton'

afterEach(() => {
  vi.useRealTimers()
})

test('ein Doppelklick bestätigt nicht, ein zweites Drücken nach einem Moment schon', () => {
  vi.useFakeTimers()
  const onConfirm = vi.fn()
  render(<ConfirmButton label="Löschen" confirmLabel="Wirklich?" onConfirm={onConfirm} />)
  const button = screen.getByRole('button')
  fireEvent.click(button)
  fireEvent.click(button)
  expect(onConfirm).not.toHaveBeenCalled()
  expect(button.textContent).toBe('Wirklich?')
  expect(button.getAttribute('aria-disabled')).toBe('true')
  act(() => vi.advanceTimersByTime(600))
  expect(button.getAttribute('aria-disabled')).toBeNull()
  fireEvent.click(button)
  expect(onConfirm).toHaveBeenCalledOnce()
  expect(button.textContent).toBe('Löschen')
})

test('solange die Aktion läuft, behält der Knopf den Fokus und tut nichts', () => {
  const onConfirm = vi.fn()
  const button = (disabled: boolean) => (
    <ConfirmButton label="Löschen" confirmLabel="Wirklich?" disabled={disabled} onConfirm={onConfirm} />
  )
  const { rerender } = render(button(false))
  screen.getByRole('button').focus()
  rerender(button(true))
  const pending = screen.getByRole<HTMLButtonElement>('button')
  expect(pending.disabled).toBe(false)
  expect(pending.getAttribute('aria-disabled')).toBe('true')
  fireEvent.click(pending)
  expect(pending.textContent).toBe('Löschen')
  expect(document.activeElement).toBe(pending)
})

test('eine gehaltene Taste löst nichts aus, erst ein neuer Druck', () => {
  render(<ConfirmButton label="Löschen" confirmLabel="Wirklich?" onConfirm={() => {}} />)
  const button = screen.getByRole('button')
  // Browsers turn every key press that is not prevented into a click, also a repeated one.
  expect(fireEvent.keyDown(button, { key: 'Enter' })).toBe(true)
  expect(fireEvent.keyDown(button, { key: 'Enter', repeat: true })).toBe(false)
  expect(fireEvent.keyDown(button, { key: 'Tab', repeat: true })).toBe(true)
})
