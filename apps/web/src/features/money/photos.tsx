import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useState, useSyncExternalStore } from 'react'
import { Link, useLocation } from 'react-router'
import { PHOTO_TYPES } from '../../api/photos'
import { errorText, t } from '../../i18n/de'
import { codeOf, isFinal, photoQueue, preparePhotos, type Photo, type QueuedPhoto, type Target } from './photoQueue'

/** Photos chosen for an expense that is not saved yet. */
export function usePhotoDrafts() {
  const [photos, setPhotos] = useState<Photo[]>([])
  const add = (files: File[]) => {
    const added = preparePhotos(files)
    setPhotos((all) => [...all, ...added])
    for (const { id, prepared } of added) {
      // Tells at once what cannot work, even before the expense is saved.
      prepared.catch((error: unknown) =>
        setPhotos((all) => all.map((photo) => (photo.id === id ? { ...photo, status: 'failed', code: codeOf(error) } : photo))),
      )
    }
  }
  const remove = (id: string) => setPhotos((all) => all.filter((photo) => photo.id !== id))
  return { photos, add, remove }
}

/** All photos on their way to the server. */
export function usePhotoQueue() {
  const queue = photoQueue(useQueryClient())
  return { queue, items: useSyncExternalStore(queue.subscribe, queue.items) }
}

/** Buttons for camera and gallery. */
export function PhotoPicker({ onPick }: { onPick: (files: File[]) => void }) {
  const input = (label: string, options: { capture?: 'environment'; multiple?: boolean }) => (
    <label className={options.capture ? 'button camera' : 'button'}>
      {label}
      <input
        type="file"
        className="visually-hidden"
        accept={PHOTO_TYPES}
        {...options}
        onChange={({ target }) => {
          onPick([...(target.files ?? [])])
          // The same photo can be chosen again.
          target.value = ''
        }}
      />
    </label>
  )
  return (
    <div className="actions">
      {input(t('photos.camera'), { capture: 'environment' })}
      {input(t('photos.gallery'), { multiple: true })}
    </div>
  )
}

interface ListProps {
  photos: Photo[]
  onRemove: (id: string) => void
  /** Only for photos that have been sent already. */
  onRetry?: (id: string) => void
}

/** Preview, progress and problems of the photos that have been chosen. */
export function PhotoList({ photos, onRemove, onRetry }: ListProps) {
  if (photos.length === 0) return null
  return (
    <ul className="plates" aria-label={t('photos.title')}>
      {photos.map((photo) => (
        <li key={photo.id} className="photo-row">
          <Preview file={photo.file} />
          <div role={photo.status === 'failed' ? 'alert' : undefined}>
            <strong>{photo.name}</strong>
            <PhotoStatus photo={photo} sending={onRetry !== undefined} />
          </div>
          <PhotoButtons photo={photo} onRemove={onRemove} {...(onRetry && { onRetry })} />
        </li>
      ))}
    </ul>
  )
}

function PhotoButtons({ photo, onRemove, onRetry }: { photo: Photo } & Pick<ListProps, 'onRemove' | 'onRetry'>) {
  const { id, name, status } = photo
  return (
    <>
      {onRetry && status === 'failed' && !isFinal(photo) && (
        <button type="button" className="button" aria-label={t('photos.retryNamed', { name })} onClick={() => onRetry(id)}>
          {t('photos.retry')}
        </button>
      )}
      {(status === 'failed' || (status === 'waiting' && !onRetry)) && (
        <button
          type="button"
          className="button quiet"
          aria-label={t('photos.removeNamed', { name })}
          onClick={() => onRemove(id)}
        >
          {t('photos.remove')}
        </button>
      )}
    </>
  )
}

function PhotoStatus({ photo: { status, progress, code, name }, sending }: { photo: Photo; sending: boolean }) {
  switch (status) {
    case 'waiting':
      return sending ? <p className="field-hint">{t('photos.waiting')}</p> : null
    case 'uploading':
      return <progress max={100} value={progress} aria-label={t('photos.uploading', { name })} />
    case 'done':
      return <p className="field-hint">{t('photos.done')}</p>
    case 'failed':
      return <p className="field-error">{photoError(code ?? 'UNKNOWN')}</p>
  }
}

function photoError(code: string): string {
  if (code === 'LIMIT_REACHED') return t('photos.full')
  if (code === 'PAYLOAD_TOO_LARGE') return t('photos.tooLarge')
  return errorText(code)
}

function Preview({ file }: { file: File }) {
  const [url, setUrl] = useState<string>()
  useEffect(() => {
    const created = URL.createObjectURL(file)
    setUrl(created)
    return () => URL.revokeObjectURL(created)
  }, [file])
  const [readable, setReadable] = useState(true)
  if (!url || !readable) return <span className="thumbnail" aria-hidden="true" />
  return <img className="thumbnail" src={url} alt={file.name} onError={() => setReadable(false)} />
}

const pageOf = ({ hid, entryId }: Target) => `/h/${hid}/money/entries/${entryId}`

/** On every other page, tells about the photos that are still on their way or did not arrive. */
export function PhotoNotice() {
  const { queue, items } = usePhotoQueue()
  const { pathname } = useLocation()
  // The page of the expense shows them itself.
  const elsewhere = items.filter((item) => pageOf(item) !== pathname)
  const failed = elsewhere.filter(({ status }) => status === 'failed')
  if (failed.length > 0) return <FailedPhotos photos={failed} queue={queue} />
  if (elsewhere.every(({ status }) => status === 'done')) return null
  return (
    <div role="status" className="notice">
      <p>{t('photos.running')}</p>
    </div>
  )
}

function FailedPhotos({ photos, queue }: { photos: QueuedPhoto[]; queue: ReturnType<typeof photoQueue> }) {
  return (
    <section className="notice error photo-notice" aria-labelledby="failed-photos">
      <div role="alert">
        <h2 id="failed-photos">{t(photos.length === 1 ? 'photos.lost.one' : 'photos.lost')}</h2>
      </div>
      <ul>
        {photos.map((photo) => (
          <li key={photo.id} className="photo-row">
            <div>
              <strong>{photo.name}</strong> <Link to={pageOf(photo)}>{t('photos.of', { title: photo.title })}</Link>
              <p>{photoError(photo.code ?? 'UNKNOWN')}</p>
            </div>
            <PhotoButtons photo={photo} onRemove={queue.remove} onRetry={queue.retry} />
          </li>
        ))}
      </ul>
    </section>
  )
}
