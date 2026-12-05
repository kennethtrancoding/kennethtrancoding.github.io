// Talks to your personal sync server (sync-server/, a Cloudflare Worker on your
// own account). The server address + access token live in this device's
// localStorage, separate from your academic data (so they're never exported).
// Your Aeries password is sent once to your server and is not stored here.
import { app, render, ingestCapture } from './state.js';

const KEY = 'ai.sync.v1';
const AUTO_AFTER_MS = 10 * 60 * 1000;

export function syncConfig() {
  try { return JSON.parse(localStorage.getItem(KEY)) ?? null; } catch { return null; }
}

export function setSyncConfig(cfg) {
  if (cfg) localStorage.setItem(KEY, JSON.stringify(cfg)); else localStorage.removeItem(KEY);
}

export const syncReady = () => { const c = syncConfig(); return !!(c?.url && c?.token); };

async function call(method, path, body) {
  const c = syncConfig();
  if (!c?.url || !c?.token) throw new Error('Set up the sync server first (More → Data & Settings).');
  let res;
  try {
    res = await fetch(`${c.url.replace(/\/+$/, '')}${path}`, {
      method,
      headers: { Authorization: `Bearer ${c.token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new Error(navigator.onLine === false ? 'You are offline.' : 'Could not reach the sync server. Check its address.');
  }
  let data = null;
  try { data = await res.json(); } catch { /* non-JSON */ }
  if (!res.ok) throw new Error(data?.error ?? `The sync server returned ${res.status}.`);
  return data;
}

export const serverStatus = () => call('GET', '/status');
export const saveLogin = (portalBase, username, password) => call('PUT', '/credentials', { portalBase, username, password });
export const forgetLogin = () => call('DELETE', '/credentials');

export async function syncNow() {
  if (app.ui.sync?.state === 'syncing') return null;
  app.ui.sync = { state: 'syncing' };
  render();
  try {
    const capture = await call('POST', '/sync');
    const r = ingestCapture(capture);
    app.ui.sync = { state: 'ok', at: Date.now(), ...r };
    render();
    return r;
  } catch (e) {
    app.ui.sync = { state: 'error', error: e.message, at: Date.now() };
    render();
    throw e;
  }
}

/** Sync on open / when returning to the app, if enabled and the data is stale. */
export function autoSync() {
  const c = syncConfig();
  if (!c?.url || !c?.token || c.auto === false || !c.loginSaved) return;
  const last = Date.parse(app.store.portal?.lastSync ?? '') || 0;
  if (Date.now() - last < AUTO_AFTER_MS || app.ui.sync?.state === 'syncing') return;
  syncNow().catch(() => {});
}

export function syncLine() {
  const s = app.ui.sync;
  if (s?.state === 'syncing') return 'Syncing with Aeries…';
  if (s?.state === 'error') return `Sync failed: ${s.error}`;
  const last = app.store.portal?.lastSync;
  if (!last) return 'Not synced yet';
  const mins = Math.round((Date.now() - Date.parse(last)) / 60000);
  return `Synced ${mins < 1 ? 'just now' : mins < 60 ? `${mins} min ago` : new Date(last).toLocaleString()}`;
}
