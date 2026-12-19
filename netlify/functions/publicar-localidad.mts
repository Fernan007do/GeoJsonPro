/**
 * POST /api/publicar-localidad → dispara el workflow «Publicar calles».
 * Variables de entorno secretas en Netlify: GITHUB_TOKEN_ACTIONS y
 * ADMIN_PASSWORD (opcional: GITHUB_REPO, "dueño/repo").
 */
import { manejar } from '../lib/publicar';

declare const Netlify: { env: { get(name: string): string | undefined } };

export default async (req: Request) =>
  manejar(req, {
    token: Netlify.env.get('GITHUB_TOKEN_ACTIONS'),
    password: Netlify.env.get('ADMIN_PASSWORD'),
    repo: Netlify.env.get('GITHUB_REPO'),
  });

export const config = { path: '/api/publicar-localidad' };
