import { useState } from 'preact/hooks';
import { loadZones, zones } from '../streets/zones';

type Estado =
  | { tipo: 'listo' }
  | { tipo: 'enviando' }
  | { tipo: 'publicando'; localidad: string; runUrl: string; exacto: boolean }
  | { tipo: 'error'; mensaje: string };

const normalizar = (s: string) =>
  s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();

/** ¿Alguna zona publicada incluye esta localidad? */
function zonaCon(localidad: string) {
  const n = normalizar(localidad);
  return zones.value.find((z) => z.tipo === 'publicada' && z.nombre.split(' + ').some((x) => normalizar(x) === n));
}

/**
 * Ajustes → «Publicar una localidad nueva» (para administradores): dispara el
 * workflow que baja las calles de la localidad y las publica con la app.
 * La contraseña no se guarda: se manda una vez y se descarta.
 */
export function PublishLocality() {
  const [localidad, setLocalidad] = useState('');
  const [provincia, setProvincia] = useState('Córdoba');
  const [password, setPassword] = useState('');
  const [estado, setEstado] = useState<Estado>({ tipo: 'listo' });
  const [chequeo, setChequeo] = useState<string | null>(null);

  const publicar = async (e: Event) => {
    e.preventDefault();
    setEstado({ tipo: 'enviando' });
    setChequeo(null);
    try {
      const res = await fetch('/api/publicar-localidad', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ localidad, provincia, password }),
      });
      const data = (await res.json().catch(() => null)) as
        | { ok: true; localidad: string; runUrl: string; exacto: boolean }
        | { ok: false; error: string }
        | null;
      if (!data) throw new Error(res.status === 404 ? 'La función de publicar no está disponible (¿la app corre fuera de Netlify?).' : `Error ${res.status}.`);
      if (!data.ok) throw new Error(data.error);
      setPassword('');
      setEstado({ tipo: 'publicando', localidad: data.localidad, runUrl: data.runUrl, exacto: data.exacto });
    } catch (err) {
      setEstado({ tipo: 'error', mensaje: (err as Error).message || 'No se pudo conectar.' });
    }
  };

  const verSiYaEsta = async (nombre: string) => {
    setChequeo('Revisando…');
    await loadZones();
    const z = zonaCon(nombre);
    setChequeo(
      z
        ? `Listo: ${nombre} ya está publicada (zona ${z.nombre}). Sus manzanas salen al instante.`
        : `Todavía no aparece. El workflow tarda unos 2 minutos y después Netlify tarda 1 o 2 minutos más en publicar. Si el run terminó en error, el motivo está en GitHub.`,
    );
  };

  return (
    <details class="publish-locality">
      <summary>Publicar una localidad nueva</summary>
      <small>
        Baja las calles de la localidad (OpenStreetMap + Overture) y las publica con la app para todos. Hace falta la
        contraseña de administrador. Para usar calles solo en tu navegador alcanza con «Descargar calles» (D).
      </small>
      <form onSubmit={publicar}>
        <label class="field">
          Localidad
          <input
            value={localidad}
            maxLength={60}
            placeholder="Ej.: Salsacate"
            required
            onInput={(e) => setLocalidad((e.currentTarget as HTMLInputElement).value)}
          />
        </label>
        <label class="field">
          Provincia
          <input value={provincia} maxLength={60} onInput={(e) => setProvincia((e.currentTarget as HTMLInputElement).value)} />
        </label>
        <label class="field">
          Contraseña
          <input
            type="password"
            autocomplete="off"
            value={password}
            required
            onInput={(e) => setPassword((e.currentTarget as HTMLInputElement).value)}
          />
        </label>
        <button class="primary" type="submit" disabled={estado.tipo === 'enviando' || !localidad.trim() || !password}>
          {estado.tipo === 'enviando' ? 'Enviando…' : 'Publicar'}
        </button>
      </form>

      {estado.tipo === 'error' && <p class="publish-msg error">{estado.mensaje}</p>}
      {estado.tipo === 'publicando' && (
        <div class="publish-msg">
          <p>
            Publicando {estado.localidad}… tarda unos 2 minutos.{' '}
            <a href={estado.runUrl} target="_blank" rel="noopener noreferrer">
              {estado.exacto ? 'Ver el avance en GitHub' : 'Ver los runs en GitHub'}
            </a>
          </p>
          <button type="button" onClick={() => verSiYaEsta(estado.localidad)}>
            Ver si ya está
          </button>
          {chequeo && <p>{chequeo}</p>}
        </div>
      )}
    </details>
  );
}
