import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { Link } from 'react-router'
import { ConfirmButton } from '../../components/ConfirmButton'
import { TextField } from '../../components/Field'
import { Form } from '../../components/Form'
import { Icon } from '../../components/Icon'
import { Loaded } from '../../components/Loading'
import { Page } from '../../components/Page'
import { errorText, t } from '../../i18n/de'
import { useHousehold } from '../household/HouseholdLayout'
import type { FromShopping } from '../money/NewExpensePage'
import { focusNext } from './focusNext'
import { TOO_OLD } from './outbox'
import { useRepeatedTap } from './useRepeatedTap'
import { useShopping, type Failed, type ItemChanges, type ListItem } from './useShopping'

const NAME = { required: true, maxLength: 100, pattern: '.*\\S.*', autoComplete: 'off' }
const QUANTITY = { maxLength: 40, autoComplete: 'off' }

/** The item whose form is open, and what has been typed there. */
interface Editing {
  item: ListItem
  name: string
  quantity: string
}

export function ShoppingPage() {
  const { id: hid } = useHousehold()
  const { query, items, failed, waiting, isOffline, add, change, remove } = useShopping(hid)
  // Up here, so that nothing typed is lost when somebody else checks the item and it moves.
  const [editing, setEditing] = useState<Editing>()
  const closed = useRef<string>(undefined)
  useEffect(() => {
    // The focus returns to where the form was opened.
    if (!editing && closed.current) document.getElementById(editButton(closed.current))?.focus()
    closed.current = undefined
  }, [editing])

  // Somebody else has removed the item whose form is open.
  const [vanished, setVanished] = useState<string>()
  const isGone = editing !== undefined && query.data !== undefined && !items.some(({ id }) => id === editing.item.id)
  useEffect(() => {
    if (!isGone) return
    setVanished(editing!.item.name)
    setEditing(undefined)
  }, [isGone])
  const vanishedNotice = useRef<HTMLDivElement>(null)
  /** Which control of the form has the focus when it opens, or had it when it closed; -1 for none. */
  const focused = useRef(-1)
  useEffect(() => {
    // Whoever is typing somewhere else must not be interrupted.
    if (vanished && focused.current >= 0) vanishedNotice.current?.focus({ preventScroll: true })
  }, [vanished])

  const title = () => document.querySelector('h1')?.focus({ preventScroll: true })
  const openHeading = useRef<HTMLHeadingElement>(null)
  const taps = useRepeatedTap()
  const open = items.filter(({ checkedAt }) => !checkedAt)
  const checked = items.filter(({ checkedAt }) => checkedAt)
  const rows = (list: ListItem[]) =>
    list.map((item) => (
      <li key={item.id} className={item.checkedAt ? 'item done' : 'item'}>
        {editing?.item.id === item.id ? (
          <ItemForm
            editing={editing}
            focused={focused}
            onEdit={setEditing}
            onSave={(changes) => {
              if (Object.keys(changes).length > 0) change(item.id, changes)
              closed.current = item.id
              setEditing(undefined)
            }}
            onRemove={() => {
              remove([item.id])
              setEditing(undefined)
            }}
          />
        ) : (
          <ItemRow
            item={item}
            onCheck={(checked) => {
              taps.remember()
              change(item.id, { checked })
            }}
            onEdit={() => {
              setVanished(undefined)
              focused.current = 0
              setEditing({ item, name: item.name, quantity: item.quantity ?? '' })
            }}
          />
        )}
      </li>
    ))

  return (
    <Page title={t('shopping.title')}>
      <Loaded query={query} quiet>
        {() => (
          <>
            <AddForm onAdd={add} refused={failed?.ids ?? []} />
            {/* Always there, so that screen readers notice the change. */}
            <p role="status" className="offline">
              {connectionText(waiting, isOffline)}
            </p>
            {(failed || vanished) && (
              <Messages>
                {failed && <FailedNotice failed={failed} onDone={title} />}
                {vanished && (
                  <VanishedNotice
                    ref={vanishedNotice}
                    name={vanished}
                    onClose={() => {
                      setVanished(undefined)
                      title()
                    }}
                  />
                )}
              </Messages>
            )}
            {items.length === 0 ? (
              <div className="empty">
                <h2>{t('shopping.empty.title')}</h2>
                <p>{t('shopping.empty.lead')}</p>
              </div>
            ) : (
              <div className="sections" {...taps.handlers}>
                <section>
                  <h2 id="open" ref={openHeading} tabIndex={-1}>{t('shopping.open')}</h2>
                  {open.length === 0 ? (
                    <p>{t('shopping.allChecked')}</p>
                  ) : (
                    <ul className="plates" aria-labelledby="open">
                      {rows(open)}
                    </ul>
                  )}
                </section>
                {checked.length > 0 && (
                  <section>
                    <h2 id="basket">{t('shopping.basket')}</h2>
                    <ul className="plates" aria-labelledby="basket">
                      {rows(checked)}
                    </ul>
                    <div className="actions">
                      <Link
                        to={`/h/${hid}/money/new`}
                        state={{ shopping: { ids: checked.map(({ id }) => id) } } satisfies FromShopping}
                        className="button primary"
                      >
                        {t('expense.new')}
                      </Link>
                      <ConfirmButton
                        label={t('shopping.removeChecked')}
                        confirmLabel={t('shopping.removeConfirm')}
                        onConfirm={() => {
                          remove(checked.map(({ id }) => id))
                          // The button leaves together with the items.
                          if (open.length > 0) openHeading.current?.focus()
                          else title()
                        }}
                      />
                    </div>
                  </section>
                )}
              </div>
            )}
          </>
        )}
      </Loaded>
    </Page>
  )
}

