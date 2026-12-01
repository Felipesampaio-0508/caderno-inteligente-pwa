// src/core/security.js — v2.0.0-fase7
// Utilitários centralizados de segurança: escape HTML, sanitização de URLs e limpeza de caracteres XML 1.0.

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Permite estritamente URLs com protocolo http: ou https:.
 * Bloqueia javascript:, data:, vbscript:, file: e esquemas malformados.
 */
export function sanitizeUrl(rawUrl) {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.href;
    }
    return '';
  } catch (_) {
    return '';
  }
}

export function sanitizeImageUrls(urls) {
  if (!Array.isArray(urls)) return [];
  return urls.map((u) => sanitizeUrl(u)).filter(Boolean);
}

/**
 * Remove caracteres de controle inválidos no padrão XML 1.0 (mantendo \t, \n, \r).
 */
export function stripInvalidXmlChars(str) {
  return String(str ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '');
}

export function escapeXml(str) {
  return stripInvalidXmlChars(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}
