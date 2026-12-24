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
