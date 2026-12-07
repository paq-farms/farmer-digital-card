// HTTP client. Session lives in an HttpOnly cookie; every request carries the CSRF header.
export class ApiError extends Error {
  constructor(status, message, details) { super(message); this.status = status; this.details = details; }
}
export class NetworkError extends Error {}

let onUnauthorized = () => {};
export const setUnauthorizedHandler = (fn) => { onUnauthorized = fn; };

export async function api(method, url, body, { form } = {}) {
  const headers = { 'X-Requested-With': 'mdp', Accept: 'application/json' };
  let payload;
  if (form) payload = form;
  else if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  let res;
  try {
    res = await fetch(url, { method, headers, body: payload, credentials: 'same-origin' });
  } catch {
    throw new NetworkError('No connection to the server');
  }
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { error: text }; }
  if (res.status === 401 && !url.startsWith('/api/auth/login')) { onUnauthorized(); }
  if (!res.ok) throw new ApiError(res.status, data?.error || `Request failed (${res.status})`, data?.details);
  return data;
}
export const GET = (url, params) => api('GET', params ? `${url}?${qs(params)}` : url);
export const POST = (url, body) => api('POST', url, body);
export const PATCH = (url, body) => api('PATCH', url, body);
export const PUT = (url, body) => api('PUT', url, body);
export const UPLOAD = (url, form) => api('POST', url, undefined, { form });

export function qs(params) {
  const u = new URLSearchParams();
  for (const [k, v] of Object.entries(params || {})) if (v !== undefined && v !== null && v !== '') u.set(k, v);
  return u.toString();
}

/** Download a file produced by the API (PDF/XLSX/CSV/JSON) with error reporting. */
export async function download(url, params) {
  const full = params ? `${url}?${qs(params)}` : url;
  let res;
  try { res = await fetch(full, { credentials: 'same-origin', headers: { 'X-Requested-With': 'mdp' } }); } catch { throw new NetworkError('No connection to the server'); }
  if (!res.ok) {
    let msg = `Download failed (${res.status})`;
    try { msg = (await res.json()).error || msg; } catch { /* not json */ }
    throw new ApiError(res.status, msg);
  }
  const blob = await res.blob();
  const cd = res.headers.get('content-disposition') || '';
  const name = (cd.match(/filename="([^"]+)"/) || [])[1] || 'download';
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  return name;
}
