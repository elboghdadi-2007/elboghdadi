/**
 * Netlify Edge Function — inject-env.js
 *
 * Runs on every request to index.html.
 * It reads SUPABASE_URL and SUPABASE_ANON_KEY from Netlify's
 * environment (set in Site Settings → Environment Variables),
 * then injects them into the HTML as window.__ENV before the
 * browser executes app.js.
 *
 * ✅ Keys NEVER appear in your source code or git repo.
 * ✅ Keys are still visible in the browser (anon key is public-safe),
 *    but are not hardcoded in files you commit.
 */

export default async function handler(request, context) {
  const response = await context.next();

  // Only process HTML responses
  const contentType = response.headers.get('content-type') || '';
  if (!contentType.includes('text/html')) return response;

  const supabaseUrl     = Deno.env.get('SUPABASE_URL')      || '';
  const supabaseAnonKey = Deno.env.get('SUPABASE_ANON_KEY') || '';

  if (!supabaseUrl || !supabaseAnonKey) {
    console.error('[inject-env] Missing SUPABASE_URL or SUPABASE_ANON_KEY env vars');
  }

  // Replace the placeholder script injected in index.html
  const html = await response.text();
  const injected = html.replace(
    '<script id="__env_script">window.__ENV = {};</script>',
    `<script id="__env_script">window.__ENV = ${JSON.stringify({
      SUPABASE_URL:      supabaseUrl,
      SUPABASE_ANON_KEY: supabaseAnonKey,
    })};</script>`
  );

  return new Response(injected, {
    status:  response.status,
    headers: response.headers,
  });
}

export const config = {
  path: ['/', '/index.html'],
};
