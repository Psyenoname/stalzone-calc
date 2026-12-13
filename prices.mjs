// Получение цен на подарки STALZONE с сайта-агрегатора stalzone-eco.com
// Без браузера и без API-ключей: на главной странице сайт отдаёт готовый JSON
// с ценами по топ-предметам ("за штуку" и число сделок).
//
// Может использоваться двумя способами:
//   1) напрямую:  node prices.mjs
//   2) как модуль: import { fetchGiftPrices, writePriceFiles } from './prices.mjs'

import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const SOURCE_URL = 'https://stalzone-eco.com/?over=trades';
const SOURCE_NAME = 'stalzone-eco.com';
const OUT_DIR = path.dirname(fileURLToPath(import.meta.url));

// Порядок и подписи тиров подарков (слаг на сайте -> русское название)
export const GIFTS = [
  { id: 'ogromnyy-podarok', name: 'Огромный подарок' },
  { id: 'bolshoy-podarok', name: 'Большой подарок' },
  { id: 'obychnyy-podarok', name: 'Обычный подарок' },
  { id: 'malenkiy-podarok', name: 'Маленький подарок' },
  { id: 'skromnyy-podarok', name: 'Скромный подарок' },
];

// Вытаскиваем JSON-массив "poSdelkam" (топ предметов по сделкам) из HTML.
// В разметке он лежит как экранированная строка внутри RSC-потока Next.js.
function extractTopItems(html) {
  // В HTML данные лежат в RSC-потоке с экранированными кавычками: {\"slug\":...}
  // Снимаем экранирование, чтобы далее работать с обычным JSON.
  const clean = html.replace(/\\"/g, '"');

  const marker = '"poSdelkam":[';
  const start = clean.indexOf(marker);
  if (start === -1) throw new Error('Не найден блок "poSdelkam" на странице');

  const from = start + marker.length - 1; // на позиции '['
  const endMarker = '],"chashe"';
  let end = clean.indexOf(endMarker, from);
  if (end === -1) end = clean.indexOf(']', from);
  if (end === -1) throw new Error('Не найден конец блока "poSdelkam"');

  const data = JSON.parse(clean.slice(from, end + 1));
  if (!Array.isArray(data)) throw new Error('Блок "poSdelkam" — не массив');
  return data;
}

// Возвращает { updatedAt, source, currency, items: [...] } только по подаркам.
export async function fetchGiftPrices({ timeoutMs = 20000 } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let html;
  try {
    const res = await fetch(SOURCE_URL, {
      headers: {
        // Представляемся обычным браузером
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml',
      },
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`Источник ответил ${res.status}`);
    html = await res.text();
  } finally {
    clearTimeout(timer);
  }

  const top = extractTopItems(html);
  const bySlug = new Map(top.map((x) => [x.slug, x]));

  const items = GIFTS.map((gift) => {
    const row = bySlug.get(gift.id);
    if (!row) {
      return { ...gift, price: null, deals: null, available: false };
    }
    return {
      id: gift.id,
      name: gift.name,
      price: Math.round(Number(row.cena)) || null, // текущая цена за штуку
      deals: Number(row.sutki) || 0, // сделок за сутки
      available: true,
    };
  });

  return {
    updatedAt: new Date().toISOString(),
    source: SOURCE_NAME,
    currency: 'RUB',
    items,
  };
}

// Сравниваем только значимые поля (цена и число сделок), без времени.
function sameItems(a, b) {
  const norm = (items) =>
    JSON.stringify(
      (Array.isArray(items) ? items : []).map((i) => [i.id, i.price, i.deals ?? null])
    );
  return norm(a) === norm(b);
}

// Пишем prices.json (для сервера/других программ) и prices.js (для открытия
// index.html напрямую двойным кликом — fetch из file:// браузер блокирует).
export async function writePriceFiles(data) {
  const jsonPath = path.join(OUT_DIR, 'prices.json');
  const jsPath = path.join(OUT_DIR, 'prices.js');

  // Если ничего не изменилось, оставляем прежнее время обновления.
  // Иначе GitHub Actions делал бы пустой коммит каждые 15 минут.
  try {
    const prev = JSON.parse(await readFile(jsonPath, 'utf8'));
    if (prev && prev.updatedAt && sameItems(prev.items, data.items)) {
      data.updatedAt = prev.updatedAt;
    }
  } catch {
    /* первого файла ещё нет */
  }

  await writeFile(jsonPath, JSON.stringify(data, null, 2) + '\n', 'utf8');
  await writeFile(
    jsPath,
    '// Автоматически сгенерировано prices.mjs. Не редактировать вручную.\n' +
      'window.GIFT_PRICES = ' +
      JSON.stringify(data, null, 2) +
      ';\n',
    'utf8'
  );

  return { jsonPath, jsPath };
}

// Универсальный источник для ЛЮБОГО предмета (WaypointLab).
// Нужен как основа будущего мониторинга: подарки берём с eco (там есть все 5
// тиров), а произвольные предметы — отсюда, по их игровому id.
// Пример: fetchWaypointItem('j0gv7')
export async function fetchWaypointItem(itemId, { timeoutMs = 20000 } = {}) {
  if (!itemId) throw new Error('Не указан id предмета');
  const base = 'https://waypointlab.ru/api/items/' + encodeURIComponent(itemId);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const [infoRes, lotsRes] = await Promise.all([
      fetch(base, { headers: { Accept: 'application/json' }, signal: controller.signal }),
      fetch(base + '/lots', { headers: { Accept: 'application/json' }, signal: controller.signal }),
    ]);
    if (!infoRes.ok) throw new Error(`Предмет не найден (код ${infoRes.status})`);

    const info = await infoRes.json();
    const lots = lotsRes.ok ? await lotsRes.json() : [];
    const list = Array.isArray(lots) ? lots : [];
    const unitPrices = list
      .map((l) => Number(l.unit_price))
      .filter((p) => Number.isFinite(p) && p > 0);

    return {
      id: itemId,
      name: info.name_ru || itemId,
      lots: unitPrices.length,
      minPrice: unitPrices.length ? Math.min(...unitPrices) : null,
      maxPrice: unitPrices.length ? Math.max(...unitPrices) : null,
      medianRef: list[0] && list[0].median_ref != null ? Number(list[0].median_ref) : null,
      updatedAt: new Date().toISOString(),
      source: 'waypointlab.ru',
    };
  } finally {
    clearTimeout(timer);
  }
}

// Запуск как CLI: node prices.mjs
const isCli = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isCli) {
  try {
    const data = await fetchGiftPrices();
    await writePriceFiles(data);
    console.log(`Обновлено: ${new Date(data.updatedAt).toLocaleString('ru-RU')}`);
    for (const it of data.items) {
      console.log(
        `  ${it.name.padEnd(18, ' ')} ${it.price ? it.price.toLocaleString('ru-RU') : '—'} ₽/шт  (сделок за сутки: ${it.deals ?? '—'})`
      );
    }
    console.log('\nФайлы prices.json и prices.js обновлены.');
  } catch (err) {
    console.error('Не удалось получить цены:', err.message);
    process.exitCode = 1;
  }
}
