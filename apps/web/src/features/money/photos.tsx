import { useMutation } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { ApiError, newId } from '../../api/client'
import { PHOTO_TYPES, preparePhoto, uploadPhoto } from '../../api/photos'
import { errorText, t } from '../../i18n/de'

interface Photo {
  /** Also the id of the receipt, so that a repeated upload adds nothing twice. */
  id: string
  name: string
  url: string
  prepared: Promise<Blob>
  status: 'waiting' | 'uploading' | 'done' | 'failed'
  progress: number
  /** Why it failed. */
  code?: string
}

/** Trying again cannot help with these. */
const FINAL = ['HEIC', 'UNSUPPORTED_IMAGE', 'PAYLOAD_TOO_LARGE', 'IMAGE_TOO_LARGE', 'NOT_FOUND', 'ENTRY_LOCKED']
const isFinal = ({ status, code }: Photo) => status === 'failed' && code !== undefined && FINAL.includes(code)
const codeOf = (error: unknown) => (error instanceof ApiError ? error.code : 'UNKNOWN')

export type Photos = ReturnType<typeof usePhotos>

/** Photos on their way from the device to an expense. */
export function usePhotos(hid: string, onUploaded?: () => Promise<unknown>) {
  const [photos, setPhotos] = useState<Photo[]>([])
  const request = useMutation({ mutationFn: uploadPhoto })
  const queue = useRef(Promise.resolve())
  const urls = useRef<string[]>([])
  useEffect(() => () => urls.current.forEach((url) => URL.revokeObjectURL(url)), [])

  const change = (id: string, changes: Partial<Photo>) =>
    setPhotos((all) => all.map((photo) => (photo.id === id ? { ...photo, ...changes } : photo)))
  const remove = (id: string) => setPhotos((all) => all.filter((photo) => photo.id !== id))

  const add = (files: File[]): Photo[] => {
    const added = files.map((file): Photo => {
      const url = URL.createObjectURL(file)
      urls.current.push(url)
      const id = newId()
      const prepared = preparePhoto(file)
      // Tells at once what cannot work, even before the expense is saved.
      prepared.catch((error: unknown) => change(id, { status: 'failed', code: codeOf(error) }))
      return { id, name: file.name, url, prepared, status: 'waiting', progress: 0 }
    })
    setPhotos((all) => [...all, ...added])
    return added
  }

  /**
   * One after the other, also across several calls: together they would share the little upstream of
   * a phone and run into the time limit of the server. Never rejects.
   */
  const upload = (entryId: string, list: Photo[] = photos): Promise<void> => {
    const open = list.filter((photo) => photo.status !== 'done' && !isFinal(photo))
    open.forEach(({ id }) => change(id, { status: 'waiting' }))
    queue.current = queue.current.then(async () => {
      for (const photo of open) await send(entryId, photo)
    })
    return queue.current
  }
  const send = async (entryId: string, { id, prepared }: Photo) => {
    try {
      const photo = await prepared
      change(id, { status: 'uploading', progress: 0 })
      await request.mutateAsync({ hid, entryId, id, photo, onProgress: (progress) => change(id, { progress }) })
      change(id, { status: 'done' })
      await onUploaded?.()
    } catch (error) {
      change(id, { status: 'failed', code: codeOf(error) })
    }
  }
  return { photos, add, remove, upload }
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

/** Preview, progress and problems of the photos that have been chosen. */
export function PhotoList({ photos: { photos, remove, upload }, entryId }: { photos: Photos; entryId?: string }) {
  if (photos.length === 0) return null
  return (
    <ul className="plates" aria-label={t('photos.title')}>
      {photos.map((photo) => (
        <li key={photo.id} className="photo-row">
          <Preview url={photo.url} name={photo.name} />
          <div role={photo.status === 'failed' ? 'alert' : undefined}>
            <strong>{photo.name}</strong>
            <PhotoStatus photo={photo} sending={entryId !== undefined} />
          </div>
          {entryId && photo.status === 'failed' && !isFinal(photo) && (
            <button
              type="button"
              className="button"
              aria-label={t('photos.retryNamed', { name: photo.name })}
              onClick={() => void upload(entryId, [photo])}
            >
              {t('photos.retry')}
            </button>
          )}
          {(photo.status === 'failed' || (photo.status === 'waiting' && !entryId)) && (
            <button
              type="button"
              className="button quiet"
              aria-label={t('photos.removeNamed', { name: photo.name })}
              onClick={() => remove(photo.id)}
            >
              {t('photos.remove')}
            </button>
          )}
        </li>
      ))}
    </ul>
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

function Preview({ url, name }: { url: string; name: string }) {
  const [readable, setReadable] = useState(true)
  if (!readable) return <span className="thumbnail" aria-hidden="true" />
  return <img className="thumbnail" src={url} alt={name} onError={() => setReadable(false)} />
}
