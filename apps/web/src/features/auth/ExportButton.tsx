import { useMutation } from '@tanstack/react-query'
import { call, client } from '../../api/client'
import { ErrorNotice } from '../../components/ErrorNotice'
import { Notice } from '../../components/Notice'
import { t } from '../../i18n/de'

/** Saves everything about the own person as a file. Not a plain link, which could not explain an error. */
export function ExportButton() {
  const load = useMutation({
    mutationFn: () => call(client.GET('/api/v1/me/export', { parseAs: 'blob' })),
    meta: { affects: [] },
    onSuccess: (file) => save(file as Blob, `mitenand-export-${new Date().toISOString().slice(0, 10)}.json`),
  })
  return (
    <>
      <ErrorNotice error={load.error} texts={{ TOO_MANY_REQUESTS: t('export.tooMany') }} />
      {load.isSuccess && <Notice>{t('export.done')}</Notice>}
      <button type="button" className="button" disabled={load.isPending} onClick={() => load.mutate()}>
        {t('export.submit')}
      </button>
    </>
  )
}

function save(file: Blob, name: string): void {
  const url = URL.createObjectURL(file)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  // Some browsers start reading the file a little later.
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}
