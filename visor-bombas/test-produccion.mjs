import assert from 'node:assert/strict';
import {mkdtemp, rmdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import test from 'node:test';

test('Vercel conserva el catálogo integrado sin publicar fichas ni historiales de ejemplo', async () => {
 const vault = await mkdtemp(path.join(tmpdir(), 'vocatus-web-'));
 try {
  process.env.VERCEL = '1';
  delete process.env.VISOR_PASSWORD;
  delete process.env.VOCATUS_CLOUD_ACCOUNTS;
  process.env.OBSIDIAN_VAULT = vault;
  const {default: handler} = await import('./api/index.mjs');
  async function request(url) {
   const response = {
    writeHead(status) { this.status = status; },
    end(body) { this.data = JSON.parse(body); }
   };
   await handler({method:'GET', url, headers:{host:'visor.example'}}, response);
   return response;
  }

  const bootstrap = await request('/api/bootstrap');
  assert.equal(bootstrap.status, 200);
  assert.equal(bootstrap.data.demo, false);
  assert.equal(bootstrap.data.maintenanceWritable, false);
  assert.deepEqual(bootstrap.data.pumps, []);
  assert.ok(bootstrap.data.sectorPumps.some(pump => pump.tag === 'B30'));
  assert.deepEqual(bootstrap.data.errors, []);

  const pump = await request('/api/pump?tag=B30');
  assert.equal(pump.status, 200);
  assert.equal(pump.data.history, '');
  assert.deepEqual(pump.data.data.orings, []);
  assert.deepEqual(pump.data.reports, []);
  assert.equal((await request('/api/pump?tag=P-9001')).status, 409);
 } finally {
  await rmdir(vault);
 }
});
