import { describe, expect, test } from 'vitest';
import { manejar, mismaContrasena, nombreValido } from '../../netlify/lib/publicar';

const env = { token: 'TOKEN_DE_PRUEBA_123', password: 'secreta', repo: 'yo/repo' };

function pedido(body: unknown, method = 'POST') {
  return new Request('https://x/api/publicar-localidad', {
    method,
    ...(method === 'POST' ? { body: JSON.stringify(body) } : {}),
  });
}

/** fetch falso que registra el pedido a GitHub y responde lo indicado. */
function github(status: number, body?: unknown) {
  const llamadas: { url: string; init: RequestInit }[] = [];
  const f = (async (url: string, init: RequestInit) => {
    llamadas.push({ url, init });
    return new Response(body === undefined ? null : JSON.stringify(body), { status });
  }) as unknown as typeof fetch;
  return { f, llamadas };
}

describe('publicar-localidad', () => {
  test('contraseña: compara bien y rechaza vacías', async () => {
    expect(await mismaContrasena('secreta', 'secreta')).toBe(true);
    expect(await mismaContrasena('secretA', 'secreta')).toBe(false);
    expect(await mismaContrasena('', '')).toBe(false);
  });

  test('nombres', () => {
    expect(nombreValido('Villa Cura Brochero')).toBe(true);
    expect(nombreValido('Salsacate"; echo')).toBe(false);
    expect(nombreValido('x'.repeat(61))).toBe(false);
  });

  test('sin variables de entorno → 500 y no llama a GitHub', async () => {
    const g = github(204);
    const r = await manejar(pedido({ localidad: 'Salsacate', password: 'x' }), {}, g.f, 0);
    expect(r.status).toBe(500);
    expect(g.llamadas).toHaveLength(0);
  });

  test('contraseña incorrecta → 401 y no llama a GitHub', async () => {
    const g = github(204);
    const r = await manejar(pedido({ localidad: 'Salsacate', password: 'otra' }), env, g.f, 0);
    expect(r.status).toBe(401);
    expect(g.llamadas).toHaveLength(0);
  });

  test('nombre inválido → 400', async () => {
    const g = github(204);
    const r = await manejar(pedido({ localidad: 'Salsacate; rm -rf /', password: 'secreta' }), env, g.f, 0);
    expect(r.status).toBe(400);
    expect(g.llamadas).toHaveLength(0);
  });

  test('GET → 405', async () => {
    expect((await manejar(pedido(null, 'GET'), env, github(204).f, 0)).status).toBe(405);
  });

  test('dispara el workflow con el token y devuelve el enlace al run', async () => {
    const g = github(200, { workflow_run_id: 1, html_url: 'https://github.com/yo/repo/actions/runs/1' });
    const r = await manejar(pedido({ localidad: '  Salsacate ', password: 'secreta' }), env, g.f, 0);
    expect(r.status).toBe(202);
    expect(await r.json()).toMatchObject({ ok: true, runUrl: 'https://github.com/yo/repo/actions/runs/1', exacto: true, provincia: 'Córdoba' });
    expect(g.llamadas[0].url).toBe('https://api.github.com/repos/yo/repo/actions/workflows/calles.yml/dispatches');
    expect((g.llamadas[0].init.headers as Record<string, string>).Authorization).toBe('Bearer TOKEN_DE_PRUEBA_123');
    expect(JSON.parse(String(g.llamadas[0].init.body))).toMatchObject({
      ref: 'main',
      inputs: { modo: 'localidad', localidad: 'Salsacate', provincia: 'Córdoba' },
    });
  });

  test('si GitHub no informa el run (204), enlaza a la lista de runs', async () => {
    const r = await manejar(pedido({ localidad: 'Salsacate', password: 'secreta' }), env, github(204).f, 0);
    expect(await r.json()).toMatchObject({ runUrl: 'https://github.com/yo/repo/actions/workflows/calles.yml', exacto: false });
  });

  test('token sin permiso → mensaje entendible, sin filtrar el token', async () => {
    const r = await manejar(pedido({ localidad: 'Salsacate', password: 'secreta' }), env, github(403).f, 0);
    const body = await r.json();
    expect(r.status).toBe(502);
    expect(body.error).toMatch(/permiso de Actions/);
    expect(JSON.stringify(body)).not.toContain('TOKEN_DE_PRUEBA_123');
  });
});
