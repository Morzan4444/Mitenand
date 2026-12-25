import { useMutation } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { call, client, hasCode } from '../../api/client'
import { photoKeys, type Entry } from '../../api/money'
import { photoUrl } from '../../api/photos'
import { ConfirmButton } from '../../components/ConfirmButton'
import { ErrorNotice } from '../../components/ErrorNotice'
import { t } from '../../i18n/de'

/** The stored photos of an expense; pressing one shows it large. */
export function Receipts({ hid, entry, editable }: { hid: string; entry: Entry; editable: boolean }) {
  const [open, setOpen] = useState<string>()
  return (
    <>
      <ul className="receipts">
        {entry.receiptIds.map((id, index) => (
          <li key={id}>
            <button
              type="button"
              aria-label={t('photos.enlarge', { number: String(index + 1) })}
              onClick={() => setOpen(id)}
            >
              <img src={photoUrl(hid, id)} alt="" loading="lazy" />
            </button>
          </li>
        ))}
      </ul>
      {open && entry.receiptIds.includes(open) && (
        <ReceiptDialog
          key={open}
          hid={hid}
          id={open}
          alt={t('photos.alt', { number: String(entry.receiptIds.indexOf(open) + 1), title: entry.description })}
          editable={editable}
          onClose={() => setOpen(undefined)}
        />
      )}
    </>
  )
}

interface DialogProps {
  hid: string
  id: string
  alt: string
  editable: boolean
  onClose: () => void
}

function ReceiptDialog({ hid, id, alt, editable, onClose }: DialogProps) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const element = dialog.current!
    // Closing gives the focus back to the button that opened it.
    element.showModal()
    return () => element.close()
  }, [])
  const remove = useMutation({
    mutationFn: async () => {
      try {
        await call(client.DELETE('/api/v1/households/{hid}/receipts/{rid}', { params: { path: { hid, rid: id } } }))
      } catch (error) {
        // Somebody else was faster, or the answer to an earlier attempt got lost.
        if (!hasCode(error, 'NOT_FOUND')) throw error
      }
    },
    meta: { affects: photoKeys(hid) },
  })
  return (
    <dialog ref={dialog} className="receipt" aria-label={alt} onCancel={onClose}>
      <img src={photoUrl(hid, id)} alt={alt} />
      <ErrorNotice error={remove.error} />
      <div className="actions">
        <button type="button" className="button primary" onClick={onClose}>
          {t('common.close')}
        </button>
        {editable && (
          <ConfirmButton
            label={t('photos.delete')}
            confirmLabel={t('common.deleteConfirm')}
            disabled={remove.isPending}
            // Not if this photo was closed in the meantime: another one may be open in its place.
            onConfirm={() => remove.mutate(undefined, { onSuccess: onClose })}
          />
        )}
      </div>
    </dialog>
  )
}
