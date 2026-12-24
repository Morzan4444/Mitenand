import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { call, client, newId } from '../../api/client'
import { balancesQuery, entryKeys, settlementQuery, type Transfer } from '../../api/money'
import { refreshed } from '../../api/queries'
import { ErrorNotice } from '../../components/ErrorNotice'
import { t } from '../../i18n/de'
import type { People } from './people'

interface Props {
  hid: string
  transfers: Transfer[]
  people: People
  /** The settlement these belong to; otherwise they come from the balances. */
  settlement?: string
  labelledBy: string
}

/** Payments that would settle everything, each to be marked as paid with one tap. */
export function Transfers({ hid, transfers, people, settlement, labelledBy }: Props) {
  return (
    <ul className="plates" aria-labelledby={labelledBy}>
      {transfers.map((transfer) => (
        <TransferRow
          key={`${transfer.fromId} ${transfer.toId} ${transfer.amount}`}
          hid={hid}
          transfer={transfer}
          text={people.transfer(transfer)}
          source={settlement ? settlementQuery(hid, settlement).queryKey : balancesQuery(hid).queryKey}
        />
      ))}
    </ul>
  )
}

function TransferRow({ hid, transfer, text, source }: { hid: string; transfer: Transfer; text: string; source: readonly unknown[] }) {
  const queryClient = useQueryClient()
  const [id, setId] = useState(newId)
  const pay = useMutation({
    mutationFn: () => {
      const { fromId: payerId, toId, amount } = transfer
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
  return (
    <li className="plate transfer">
      <strong>{text}</strong>
      <button
        type="button"
        className="button"
        aria-label={t('transfer.markPaidNamed', { transfer: text })}
        disabled={pay.isPending}
        onClick={() => pay.mutate()}
      >
        {t('transfer.markPaid')}
      </button>
      <ErrorNotice error={pay.error} />
    </li>
  )
}
