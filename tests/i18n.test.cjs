const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');
const widget = join(__dirname, '../widget');

async function load(locale) {
  let contextListener, reloads = 0;
  const document = { documentElement: {} };
  const window = {
    location: { reload() { reloads++; } },
    CanvasTTYPlugin: {
      onContext(listener) { contextListener = listener; },
      request(method) {
        assert.equal(method, 'host.getContext');
        return Promise.resolve({ appearance: { locale } });
      },
    },
  };
  vm.runInNewContext(readFileSync(join(widget, 'i18n.js'), 'utf8'), { window, document, Intl });
  await window.AgentLimitsI18n.ready;
  return { api: window.AgentLimitsI18n, document, context: value => contextListener(value), reloads: () => reloads };
}

test('English covers every UI translation key and static HTML label', async () => {
  const { api, document } = await load('en');
  assert.equal(document.documentElement.lang, 'en');
  const keys = new Set();
  for (const name of ['widget.js', 'home.js']) {
    const source = readFileSync(join(widget, name), 'utf8');
    for (const match of source.matchAll(/\bt\(("(?:[^"\\]|\\.)*")/g)) keys.add(JSON.parse(match[1]));
  }
  for (const name of ['index.html', 'home.html']) {
    const html = readFileSync(join(widget, name), 'utf8');
    for (const match of html.matchAll(/>([^<>]+)</g)) if (/[А-Яа-яЁё]/.test(match[1])) keys.add(match[1].trim());
    for (const match of html.matchAll(/(?:aria-label|title)="([^"]+)"/g)) if (/[А-Яа-яЁё]/.test(match[1])) keys.add(match[1]);
  }
  assert.ok(keys.size > 100);
  for (const key of keys) assert.doesNotMatch(api.t(key), /[А-Яа-яЁё]/, key);
  assert.equal(api.t('Аккаунт {0}', ['<Work>']), 'Account <Work>');
});

test('Russian, dates and host locale changes use the SDK context', async () => {
  const ru = await load('ru'), en = await load('en');
  assert.equal(ru.api.t('Обновить'), 'Обновить');
  assert.equal(en.api.t('Обновить'), 'Refresh');
  const options = { month: 'long', timeZone: 'UTC' };
  assert.equal(ru.api.dateFormatter(options).format(0), 'январь');
  assert.equal(en.api.dateFormatter(options).format(0), 'January');
  en.context({ appearance: { locale: 'en', palette: 'sage' } });
  assert.equal(en.reloads(), 0);
  en.context({ appearance: { locale: 'ru' } });
  assert.equal(en.reloads(), 1);
});
