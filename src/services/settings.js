'use strict';

const { all, run } = require('../db');
const { DEFAULT_SETTINGS } = require('../db/defaults');

let cache = { at: 0, data: null };
const TTL_MS = 10000;

/** Read all site settings merged over defaults (short in-memory cache). */
async function getSettings(force = false) {
  if (!force && cache.data && Date.now() - cache.at < TTL_MS) return cache.data;
  const data = { ...DEFAULT_SETTINGS };
  try {
    const rows = await all('SELECT key, value FROM settings');
    for (const row of rows) data[row.key] = row.value;
  } catch (err) {
    console.warn('[settings] read failed:', err.message);
  }
  cache = { at: Date.now(), data };
  return data;
}

async function setSettings(values) {
  for (const [key, value] of Object.entries(values)) {
    await run(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
      [key, String(value == null ? '' : value)]
    );
  }
  cache = { at: 0, data: null };
}

module.exports = { getSettings, setSettings };
