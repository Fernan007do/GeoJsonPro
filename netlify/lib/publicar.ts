/**
 * Lógica de /api/publicar-localidad (sin dependencias de Netlify, para poder
 * probarla): valida la contraseña y el nombre, y dispara el workflow
 * «Publicar calles» de GitHub Actions.
 *
 * Los secretos (token de GitHub y contraseña) llegan por variables de entorno
 * de Netlify; nunca están en el código ni en el navegador.
 */

export const WORKFLOW = 'calles.yml';
export const REPO_POR_DEFECTO = 'Fernan007do/GeoJsonPro';
const MAX_BODY = 2000;

export interface Entorno {
  /** Fine-grained token con permiso solo de Actions (read and write) sobre el repo. */
  token?: string;
  /** Contraseña de administrador. */
  password?: string;
  /** "dueño/repo" (opcional). */
  repo?: string;
}

/** Letras (con tildes), espacios y guiones; hasta 60 caracteres. */
export function nombreValido(s: string): boolean {
  const t = s.trim();
  return t.length > 0 && t.length <= 60 && /^[\p{L}][\p{L} -]*$/u.test(t);
}

async function sha256(s: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
}

/**
 * Compara dos contraseñas en tiempo constante: se comparan sus hashes (mismo
 * largo siempre) recorriendo todos los bytes, sin cortar en la primera
 * diferencia.
 */
export async function mismaContrasena(dada: string, esperada: string): Promise<boolean> {
  const [a, b] = await Promise.all([sha256(dada), sha256(esperada)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0 && esperada.length > 0;
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });

const error = (status: number, mensaje: string) => json(status, { ok: false, error: mensaje });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Dispara el workflow. Devuelve el enlace al run (o a la lista de runs si GitHub no lo informa). */
export async function dispararWorkflow(
  env: Required<Pick<Entorno, 'token'>> & { repo: string },
  localidad: string,
  provincia: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ runUrl: string; exacto: boolean } | { error: string; status: number }> {
  const url = `https://api.github.com/repos/${env.repo}/actions/workflows/${WORKFLOW}/dispatches`;
  const pedir = (detalles: boolean) =>
    fetchImpl(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'GeoJsonPro-publicar-localidad',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        ref: 'main',
        inputs: { modo: 'localidad', localidad, provincia },
        // Pide a GitHub el id y el enlace del run creado.
        ...(detalles ? { return_run_details: true } : {}),
      }),
    });

  let res = await pedir(true);
  if (res.status === 422) {
    const txt = await res.clone().text();
    if (/return_run_details/i.test(txt)) res = await pedir(false);
  }
  const lista = `https://github.com/${env.repo}/actions/workflows/${WORKFLOW}`;
  if (res.status === 200) {
    const data = (await res.json().catch(() => ({}))) as { html_url?: string };
    return data.html_url ? { runUrl: data.html_url, exacto: true } : { runUrl: lista, exacto: false };
  }
  if (res.status === 204) return { runUrl: lista, exacto: false };
  if (res.status === 401) return { status: 502, error: 'El token de GitHub no es válido o venció. Hay que crear uno nuevo y cargarlo en Netlify.' };
  if (res.status === 403 || res.status === 404)
    return {
      status: 502,
      error: 'GitHub no dejó disparar el workflow: el token no tiene permiso de Actions (lectura y escritura) sobre el repo, o el workflow «Publicar calles» no está en main.',
    };
  const detalle = await res.text().catch(() => '');
  return { status: 502, error: `GitHub respondió con error ${res.status}. ${detalle.slice(0, 200)}` };
}

/** Atiende POST /api/publicar-localidad con { localidad, provincia?, password }. */
export async function manejar(req: Request, env: Entorno, fetchImpl: typeof fetch = fetch, esperaFallo = 1000): Promise<Response> {
  if (req.method !== 'POST') return error(405, 'Usá POST.');
  if (!env.token || !env.password)
    return error(500, 'La función no está configurada: faltan GITHUB_TOKEN_ACTIONS o ADMIN_PASSWORD en las variables de Netlify.');

  const texto = await req.text();
  if (texto.length > MAX_BODY) return error(413, 'Pedido demasiado grande.');
  let body: { localidad?: unknown; provincia?: unknown; password?: unknown };
  try {
    body = JSON.parse(texto);
  } catch {
    return error(400, 'Pedido inválido.');
  }

  const password = typeof body.password === 'string' ? body.password : '';
  if (!(await mismaContrasena(password, env.password))) {
    await sleep(esperaFallo); // frena a quien pruebe contraseñas a lo bruto
    return error(401, 'Contraseña incorrecta.');
  }

  const localidad = typeof body.localidad === 'string' ? body.localidad.trim().replace(/\s+/g, ' ') : '';
  const provincia = typeof body.provincia === 'string' && body.provincia.trim() ? body.provincia.trim().replace(/\s+/g, ' ') : 'Córdoba';
  if (!nombreValido(localidad))
    return error(400, 'El nombre de la localidad solo puede tener letras, espacios y guiones (hasta 60 caracteres).');
  if (!nombreValido(provincia)) return error(400, 'La provincia solo puede tener letras, espacios y guiones.');

  const r = await dispararWorkflow({ token: env.token, repo: env.repo || REPO_POR_DEFECTO }, localidad, provincia, fetchImpl);
  if ('error' in r) return error(r.status, r.error);
  return json(202, { ok: true, localidad, provincia, runUrl: r.runUrl, exacto: r.exacto });
}
