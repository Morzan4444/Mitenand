import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { ApiError, call, client, newId } from '../../api/client'
import { balancesQuery, entryKeys, settlementQuery, type Transfer } from '../../api/money'
import { refreshed } from '../../api/queries'
import { AmountInput } from '../../components/AmountInput'
import { ErrorNotice } from '../../components/ErrorNotice'
import { Form, SubmitButton } from '../../components/Form'
import { t } from '../../i18n/de'
import type { People } from './people'

interface Props {
  hid: string
  transfers: Transfer[]
  people: People
  /** The settlement these belong to; otherwise they come from the balances. */
  settlement?: string
  labelledBy: string
  /** Whether a part of the amount can be recorded here as well. */
  offersPart?: boolean
}

/** Payments that would settle everything, each to be marked as paid with one tap. */
export function Transfers({ hid, transfers, people, settlement, labelledBy, offersPart = false }: Props) {
  return (
    <ul className="plates" aria-labelledby={labelledBy}>
      {transfers.map((transfer) => (
        <TransferRow
          key={`${transfer.fromId} ${transfer.toId} ${transfer.amount}`}
          hid={hid}
          transfer={transfer}
          people={people}
          offersPart={offersPart}
          source={settlement ? settlementQuery(hid, settlement).queryKey : balancesQuery(hid).queryKey}
        />
      ))}
    </ul>
  )
}

interface RowProps {
  hid: string
  transfer: Transfer
  people: People
  offersPart: boolean
  source: readonly unknown[]
}

function TransferRow({ hid, transfer, people, offersPart, source }: RowProps) {
  const text = people.transfer(transfer)
  const [askingPart, setAskingPart] = useState(false)
  const queryClient = useQueryClient()
  const [id, setId] = useState(newId)
  const pay = useMutation({
    mutationFn: (amount: number) => {
      const { fromId: payerId, toId } = transfer
      const body = { id, payerId, toId, amount }
      return call(client.POST('/api/v1/households/{hid}/payments', { params: { path: { hid } }, body }))
    },
    meta: { affects: entryKeys(hid) },
    onSuccess: async () => {
      await refreshed(queryClient, source)
      // Still suggested according to fresh balances: then it is another payment. If they could not
      // be loaded, pressing again must not book the same payment twice.
      if (queryClient.getQueryState(source)?.status === 'success') setId(newId())
    },
  })
  if (askingPart) {
    return (
      <li className="plate transfer">
        <strong>{text}</strong>
        <PartForm
          currency={people.currency}
          max={transfer.amount}
          hint={t('settle.max', { amount: people.money(transfer.amount) })}
          pending={pay.isPending}
          error={pay.error}
          onSubmit={pay.mutate}
          onClose={() => {
            pay.reset()
            setAskingPart(false)
          }}
        />
      </li>
    )
  }
  return (
    <li className="plate transfer">
      <strong>{text}</strong>
      <div className="actions">
        <button
          type="button"
          className="button"
          aria-label={t('transfer.markPaidNamed', { transfer: text })}
          disabled={pay.isPending}
          onClick={(event) => {
            // After a payment the rows move up, and the second half of a double click would hit the next one.
            if (event.detail < 2) pay.mutate(transfer.amount)
          }}
        >
          {t('transfer.markPaid')}
        </button>
        {offersPart && (
          <button
            type="button"
            className="button"
            aria-label={t('transfer.partNamed', { transfer: text })}
            disabled={pay.isPending}
            onClick={() => setAskingPart(true)}
          >
            {t('transfer.part')}
          </button>
        )}
      </div>
      <ErrorNotice error={pay.error} />
    </li>
  )
}

interface PartProps {
  currency: string
  max: number
  hint: string
  pending: boolean
  error: unknown
  onSubmit: (amount: number) => void
  onClose: () => void
}

/** Disappears together with its row, once less is open. */
function PartForm({ currency, max, hint, pending, error, onSubmit, onClose }: PartProps) {
  const [amount, setAmount] = useState<number | null>(null)
  const [problem, setProblem] = useState<ApiError>()
  const submit = () => {
    if (amount !== null && amount > max) return setProblem(new ApiError(0, 'AMOUNT_TOO_HIGH'))
    setProblem(undefined)
    if (amount !== null) onSubmit(amount)
  }
  return (
    <Form onSubmit={submit}>
      <AmountInput label={t('amount.label')} hint={hint} currency={currency} value={amount} onChange={setAmount} required />
      <ErrorNotice error={problem ?? error} />
      <div className="actions">
        <SubmitButton pending={pending}>{t('transfer.partSave')}</SubmitButton>
        <button type="button" className="button" disabled={pending} onClick={onClose}>
          {t('common.cancel')}
        </button>
      </div>
    </Form>
  )
}
