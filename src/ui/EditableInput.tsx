import { useEffect, useState } from 'preact/hooks';

interface Props {
  value: string;
  /** Se llama al confirmar (Enter o al salir del campo), solo si cambió. */
  onCommit: (v: string) => void;
  placeholder?: string;
  list?: string;
  title?: string;
}

/**
 * Campo que se edita libremente y confirma al salir o con Enter
 * (así cada cambio es un solo paso de deshacer). Esc descarta.
 */
export function EditableInput({ value, onCommit, placeholder, list, title }: Props) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  return (
    <input
      value={v}
      placeholder={placeholder}
      list={list}
      title={title}
      onInput={(e) => setV(e.currentTarget.value)}
      onChange={(e) => {
        const nv = e.currentTarget.value;
        if (nv !== value) onCommit(nv);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur();
        if (e.key === 'Escape') {
          setV(value);
          e.currentTarget.value = value;
          e.currentTarget.blur();
        }
      }}
    />
  );
}
