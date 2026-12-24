import { useId } from 'react'

type Props = {
  legend: string
  members: { id: string; name: string }[]
} & (
  | { multiple?: false; value: string | null; onChange: (id: string) => void }
  | { multiple: true; value: string[]; onChange: (ids: string[]) => void }
)

/** Chooses one member, or several with `multiple`. */
export function MemberPicker(props: Props) {
  const { legend, members } = props
  const group = useId()
  const isChosen = (id: string) => (props.multiple ? props.value.includes(id) : props.value === id)

  const toggle = (id: string) => {
    if (!props.multiple) return props.onChange(id)
    // Always in the order of the members, whatever the order of the clicks.
    props.onChange(members.map((m) => m.id).filter((other) => (other === id ? !isChosen(id) : isChosen(other))))
  }

  return (
    <fieldset className="picker">
      <legend>{legend}</legend>
      <div className="picker-options">
        {members.map(({ id, name }) => (
          <label key={id} className="picker-option">
            <input
              type={props.multiple ? 'checkbox' : 'radio'}
              name={group}
              checked={isChosen(id)}
              onChange={() => toggle(id)}
            />
            <span>{name}</span>
          </label>
        ))}
      </div>
    </fieldset>
  )
}
