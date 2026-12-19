import { useState } from 'preact/hooks';
import { computed } from '@preact/signals';
import { territoryColor } from '../geo/colors';
import { compareTerritory } from '../geo/ops';
import { areaLabel, zoomToSelection, zoomToTerritory } from '../map/actions';
import {
  deleteSelected,
  project,
  renameKey,
  selectedCutLines,
  selectedFeatures,
  selection,
  setProps,
  usedKeys,
} from '../state/store';
import { TERRITORY_KEY } from '../state/types';
import { SettingsPanel } from './SettingsPanel';
import { EditableInput } from './EditableInput';

type Tab = 'props' | 'territories' | 'settings';

export function Sidebar() {
  const [tab, setTab] = useState<Tab>('props');
  return (
    <aside class="sidebar">
      <nav class="tabs">
        <button class={tab === 'props' ? 'active' : ''} onClick={() => setTab('props')}>
          Propiedades{selection.value.length > 0 && <span class="badge">{selection.value.length}</span>}
        </button>
        <button class={tab === 'territories' ? 'active' : ''} onClick={() => setTab('territories')}>
          Territorios
        </button>
        <button class={tab === 'settings' ? 'active' : ''} onClick={() => setTab('settings')}>
          Ajustes
        </button>
      </nav>
      <div class="tab-body">
        {tab === 'props' && <PropertiesPanel />}
        {tab === 'territories' && <TerritoryList />}
        {tab === 'settings' && <SettingsPanel />}
      </div>
    </aside>
  );
}

// ---------------- Propiedades ----------------

const territoryValues = computed(() => {
  const set = new Set<string>();
  for (const f of project.value.features) {
    const v = (f.properties[TERRITORY_KEY] ?? '').trim();
    if (v) set.add(v);
  }
  return [...set].sort(compareTerritory);
});

function PropertiesPanel() {
  const fs = selectedFeatures.value;
  const cuts = selectedCutLines.value;

  if (fs.length === 0 && cuts.length === 0) {
    const p = project.value;
    return (
      <div class="empty">
        <p>
          <b>{p.features.length}</b> polígonos · <b>{p.cutLines.length}</b> líneas de corte
        </p>
        <p>Seleccioná un polígono para ver y editar sus propiedades.</p>
        <h4>Atajos</h4>
        <table class="shortcuts">
          <tbody>
            <tr><td><kbd>V</kbd></td><td>Seleccionar / editar</td></tr>
            <tr><td><kbd>M</kbd></td><td>Manzana (clic adentro)</td></tr>
            <tr><td><kbd>P</kbd></td><td>Polígono libre</td></tr>
            <tr><td><kbd>L</kbd></td><td>Línea de corte</td></tr>
            <tr><td><kbd>U</kbd></td><td>Unir seleccionados</td></tr>
            <tr><td><kbd>D</kbd></td><td>Descargar calles de lo que se ve</td></tr>
            <tr><td><kbd>C</kbd></td><td>Ver calles por fuente</td></tr>
            <tr><td><kbd>Supr</kbd></td><td>Borrar seleccionados</td></tr>
            <tr><td><kbd>Shift</kbd>+clic</td><td>Selección múltiple</td></tr>
            <tr><td><kbd>Shift</kbd>+arrastrar</td><td>Seleccionar con un cuadro</td></tr>
            <tr><td><kbd>Ctrl</kbd>+<kbd>A</kbd></td><td>Seleccionar todos</td></tr>
            <tr><td><kbd>Ctrl</kbd>+<kbd>Z</kbd> / <kbd>Y</kbd></td><td>Deshacer / rehacer</td></tr>
            <tr><td><kbd>Ctrl</kbd>+<kbd>S</kbd></td><td>Exportar</td></tr>
            <tr><td><kbd>Ctrl</kbd>+<kbd>K</kbd></td><td>Buscar dirección</td></tr>
            <tr><td><kbd>Esc</kbd></td><td>Cancelar / deseleccionar</td></tr>
          </tbody>
        </table>
      </div>
    );
  }

  if (fs.length === 0) {
    return (
      <div class="panel">
        <h3>{cuts.length === 1 ? 'Línea de corte' : `${cuts.length} líneas de corte`}</h3>
        <p class="muted">
          La herramienta Manzana la usa como si fuera una calle. No se exporta, salvo que lo elijas al exportar.
        </p>
        <button class="danger" onClick={deleteSelected}>
          Borrar
        </button>
      </div>
    );
  }

  const ids = fs.map((f) => f.id);
  // Unión de claves, en el orden en que aparecen.
  const keys: string[] = [];
  for (const f of fs) for (const k of Object.keys(f.properties)) if (!keys.includes(k)) keys.push(k);

  return (
    <div class="panel">
      <div class="panel-head">
        <h3>{fs.length === 1 ? 'Polígono' : `${fs.length} polígonos`}</h3>
        <span class="muted">{areaLabel(fs)}</span>
        <button class="link" onClick={zoomToSelection}>
          Ver
        </button>
      </div>
      {fs.length > 1 && <p class="muted small">Lo que escribas se aplica a todos los seleccionados.</p>}
      {cuts.length > 0 && <p class="muted small">(+ {cuts.length} línea(s) de corte seleccionadas)</p>}
      <table class="props">
        <tbody>
          {keys.map((k) => {
            const values = new Set(fs.map((f) => f.properties[k] ?? ''));
            const mixed = values.size > 1 || fs.some((f) => !(k in f.properties));
            return <PropRow key={k} ids={ids} k={k} value={mixed ? '' : [...values][0]} mixed={mixed} />;
          })}
        </tbody>
      </table>
      <AddProp ids={ids} existing={keys} />
      <datalist id="dl-keys">
        {usedKeys.value.map((k) => (
          <option key={k} value={k} />
        ))}
      </datalist>
      <datalist id="dl-territorios">
        {territoryValues.value.map((v) => (
          <option key={v} value={v} />
        ))}
      </datalist>
      <div class="panel-actions">
        <button class="danger" onClick={deleteSelected}>
          Borrar {fs.length > 1 ? `${fs.length} polígonos` : 'polígono'}
        </button>
      </div>
    </div>
  );
}

