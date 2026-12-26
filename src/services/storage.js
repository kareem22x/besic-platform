'use strict';

/**
 * تخزين الملفات المرفوعة:
 *  - Supabase Storage (Bucket عام) عندما تكون SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY مضبوطة.
 *  - محلياً في public/uploads عند التطوير.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('../config');

const SAFE_EXT = new Set(['pdf', 'png', 'jpg', 'jpeg', 'webp', 'gif', 'doc', 'docx', 'ppt', 'pptx', 'xls', 'xlsx', 'zip', 'txt', 'mp4']);

function extOf(name) {
  const m = /\.([a-zA-Z0-9]{1,8})$/.exec(String(name || ''));
  return m ? m[1].toLowerCase() : '';
}

function safeFileName(original) {
  const ext = extOf(original);
  const base = crypto.randomBytes(8).toString('hex');
  return ext && SAFE_EXT.has(ext) ? `${base}.${ext}` : base;
}

function supabaseHeaders(extra = {}) {
  const key = config.supabase.serviceKey;
  return { apikey: key, Authorization: `Bearer ${key}`, ...extra };
}

/** Upload a buffer. Returns { url, storagePath, fileName, fileType, size }. */
async function uploadBuffer(buffer, originalName, mimeType) {
  const fileName = safeFileName(originalName);
  const fileType = mimeType || 'application/octet-stream';
  const size = buffer.length;

  if (config.supabase.configured) {
    const objectPath = `${new Date().getFullYear()}/${fileName}`;
    const res = await fetch(`${config.supabase.url}/storage/v1/object/${config.supabase.bucket}/${objectPath}`, {
      method: 'POST',
      headers: supabaseHeaders({ 'Content-Type': fileType, 'x-upsert': 'true', 'cache-control': '3600' }),
      body: buffer,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`فشل رفع الملف إلى التخزين السحابي (${res.status}): ${text.slice(0, 160)}`);
    }
    return {
      url: `${config.supabase.url}/storage/v1/object/public/${config.supabase.bucket}/${objectPath}`,
      storagePath: objectPath,
      fileName: String(originalName || fileName).slice(0, 180),
      fileType,
      size,
    };
  }

  fs.mkdirSync(config.uploadDir, { recursive: true });
  fs.writeFileSync(path.join(config.uploadDir, fileName), buffer);
  return {
    url: `/uploads/${fileName}`,
    storagePath: `local:${fileName}`,
    fileName: String(originalName || fileName).slice(0, 180),
    fileType,
    size,
  };
}

/** Delete a previously uploaded object (best effort). */
async function removeObject(storagePath) {
  if (!storagePath) return;
  try {
    if (storagePath.startsWith('local:')) {
      const file = path.join(config.uploadDir, path.basename(storagePath.slice(6)));
      if (fs.existsSync(file)) fs.unlinkSync(file);
      return;
    }
    if (config.supabase.configured) {
      await fetch(`${config.supabase.url}/storage/v1/object/${config.supabase.bucket}/${storagePath}`, {
        method: 'DELETE',
        headers: supabaseHeaders(),
      });
    }
  } catch (err) {
    console.warn('[storage] remove failed:', err.message);
  }
}

module.exports = { uploadBuffer, removeObject, driver: config.supabase.configured ? 'supabase' : 'local' };
