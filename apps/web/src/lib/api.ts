/**
 * API client for the Yvonne web application.
 * Handles authentication, CSRF headers, tenant resolution, and error handling.
 */

const BASE_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3000/api/v1';
export function getBaseUrl() { return BASE_URL; }
export const AUTH_URL =
  process.env.NEXT_PUBLIC_AUTH_URL || BASE_URL.replace(/\/api\/v1\/?$/, '/api');

function fetchWithAuth(
  input: RequestInfo,
  init: RequestInit = {},
): Promise<Response> {
  const token = typeof window !== 'undefined' ? 
    localStorage.getItem('yvonne_session') : 
    undefined;

  const headers = new Headers({
    'Content-Type': 'application/json',
    ...(token ? { 'Authorization': `Bearer ${token}` } : {}),
    ...(init.headers || {}),
  });

  // Add CSRF token for mutation endpoints
  const csrfToken = typeof window !== 'undefined' ? 
    localStorage.getItem('yvonne_csrf') : 
    undefined;
  if (csrfToken) {
    headers.set('x-csrf-token', csrfToken);
  }

  // Add business ID header for tenant selection
  const businessId = typeof window !== 'undefined' ? 
    localStorage.getItem('x-business-id') : 
    undefined;
  if (businessId) {
    headers.set('X-Business-Id', businessId);
  }

  return fetch(`${BASE_URL}${typeof input === 'string' ? '' : input}`, {
    ...init,
    headers,
    credentials: 'include', // send cookies (session)
  });
}

export interface ApiResponse<T = any> {
  data: T;
  meta?: {
    page?: number;
    pageSize?: number;
    total?: number;
  };
  error?: {
    message: string;
    code?: string;
  };
}

export async function apiGet<T>(path: string): Promise<ApiResponse<T>> {
  const res = await fetchWithAuth(path);
  const text = await res.text();
  
  if (!res.ok) {
    const err = JSON.parse(text).error || { message: res.statusText, code: `${res.status}` };
    throw new Error(err.message);
  }

  return JSON.parse(text) as ApiResponse<T>;
}

export async function apiPost<T, B = any>(path: string, body: B): Promise<ApiResponse<T>> {
  const res = await fetchWithAuth(path, {
    method: 'POST',
    body: JSON.stringify(body),
  });
  const text = await res.text();
  
  if (!res.ok) {
    const err = JSON.parse(text).error || { message: res.statusText, code: `${res.status}` };
    throw new Error(err.message);
  }

  return JSON.parse(text) as ApiResponse<T>;
}

export async function apiPut<T, B = any>(path: string, body: B): Promise<ApiResponse<T>> {
  const res = await fetchWithAuth(path, {
    method: 'PUT',
    body: JSON.stringify(body),
  });
  const text = await res.text();
  
  if (!res.ok) {
    const err = JSON.parse(text).error || { message: res.statusText, code: `${res.status}` };
    throw new Error(err.message);
  }

  return JSON.parse(text) as ApiResponse<T>;
}

export async function apiDelete(path: string): Promise<ApiResponse> {
  const res = await fetchWithAuth(path, { method: 'DELETE' });
  const text = await res.text();

  if (!res.ok) {
    const err = JSON.parse(text).error || { message: res.statusText, code: `${res.status}` };
    throw new Error(err.message);
  }

  return {} as ApiResponse;
}

export function setSession(token: string, csrf: string) {
  if (typeof window !== 'undefined') {
    localStorage.setItem('yvonne_session', token);
    localStorage.setItem('yvonne_csrf', csrf);
  }
}

function clearSession() {
  if (typeof window !== 'undefined') {
    localStorage.removeItem('yvonne_session');
    localStorage.removeItem('yvonne_csrf');
    localStorage.removeItem('x-business-id');
  }
}

export function setBusinessId(businessId: string) {
  if (typeof window !== 'undefined') {
    localStorage.setItem('x-business-id', businessId);
  }
}

export { clearSession };
