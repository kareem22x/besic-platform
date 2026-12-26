'use strict';

/**
 * محوّل نصوص بسيط وآمن لمحتوى الدروس (Markdown مبسّط):
 *  # عنوان رئيسي، ## عنوان فرعي، - قائمة، > اقتباس، **عريض**، *مائل*، `كود`، [نص](رابط)
 * يتم تهريب كل الوسوم أولاً حتى لا يمكن حقن HTML من لوحة التحكم.
 */

const { escapeHtml } = require('./helpers');

function inline(text) {
  return text
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
}

function renderContent(raw) {
  const source = escapeHtml(String(raw || '')).replace(/\r\n?/g, '\n');
  if (!source.trim()) return '';

  const lines = source.split('\n');
  const out = [];
  let listOpen = false;
  let para = [];

  const flushPara = () => {
    if (para.length) {
      out.push(`<p>${inline(para.join('<br>'))}</p>`);
      para = [];
    }
  };
  const closeList = () => {
    if (listOpen) {
      out.push('</ul>');
      listOpen = false;
    }
  };

  for (const line of lines) {
    const t = line.trim();
    if (!t) {
      flushPara();
      closeList();
      continue;
    }
    if (/^###\s+/.test(t)) {
      flushPara();
      closeList();
      out.push(`<h4>${inline(t.replace(/^###\s+/, ''))}</h4>`);
    } else if (/^##\s+/.test(t)) {
      flushPara();
      closeList();
      out.push(`<h3>${inline(t.replace(/^##\s+/, ''))}</h3>`);
    } else if (/^#\s+/.test(t)) {
      flushPara();
      closeList();
      out.push(`<h2>${inline(t.replace(/^#\s+/, ''))}</h2>`);
    } else if (/^[-*]\s+/.test(t)) {
      flushPara();
      if (!listOpen) {
        out.push('<ul>');
        listOpen = true;
      }
      out.push(`<li>${inline(t.replace(/^[-*]\s+/, ''))}</li>`);
    } else if (/^&gt;\s?/.test(t)) {
      flushPara();
      closeList();
      out.push(`<blockquote>${inline(t.replace(/^&gt;\s?/, ''))}</blockquote>`);
    } else if (/^---+$/.test(t)) {
      flushPara();
      closeList();
      out.push('<hr>');
    } else {
      closeList();
      para.push(t);
    }
  }
  flushPara();
  closeList();
  return out.join('\n');
}

module.exports = { renderContent };
