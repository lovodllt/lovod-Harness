import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { createApiSettings, readSummarizerConfig } from './apiSettings.ts';

const form = { enabled: true, baseUrl: 'https://example.invalid/v1/chat/completions', model: 'example-model', apiKey: 'local-test-secret' };
async function temporary(run: (path: URL) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), 'board-api-settings-'));
  try { await run(pathToFileURL(join(dir, 'config.json'))); }
  finally { await rm(dir, { recursive: true, force: true }); }
}

test('API settings save and disable without returning, losing, or exposing the key', async () => {
  await temporary(async path => {
    const settings = createApiSettings({}, path);
    assert.deepEqual(await settings.read(), { enabled: false, baseUrl: '', model: '', hasKey: false, managed: [] });
    await writeFile(path, JSON.stringify({ other: { retained: true } }));
    const result = await settings.save(form);
    assert.equal(result.view.baseUrl, 'https://example.invalid/v1');
    assert.equal(result.view.enabled, true);
    assert.doesNotMatch(JSON.stringify(result.view), /local-test-secret/);
    if (process.platform !== 'win32') assert.equal((await stat(path)).mode & 0o777, 0o600);
    const saved = JSON.parse(await readFile(path, 'utf8'));
    assert.equal(saved.other.retained, true);
    const disabled = await settings.save({ ...form, enabled: false, apiKey: '' });
    assert.equal(disabled.view.hasKey, true);
    assert.equal(await readSummarizerConfig({}, path), undefined);
    const resumed = await settings.save({ ...form, apiKey: '' });
    assert.equal(resumed.runtime?.apiKey, form.apiKey);
  });
});

test('test request is a text-only probe and does not save settings', async () => {
  await temporary(async path => {
    const settings = createApiSettings({}, path, async (url, options) => {
      assert.equal(String(url), 'https://example.invalid/v1/chat/completions');
      assert.equal(options?.redirect, 'error');
      assert.equal(new Headers(options?.headers).get('Authorization'), 'Bearer ' + form.apiKey);
      assert.deepEqual(JSON.parse(String(options?.body)), { model: form.model, messages: [{ role: 'user', content: '连接测试，请只回复 OK。' }] });
      return Response.json({ choices: [{ message: { content: 'OK' } }] });
    });
    assert.deepEqual(await settings.test(form), { ok: true, model: form.model });
    assert.equal((await settings.read()).hasKey, false);
    await assert.rejects(readFile(path), { code: 'ENOENT' });
  });
});

test('a saved key cannot be forwarded to another host without supplying the new key', async () => {
  await temporary(async path => {
    const settings = createApiSettings({}, path, async () => assert.fail('must not connect'));
    await settings.save(form);
    const moved = { ...form, baseUrl: 'https://another.invalid/v1', apiKey: '' };
    await assert.rejects(settings.save(moved), /重新填写/);
    await assert.rejects(settings.test(moved), /重新填写/);
    const rules = await settings.save({ ...moved, enabled: false });
    assert.equal(rules.view.hasKey, false);
    await assert.rejects(settings.save({ ...form, baseUrl: 'https://example.invalid/v1?token=sample' }), /接口地址/);
  });
});

test('environment managed fields are preserved and invalid files are left intact', async () => {
  await temporary(async path => {
    const env = { BOARD_LLM_BASE_URL: 'https://example.invalid/v1', BOARD_LLM_MODEL: 'environment-model', BOARD_LLM_API_KEY: 'environment-token' };
    const settings = createApiSettings(env, path);
    const configured = await settings.save({ ...form, model: 'ignored', apiKey: 'ignored' });
    assert.deepEqual(configured.view.managed, ['baseUrl', 'apiKey', 'model']);
    assert.equal(configured.view.model, 'environment-model');
    assert.doesNotMatch(await readFile(path, 'utf8'), /environment-token|ignored/);
    await writeFile(path, 'invalid json');
    await assert.rejects(settings.save(form), /无法读取/);
    assert.equal(await readFile(path, 'utf8'), 'invalid json');
  });
});

test('models use the compatible catalog and omit vendor metadata', async () => {
  await temporary(async path => {
    const settings = createApiSettings({}, path, async (url, options) => {
      assert.equal(String(url), 'https://example.invalid/v1/models');
      assert.equal(options?.method, 'GET');
      assert.equal(options?.body, undefined);
      assert.equal(new Headers(options?.headers).get('Authorization'), 'Bearer ' + form.apiKey);
      return Response.json({ data: [{ id: 'z-model', owned_by: 'private-meta' }, { id: 'a-model' }, { id: 'z-model' }, { invalid: true }] });
    });
    const result = await settings.models({ ...form, enabled: false, model: '' });
    assert.deepEqual(result, { models: ['a-model', 'z-model'] });
    await assert.rejects(readFile(path), { code: 'ENOENT' });
  });
});

test('catalog lookup can reuse a saved key only for the same endpoint', async () => {
  await temporary(async path => {
    let calls = 0;
    const settings = createApiSettings({}, path, async () => {
      calls++;
      return Response.json({ data: [{ id: 'saved-model' }] });
    });
    await settings.save(form);
    await assert.rejects(settings.models({ ...form, baseUrl: 'https://another.invalid/v1', apiKey: '' }), /重新填写/);
    assert.equal(calls, 0);
    assert.deepEqual(await settings.models({ ...form, apiKey: '', model: '' }), { models: ['saved-model'] });
    assert.equal(calls, 1);
  });
});

test('a bare host can discover the versioned API without changing its stored configuration', async () => {
  await temporary(async path => {
    const urls: string[] = [];
    const settings = createApiSettings({}, path, async (url) => {
      urls.push(String(url));
      return urls.length === 1 ? new Response(null, { status: 404 }) : Response.json({ data: [{ id: 'versioned' }] });
    });
    const models = await settings.models({ ...form, baseUrl: 'https://example.invalid', model: '' });
    assert.deepEqual(urls, ['https://example.invalid/models', 'https://example.invalid/v1/models']);
    assert.deepEqual(models, { models: ['versioned'], baseUrl: 'https://example.invalid/v1' });
    await assert.rejects(readFile(path), { code: 'ENOENT' });
  });
});