function connectionText(waiting: number, isOffline: boolean): string {
  if (waiting === 0) return isOffline ? t('shopping.offline') : ''
  return waiting === 1 ? t('shopping.waiting.one') : t('shopping.waiting', { count: String(waiting) })
}

/** Stay in view, because what they are about may be far down in the list. */
function Messages({ children }: { children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null)
  // Keeps the control with the focus below them, like FormEnd does at the other end.
  useEffect(() => {
    const { style } = document.documentElement
    const observer = new ResizeObserver(() => {
      style.setProperty('--messages', `${box.current?.offsetHeight ?? 0}px`)
    })
    observer.observe(box.current!)
    return () => {
      observer.disconnect()
      style.removeProperty('--messages')
    }
  }, [])
  return (
    <div ref={box} className="messages">
      {children}
    </div>
  )
}

/** Says what did not get through. */
function FailedNotice({ failed: { reasons, retry, dismiss }, onDone }: { failed: Failed; onDone: () => void }) {
  const textOf = (code: string) => (code === TOO_OLD ? t('shopping.tooOld') : errorText(code))
  const button = (label: string, action: () => void) => (
    <button
      type="button"
      className="button"
      onClick={() => {
        action()
        // The button is gone afterwards.
        onDone()
      }}
    >
      {label}
    </button>
  )
  return (
    <div role="alert" className="notice error">
      {reasons.map(({ code, names }) => (
        <div key={code}>
          <p>{textOf(code)}</p>
          {/* All of them: what could not be added is written nowhere else. */}
          {names.length > 0 && <p>{t('shopping.failed', { names: names.join(', ') })}</p>}
        </div>
      ))}
      <div className="actions">
        {retry && button(t('common.retry'), retry)}
        {button(t(retry ? 'shopping.dismiss' : 'common.close'), dismiss)}
      </div>
    </div>
  )
}

interface VanishedProps {
  ref: RefObject<HTMLDivElement | null>
  name: string
  onClose: () => void
}

/** Takes the focus if it was in the form that is no longer there. */
function VanishedNotice({ ref, name, onClose }: VanishedProps) {
  return (
    <div ref={ref} role="status" tabIndex={-1} className="notice">
      <p>{t('shopping.vanished', { name })}</p>
      <button type="button" className="button" onClick={onClose}>
        {t('common.close')}
      </button>
    </div>
  )
}

/** The second click of a double click comes when the fields are already empty again. */
const DOUBLE_CLICK_MS = 500

interface AddFormProps {
  /** Returns the id of the new item. */
  onAdd: (name: string, quantity: string) => string
  /** The ids of those that could not be added. */
  refused: string[]
}

