import { ApiError } from '../api/client'
import { errorText, t } from '../i18n/de'

interface Props {
  /** Shows nothing without an error, so it can always be rendered. */
  error: unknown
  /** Texts for codes that this page can explain better than the general text. */
  texts?: Record<string, string>
  /** A further sentence, for example about what is still shown. */
  note?: string
  onRetry?: () => void
}

export function ErrorNotice({ error, texts, note, onRetry }: Props) {
  if (!error) return null
  const code = error instanceof ApiError ? error.code : 'UNKNOWN'
  return (
    <div role="alert" className="notice error">
      <p>{texts?.[code] ?? errorText(code)}</p>
      {note && <p>{note}</p>}
      {onRetry && (
        <button type="button" className="button" onClick={onRetry}>
          {t('common.retry')}
        </button>
      )}
    </div>
  )
}
