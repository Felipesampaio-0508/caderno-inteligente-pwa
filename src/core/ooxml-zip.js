// src/core/ooxml-zip.js — v2.0.0-fase7
// Gerador PKZIP puro em JavaScript para pacotes OpenXML (.docx e .xlsx) sem dependências externas.

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function computeCrc32(bytes) {
  let crc = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
  }
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

function getDosDateTime(date = new Date()) {
  const year = Math.max(1980, date.getFullYear());
  const dosDate = ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  const dosTime = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1);
  return { dosDate, dosTime };
}

/**
 * Constrói um arquivo ZIP válido (Uint8Array) a partir de [{ path, data }].
 * Usa método Store (0) com flag UTF-8 (0x0800) e CRC-32 completo para compatibilidade universal
 * com Microsoft Word, Microsoft Excel, LibreOffice, Google Docs e Google Sheets.
 */
export function buildZipBytes(entries = []) {
  const encoder = new TextEncoder();
  const { dosDate, dosTime } = getDosDateTime(new Date());

  const fileRecords = [];
  let totalLocalSize = 0;
  let totalCentralSize = 0;

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.path);
    const dataBytes = entry.data instanceof Uint8Array
      ? entry.data
      : encoder.encode(String(entry.data ?? ''));
    const crc = computeCrc32(dataBytes);
    const size = dataBytes.length;
    const localHeaderOffset = totalLocalSize;

    const localHeaderLen = 30 + nameBytes.length;
    const centralHeaderLen = 46 + nameBytes.length;

    fileRecords.push({
      nameBytes,
      dataBytes,
      crc,
      size,
      localHeaderOffset,
      localHeaderLen,
      centralHeaderLen
    });

    totalLocalSize += localHeaderLen + size;
    totalCentralSize += centralHeaderLen;
  }

  const endOfCentralDirSize = 22;
  const totalSize = totalLocalSize + totalCentralSize + endOfCentralDirSize;
  const out = new Uint8Array(totalSize);
  const view = new DataView(out.buffer);

  let offset = 0;

  // 1. Local File Headers + File Data
  for (const rec of fileRecords) {
    view.setUint32(offset, 0x04034B50, true); // Local file header signature
    view.setUint16(offset + 4, 20, true);      // Version needed to extract (2.0)
    view.setUint16(offset + 6, 0x0800, true);  // General purpose bit flag (UTF-8 filename)
    view.setUint16(offset + 8, 0, true);       // Compression method: 0 (Store)
    view.setUint16(offset + 10, dosTime, true);
    view.setUint16(offset + 12, dosDate, true);
    view.setUint32(offset + 14, rec.crc, true);
    view.setUint32(offset + 18, rec.size, true); // Compressed size
    view.setUint32(offset + 22, rec.size, true); // Uncompressed size
    view.setUint16(offset + 26, rec.nameBytes.length, true);
    view.setUint16(offset + 28, 0, true);      // Extra field length
    out.set(rec.nameBytes, offset + 30);
    offset += 30 + rec.nameBytes.length;

    out.set(rec.dataBytes, offset);
    offset += rec.size;
  }

  // 2. Central Directory Headers
  const centralDirOffset = offset;
  for (const rec of fileRecords) {
    view.setUint32(offset, 0x02014B50, true); // Central directory signature
    view.setUint16(offset + 4, 20, true);      // Version made by
    view.setUint16(offset + 6, 20, true);      // Version needed to extract
    view.setUint16(offset + 8, 0x0800, true);  // UTF-8 flag
    view.setUint16(offset + 10, 0, true);      // Method 0
    view.setUint16(offset + 12, dosTime, true);
    view.setUint16(offset + 14, dosDate, true);
    view.setUint32(offset + 16, rec.crc, true);
    view.setUint32(offset + 20, rec.size, true);
    view.setUint32(offset + 24, rec.size, true);
    view.setUint16(offset + 28, rec.nameBytes.length, true);
    view.setUint16(offset + 30, 0, true);      // Extra length
    view.setUint16(offset + 32, 0, true);      // Comment length
    view.setUint16(offset + 34, 0, true);      // Disk number start
    view.setUint16(offset + 36, 0, true);      // Internal attributes
    view.setUint32(offset + 38, 0, true);      // External attributes
    view.setUint32(offset + 42, rec.localHeaderOffset, true);
    out.set(rec.nameBytes, offset + 46);
    offset += 46 + rec.nameBytes.length;
  }

  // 3. End of Central Directory Record (EOCD)
  view.setUint32(offset, 0x06054B50, true);
  view.setUint16(offset + 4, 0, true);
  view.setUint16(offset + 6, 0, true);
  view.setUint16(offset + 8, fileRecords.length, true);
  view.setUint16(offset + 10, fileRecords.length, true);
  view.setUint32(offset + 12, totalCentralSize, true);
  view.setUint32(offset + 16, centralDirOffset, true);
  view.setUint16(offset + 20, 0, true);

  return out;
}

export function buildZipBlob(entries = [], mimeType = 'application/zip') {
  const bytes = buildZipBytes(entries);
  return new Blob([bytes], { type: mimeType });
}
