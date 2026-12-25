import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import { ConfirmButton } from '../../components/ConfirmButton'
import { ErrorNotice } from '../../components/ErrorNotice'
import { TextField } from '../../components/Field'
import { Form } from '../../components/Form'
import { Icon } from '../../components/Icon'
import { Loaded } from '../../components/Loading'
import { Page } from '../../components/Page'
import { t } from '../../i18n/de'
import { useHousehold } from '../household/HouseholdLayout'
import type { FromShopping } from '../money/NewExpensePage'
import { joinNames } from './names'
import { useShopping, type ItemChanges, type ListItem } from './useShopping'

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
  const { query, items, failed, add, change, remove } = useShopping(hid)
  // Up here, so that nothing typed is lost when somebody else checks the item and it moves.
  const [editing, setEditing] = useState<Editing>()
  const closed = useRef<string>(undefined)
  useEffect(() => {
    // The focus returns to where the form was opened.
    if (!editing && closed.current) document.getElementById(editButton(closed.current))?.focus()
    closed.current = undefined
  }, [editing])

  const open = items.filter(({ checkedAt }) => !checkedAt)
  const checked = items.filter(({ checkedAt }) => checkedAt)
  const rows = (list: ListItem[]) =>
    list.map((item) => (
      <li key={item.id} className={item.checkedAt ? 'item done' : 'item'}>
        {editing?.item.id === item.id ? (
          <ItemForm
            editing={editing}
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
            onCheck={(checked) => change(item.id, { checked })}
            onEdit={() => setEditing({ item, name: item.name, quantity: item.quantity ?? '' })}
          />
        )}
      </li>
    ))

  return (
    <Page title={t('shopping.title')}>
      <Loaded query={query}>
        {() => (
          <>
            <AddForm onAdd={add} />
            <ErrorNotice
              error={failed?.error}
              texts={{ NOT_FOUND: t('shopping.gone') }}
              {...(failed?.names.length && { note: t('shopping.failed', { names: joinNames(failed.names) }) })}
            />
            {items.length === 0 ? (
              <div className="empty">
                <h2>{t('shopping.empty.title')}</h2>
                <p>{t('shopping.empty.lead')}</p>
              </div>
            ) : (
              <div className="sections">
                <section>
                  <h2 id="open">{t('shopping.open')}</h2>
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
                        onConfirm={() => remove(checked.map(({ id }) => id))}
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

/** Ready for the next item at once, without waiting for the server. */
function AddForm({ onAdd }: { onAdd: (name: string, quantity: string) => void }) {
  const [name, setName] = useState('')
  const [quantity, setQuantity] = useState('')
  const first = useRef<HTMLInputElement>(null)
  return (
    <Form
      onSubmit={() => {
        onAdd(name, quantity)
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
        <button type="submit" className="button primary" aria-label={t('shopping.add')}>
          <Icon name="add" />
        </button>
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
            focusNext(target)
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
  onEdit: (editing: Editing) => void
  onSave: (changes: ItemChanges) => void
  onRemove: () => void
}

function ItemForm({ editing, onEdit, onSave, onRemove }: ItemFormProps) {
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
        label={t('field.name')}
        value={name}
        onChange={(event) => onEdit({ ...editing, name: event.target.value })}
        autoFocus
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
            focusNext(currentTarget)
          }}
        >
          {t('shopping.remove')}
        </button>
      </div>
    </Form>
  )
}

/** Before an item leaves its list, moves the focus to the one that takes its place. */
function focusNext(control: HTMLElement): void {
  const row = control.closest('li')
  const neighbour = row?.nextElementSibling ?? row?.previousElementSibling
  const next = neighbour?.querySelector<HTMLElement>('input') ?? control.closest('main')?.querySelector('h1')
  next?.focus({ preventScroll: next.tagName === 'H1' })
}