/** Ready for the next item at once, without waiting for the server. */
function AddForm({ onAdd, refused }: AddFormProps) {
  const [name, setName] = useState('')
  const [quantity, setQuantity] = useState('')
  const [added, setAdded] = useState<{ id: string; name: string }>()
  const addedAt = useRef(0)
  const isRefused = added !== undefined && refused.includes(added.id)
  useEffect(() => {
    // For good: it is not true again once the refusal has been dismissed.
    if (isRefused) setAdded(undefined)
  }, [isRefused])
  const first = useRef<HTMLInputElement>(null)
  return (
    <Form
      onSubmit={() => {
        setAdded({ id: onAdd(name, quantity), name: name.trim() })
        addedAt.current = Date.now()
        setName('')
        setQuantity('')
        first.current?.focus()
      }}
    >
      <div className="shopping-add">
        <TextField
          ref={first}
          label={t('shopping.name')}
          value={name}
          onChange={(event) => setName(event.target.value)}
          {...NAME}
        />
        <TextField
          label={t('shopping.quantity')}
          value={quantity}
          onChange={(event) => setQuantity(event.target.value)}
          {...QUANTITY}
        />
        <button
          type="submit"
          className="button primary"
          aria-label={t('shopping.add')}
          onClick={(event) => {
            if (name === '' && Date.now() - addedAt.current < DOUBLE_CLICK_MS) event.preventDefault()
          }}
        >
          <Icon name="add" />
        </button>
        {/* The new item may be out of view, at the end of a long list. */}
        <p role="status">
          {added && !isRefused && (
            // A new element for each, so that the same name is read out twice as well.
            <span key={added.id}>{t('shopping.added', { name: added.name })}</span>
          )}
        </p>
      </div>
    </Form>
  )
}

const editButton = (id: string) => `edit-${id}`

interface RowProps {
  item: ListItem
  onCheck: (checked: boolean) => void
  onEdit: () => void
}

function ItemRow({ item: { id, name, quantity, checkedAt }, onCheck, onEdit }: RowProps) {
  return (
    <>
      <label className="check">
        <input
          type="checkbox"
          checked={checkedAt !== null}
          onChange={({ target }) => {
            onCheck(target.checked)
            focusNext(target.closest('li'))
          }}
        />
        <span>
          <span className="name">{name}</span> {quantity && <span className="quantity">{quantity}</span>}
        </span>
      </label>
      <button
        type="button"
        id={editButton(id)}
        className="button quiet"
        aria-label={t('shopping.edit', { name })}
        onClick={onEdit}
      >
        <Icon name="edit" />
      </button>
    </>
  )
}

interface ItemFormProps {
  editing: Editing
  /** The form also closes and opens when somebody else checks the item and it moves to the other list. */
  focused: RefObject<number>
  onEdit: (editing: Editing) => void
  onSave: (changes: ItemChanges) => void
  onRemove: () => void
}

function ItemForm({ editing, focused, onEdit, onSave, onRemove }: ItemFormProps) {
  const first = useRef<HTMLInputElement>(null)
  // The clean-up of a layout effect runs while the form is still in the document.
  useLayoutEffect(() => {
    const { elements } = first.current!.form!
    const control = elements[focused.current]
    if (control instanceof HTMLElement) control.focus()
    return () => {
      focused.current = [...elements].indexOf(document.activeElement!)
    }
  }, [focused])
  const { item, name, quantity } = editing
  const save = () => {
    const changes: ItemChanges = {}
    // Only what was edited here: somebody else may have changed the other field.
    if (name.trim() !== item.name) changes.name = name.trim()
    if (quantity.trim() !== (item.quantity ?? '')) changes.quantity = quantity.trim() || null
    onSave(changes)
  }
  return (
    <Form onSubmit={save}>
      <TextField
        ref={first}
        label={t('field.name')}
        value={name}
        onChange={(event) => onEdit({ ...editing, name: event.target.value })}
        {...NAME}
      />
      <TextField
        label={t('shopping.quantity')}
        value={quantity}
        onChange={(event) => onEdit({ ...editing, quantity: event.target.value })}
        {...QUANTITY}
      />
      <div className="actions">
        <button type="submit" className="button primary">
          {t('common.save')}
        </button>
        <button type="button" className="button" onClick={() => onSave({})}>
          {t('common.cancel')}
        </button>
        <button
          type="button"
          className="button quiet"
          aria-label={t('shopping.removeNamed', { name: item.name })}
          onClick={({ currentTarget }) => {
            onRemove()
            focusNext(currentTarget.closest('li'))
          }}
        >
          {t('shopping.remove')}
        </button>
      </div>
    </Form>
  )
}
