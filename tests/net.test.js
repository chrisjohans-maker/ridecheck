import { describe, it, expect, afterAll } from 'vitest';
import http from 'node:http';
import { fetchWithTimeout } from '../src/lib/net.js';

// A real server: /ok answers; /stall sends headers and half a body, then hangs;
// /slow waits before any headers.
const server = http.createServer((req, res) => {
  if (req.url === '/ok') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"a":1}'); return; }
  if (req.url === '/stall') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.write('{"a":'); return; }
  if (req.url === '/slow') { setTimeout(() => { res.writeHead(200); res.end('{}'); }, 2000); return; }
  res.writeHead(404); res.end('nope');
});
const base = new Promise(r => server.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${server.address().port}`)));
afterAll(() => { server.closeAllConnections?.(); server.close(); });

describe('fetchWithTimeout', () => {
  it('returns the response and its body in time', async () => {
    const res = await fetchWithTimeout(`${await base}/ok`, {}, 1000);
    expect(res.ok).toBe(true);
    expect(await res.json()).toEqual({ a: 1 });
  });

  it('gives up on a body that stalls after the headers arrive', async () => {
    const t0 = Date.now();
    const res = await fetchWithTimeout(`${await base}/stall`, {}, 300);
    expect(res.ok).toBe(true); // headers made it
    await expect(res.json()).rejects.toThrow();
    const took = Date.now() - t0;
    expect(took).toBeGreaterThanOrEqual(250);
    expect(took).toBeLessThan(1500);
  });

  it('gives up on headers that never come', async () => {
    const t0 = Date.now();
    await expect(fetchWithTimeout(`${await base}/slow`, {}, 200)).rejects.toThrow();
    expect(Date.now() - t0).toBeLessThan(1000);
  });

  it('still hands back error responses for the caller to check', async () => {
    const res = await fetchWithTimeout(`${await base}/missing`, {}, 1000);
    expect(res.status).toBe(404);
    expect(await res.text()).toBe('nope');
  });

  it('times out a body read with a stand-in fetch too (no abort support needed)', async () => {
    const fake = () => Promise.resolve({ ok: true, json: () => new Promise(() => {}) });
    const res = await fetchWithTimeout('x', {}, 100, fake);
    await expect(res.json()).rejects.toThrow(/Timed out/);
  });
});