function PropRow({ ids, k, value, mixed }: { ids: string[]; k: string; value: string; mixed: boolean }) {
  return (
    <tr>
      <td class="key">
        <EditableInput
          value={k}
          list="dl-keys"
          title="Clave (editá para renombrar)"
          onCommit={(to) => {
            if (to.trim()) renameKey(ids, k, to.trim());
          }}
        />
      </td>
      <td class="val">
        <EditableInput
          value={value}
          placeholder={mixed ? '(varios valores)' : ''}
          list={k === TERRITORY_KEY ? 'dl-territorios' : undefined}
          onCommit={(v) => setProps(ids, { [k]: v })}
        />
      </td>
      <td>
        <button class="icon-btn" title={`Borrar la clave "${k}"`} onClick={() => setProps(ids, { [k]: null })}>
          ×
        </button>
      </td>
    </tr>
  );
}

function AddProp({ ids, existing }: { ids: string[]; existing: string[] }) {
  const [k, setK] = useState('');
  const [v, setV] = useState('');
  const add = () => {
    const key = k.trim();
    if (!key) return;
    setProps(ids, { [key]: v });
    setK('');
    setV('');
  };
  return (
    <div class="add-prop">
      <input
        value={k}
        list="dl-keys"
        placeholder="nueva clave"
        onInput={(e) => setK((e.currentTarget as HTMLInputElement).value)}
        onKeyDown={(e) => e.key === 'Enter' && add()}
      />
      <input
        value={v}
        placeholder="valor"
        onInput={(e) => setV((e.currentTarget as HTMLInputElement).value)}
        onKeyDown={(e) => e.key === 'Enter' && add()}
      />
      <button onClick={add} disabled={!k.trim()} title={existing.includes(k.trim()) ? 'Reemplaza el valor' : 'Agregar'}>
        +
      </button>
    </div>
  );
}

// ---------------- Territorios ----------------

const territoryStats = computed(() => {
  const m = new Map<string, number>();
  let none = 0;
  for (const f of project.value.features) {
    const v = (f.properties[TERRITORY_KEY] ?? '').trim();
    if (!v) none++;
    else m.set(v, (m.get(v) ?? 0) + 1);
  }
  return { list: [...m].sort((a, b) => compareTerritory(a[0], b[0])), none };
});

function TerritoryList() {
  const { list, none } = territoryStats.value;
  const selectNone = () => {
    selection.value = project.value.features.filter((f) => !(f.properties[TERRITORY_KEY] ?? '').trim()).map((f) => f.id);
  };
  if (list.length === 0 && none === 0) {
    return <p class="empty">Todavía no hay polígonos. Usá la herramienta Manzana (M) o Polígono (P).</p>;
  }
  return (
    <div class="panel">
      <p class="muted small">
        {list.length} territorios · clic para ver y seleccionar sus manzanas
      </p>
      <ul class="territories">
        {list.map(([t, n]) => (
          <li key={t}>
            <button onClick={() => zoomToTerritory(t)}>
              <span class="swatch" style={{ background: territoryColor(t) }} />
              <span class="t-name">Territorio {t}</span>
              <span class="count">{n}</span>
            </button>
          </li>
        ))}
        {none > 0 && (
          <li>
            <button onClick={selectNone}>
              <span class="swatch" style={{ background: territoryColor('') }} />
              <span class="t-name muted">Sin territorio</span>
              <span class="count">{none}</span>
            </button>
          </li>
        )}
      </ul>
    </div>
  );
}
