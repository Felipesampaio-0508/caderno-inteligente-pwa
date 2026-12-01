// src/core/exporters.js — v2.0.0-fase7
// Exportação Profissional:
// - DOCX real (OpenXML WordprocessingML .docx)
// - XLSX real multi-abas (OpenXML SpreadsheetML .xlsx: Questões, Histórico de Revisões, Diagnóstico & Resumo)
// - PDF (A4) editorial com ficha jurídica e histórico
// - CSV UTF-8 BOM completo com todos os campos da v2.0
// - JSON filtrado e backup integral

import { ERROR_TYPE_MAP, RESULT_LABELS_MAP } from './taxonomy.js';
import { escapeHtml, escapeXml, sanitizeUrl, sanitizeImageUrls } from './security.js';
import { buildZipBytes, buildZipBlob } from './ooxml-zip.js';

const RESULT_LABELS = RESULT_LABELS_MAP;
const CONFIDENCE_MAP = { baixa: 'Baixa', media: 'Média', alta: 'Alta' };
const STATUS_LABELS = {
  pendente: 'Pendente',
  em_revisao: 'Em revisão',
  revisada: 'Revisada',
  reforco: 'Reforço necessário',
  consolidada: 'Consolidada'
};

function fmtDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleDateString('pt-BR');
}

function fmtDateTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
}

function getDateStamp() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function formatTags(q) {
  const tags = Array.isArray(q.errorTags) && q.errorTags.length > 0
    ? q.errorTags
    : (q.errorType ? [q.errorType] : []);
  return tags.map((t) => ERROR_TYPE_MAP[t] || t).join(', ') || '—';
}

function triggerBlobDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, 500);
}

// ============================================================================
// 1. RELATÓRIO EDITORIAL A4 PARA PDF / IMPRESSÃO
// ============================================================================
function buildReportHTML(questions, reviewsByQuestion, { includeHistory = false } = {}) {
  const generatedAt = new Date().toLocaleString('pt-BR');
  const cardsHtml = questions.map((q, idx) => {
    const safeImgs = sanitizeImageUrls(q.imageUrls);
    const imgsHtml = safeImgs.length > 0
      ? `<div class="q-imgs">${safeImgs.map((src) => `<img src="${escapeHtml(src)}" alt="Imagem" style="max-width:100%;max-height:260px;margin:6px 0;border:1px solid #e2e8f0;" />`).join('')}</div>`
      : '';
    const altsHtml = Array.isArray(q.alternatives) && q.alternatives.length > 0
      ? `<div class="alts">${q.alternatives.map((a) => `<div class="alt"><strong>${escapeHtml(a.letter)})</strong> ${escapeHtml(a.text)}</div>`).join('')}</div>`
      : '';

    const rec = q.reconstruction || {};
    const qReviews = includeHistory ? (reviewsByQuestion.get(q.id) || []) : [];
    const historyHtml = includeHistory && qReviews.length > 0
      ? `<div class="history"><div class="section-label">Histórico de Revisões (${qReviews.length}):</div><ul>${qReviews.map((r) => `<li>${fmtDateTime(r.reviewedAt)} — <strong>${escapeHtml(RESULT_LABELS[r.outcome] || r.outcome)}</strong>${r.confidence ? ` [Confiança: ${escapeHtml(CONFIDENCE_MAP[r.confidence] || r.confidence)}]` : ''} (${escapeHtml(r.nextIntervalLabel || '—')})${r.notes ? ': ' + escapeHtml(r.notes) : ''}</li>`).join('')}</ul></div>`
      : '';

    const safeUrl = sanitizeUrl(q.url);
    const confLabel = q.confidence ? (CONFIDENCE_MAP[q.confidence] || q.confidence) : '—';

    return `
      <div class="question-block">
        <div class="q-header">
          <span class="q-num">Questão ${idx + 1}${q.originalId ? ' • ' + escapeHtml(q.originalId) : ''}</span>
          <span class="q-disc">${escapeHtml(q.discipline || 'Sem disciplina')}${q.subject ? ' — ' + escapeHtml(q.subject) : ''}</span>
        </div>
        <div class="q-meta">
          <strong>Banca:</strong> ${escapeHtml(q.board || '—')} |
          <strong>Órgão:</strong> ${escapeHtml(q.exam || '—')} |
          <strong>Cargo:</strong> ${escapeHtml(q.role || '—')} |
          <strong>Ano:</strong> ${escapeHtml(q.year || '—')} |
          <strong>Resultado:</strong> ${escapeHtml(RESULT_LABELS[q.result] || q.result || '—')} |
          <strong>Confiança:</strong> ${escapeHtml(confLabel)} |
          <strong>Situação:</strong> ${escapeHtml(STATUS_LABELS[q.status] || q.status || '—')}
        </div>
        <div class="q-enunc">${escapeHtml(q.enunciation)}</div>
        ${imgsHtml}${altsHtml}
        <div class="q-answers">
          <span><strong>Sua resposta:</strong> ${escapeHtml(q.userAnswer || '—')}</span> |
          <span><strong>Gabarito:</strong> ${escapeHtml(q.officialAnswer || '—')}</span> |
          <span><strong>Diagnóstico:</strong> ${escapeHtml(formatTags(q))}</span>
        </div>
        ${rec.thoughtProcess ? `<div class="q-box"><strong>O que pensei ao responder:</strong> ${escapeHtml(rec.thoughtProcess)}</div>` : ''}
        ${rec.whyMissed || q.justification ? `<div class="q-box"><strong>Por que errei:</strong> ${escapeHtml(rec.whyMissed || q.justification)}</div>` : ''}
        ${rec.correctRule ? `<div class="q-box note"><strong>Regra correta:</strong> ${escapeHtml(rec.correctRule)}</div>` : ''}
        ${rec.legalBasis ? `<div class="q-box note"><strong>Fundamento legal:</strong> ${escapeHtml(rec.legalBasis)}</div>` : ''}
        ${rec.jurisprudence ? `<div class="q-box note"><strong>Jurisprudência pertinente:</strong> ${escapeHtml(rec.jurisprudence)}</div>` : ''}
        ${rec.confusedInstitute ? `<div class="q-box"><strong>Instituto confundido:</strong> ${escapeHtml(rec.confusedInstitute)}${rec.distinction ? ' — <strong>Distinção:</strong> ' + escapeHtml(rec.distinction) : ''}</div>` : ''}
        ${rec.ruleOfThumb ? `<div class="q-box note"><strong>Regra de bolso:</strong> ${escapeHtml(rec.ruleOfThumb)}</div>` : ''}
        ${q.notes ? `<div class="q-box note"><strong>Anotações:</strong> ${escapeHtml(q.notes)}</div>` : ''}
        ${safeUrl ? `<div class="q-link"><strong>Referência:</strong> ${escapeHtml(safeUrl)}</div>` : ''}
        ${historyHtml}
      </div>`;
  }).join('');

  return `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="UTF-8" /><title>Caderno Inteligente de Erros</title>
  <style>
    @page{size:A4;margin:14mm;}
    body{font-family:"Segoe UI",Arial,sans-serif;color:#0f172a;font-size:10.5pt;line-height:1.45;margin:0;padding:20px;}
    .doc-header{border-bottom:3px solid #2563eb;padding-bottom:10px;margin-bottom:18px;}
    .doc-title{color:#1d4ed8;font-size:18pt;font-weight:700;margin:0 0 4px 0;}
    .question-block{border:1px solid #cbd5e1;border-radius:8px;padding:12px 14px;margin-bottom:14px;page-break-inside:avoid;}
    .q-header{background:#eff6ff;border-left:4px solid #2563eb;padding:6px 10px;margin-bottom:8px;display:flex;justify-content:space-between;font-weight:700;}
    .q-meta{font-size:8.8pt;color:#475569;margin-bottom:8px;}
    .q-enunc{margin-bottom:8px;white-space:pre-line;}
    .alts{margin-bottom:8px;padding-left:8px;font-size:9.5pt;}
    .q-answers{background:#f8fafc;border:1px solid #e2e8f0;padding:6px 10px;font-size:9.5pt;margin-bottom:8px;}
    .q-box{background:#fffbeb;border-left:3px solid #f59e0b;padding:6px 10px;font-size:9.3pt;margin-top:5px;white-space:pre-line;}
    .q-box.note{background:#f0fdf4;border-left-color:#16a34a;}
    .q-link{font-size:8.5pt;color:#64748b;margin-top:6px;word-break:break-all;}
    .history{margin-top:8px;padding-top:6px;border-top:1px dashed #cbd5e1;font-size:9pt;}
    .print-bar{background:#0f172a;color:#fff;padding:12px 18px;margin-bottom:20px;border-radius:8px;display:flex;justify-content:space-between;align-items:center;}
    .print-btn{background:#2563eb;color:#fff;border:none;padding:8px 16px;border-radius:6px;font-weight:700;cursor:pointer;}
    @media print{.print-bar{display:none!important;}body{padding:0;}}
  </style></head><body>
  <div class="print-bar"><span>Relatório Editorial A4 (${questions.length} questão(ões))</span><button class="print-btn" onclick="window.print()">Imprimir / Salvar PDF</button></div>
  <div class="doc-header"><h1 class="doc-title">QConcursos Caderno Inteligente de Erros</h1><p>Gerado em ${escapeHtml(generatedAt)} • Total: ${questions.length} questão(ões)</p></div>
  ${cardsHtml}</body></html>`;
}

export function exportToPDFPrint(questions, reviews, options = {}) {
  const byQ = new Map();
  (reviews || []).forEach((r) => {
    if (!byQ.has(r.questionId)) byQ.set(r.questionId, []);
    byQ.get(r.questionId).push(r);
  });
  const win = window.open('', '_blank');
  if (!win) throw new Error('Permita popups para abrir a visualização de impressão PDF.');
  win.document.open();
  win.document.write(buildReportHTML(questions, byQ, { includeHistory: Boolean(options.includeHistory) }));
  win.document.close();
  setTimeout(() => { try { win.print(); } catch (_) {} }, 400);
}

// ============================================================================
// 2. EXPORTAÇÃO REAL EM WORD OPENXML (.DOCX)
// ============================================================================
function docxParagraph(runs = [], options = {}) {
  const pPrParts = [];
  if (options.spacingAfter !== undefined || options.spacingBefore !== undefined) {
    pPrParts.push(`<w:spacing w:before="${options.spacingBefore || 0}" w:after="${options.spacingAfter ?? 100}"/>`);
  }
  if (options.shadingFill) {
    pPrParts.push(`<w:shd w:val="clear" w:color="auto" w:fill="${options.shadingFill}"/>`);
  }
  if (options.leftBorderColor) {
    pPrParts.push(`<w:pBdr><w:left w:val="single" w:sz="18" w:space="6" w:color="${options.leftBorderColor}"/></w:pBdr>`);
  }
  if (options.bottomBorderColor) {
    pPrParts.push(`<w:pBdr><w:bottom w:val="single" w:sz="12" w:space="4" w:color="${options.bottomBorderColor}"/></w:pBdr>`);
  }
  if (options.keepNext) {
    pPrParts.push('<w:keepNext/>');
  }
  const pPr = pPrParts.length > 0 ? `<w:pPr>${pPrParts.join('')}</w:pPr>` : '';

  const runsXml = runs.map((r) => {
    const rPrParts = [];
    if (r.bold) rPrParts.push('<w:b/>');
    if (r.italic) rPrParts.push('<w:i/>');
    if (r.color) rPrParts.push(`<w:color w:val="${r.color}"/>`);
    if (r.sizeHalfPt) rPrParts.push(`<w:sz w:val="${r.sizeHalfPt}"/><w:szCs w:val="${r.sizeHalfPt}"/>`);
    const rPr = rPrParts.length > 0 ? `<w:rPr>${rPrParts.join('')}</w:rPr>` : '';

    const lines = String(r.text ?? '').split(/\r?\n/);
    const inner = lines.map((line, i) => `${i > 0 ? '<w:br/>' : ''}<w:t xml:space="preserve">${escapeXml(line)}</w:t>`).join('');
    return `<w:r>${rPr}${inner}</w:r>`;
  }).join('');

  return `<w:p>${pPr}${runsXml}</w:p>`;
}

export function buildDocxBytes(questions, reviews = [], options = {}) {
  const byQ = new Map();
  (reviews || []).forEach((r) => {
    if (!byQ.has(r.questionId)) byQ.set(r.questionId, []);
    byQ.get(r.questionId).push(r);
  });

  const generatedAt = new Date().toLocaleString('pt-BR');
  const bodyBlocks = [];

  // Cabeçalho do documento
  bodyBlocks.push(
    docxParagraph(
      [{ text: 'QConcursos Caderno Inteligente de Erros', bold: true, color: '1D4ED8', sizeHalfPt: 34 }],
      { spacingAfter: 60 }
    ),
    docxParagraph(
      [{ text: `Relatório de Revisão e Diagnóstico • Gerado em ${generatedAt} • Total: ${questions.length} questão(ões)`, color: '475569', sizeHalfPt: 20 }],
      { spacingAfter: 240, bottomBorderColor: '2563EB' }
    )
  );

  questions.forEach((q, idx) => {
    const title = `Questão ${idx + 1}${q.originalId ? ' • ' + q.originalId : ''} — ${q.discipline || 'Sem disciplina'}${q.subject ? ' (' + q.subject + ')' : ''}`;
    bodyBlocks.push(
      docxParagraph(
        [{ text: title, bold: true, color: '1E3A8A', sizeHalfPt: 24 }],
        { spacingBefore: 160, spacingAfter: 80, shadingFill: 'EFF6FF', leftBorderColor: '2563EB', keepNext: true }
      )
    );

    const confLabel = q.confidence ? (CONFIDENCE_MAP[q.confidence] || q.confidence) : '—';
    const metaLine = `Banca: ${q.board || '—'} | Órgão: ${q.exam || '—'} | Cargo: ${q.role || '—'} | Ano: ${q.year || '—'} | Resultado: ${RESULT_LABELS[q.result] || q.result || '—'} | Confiança: ${confLabel} | Situação: ${STATUS_LABELS[q.status] || q.status || '—'}`;
    bodyBlocks.push(
      docxParagraph([{ text: metaLine, color: '475569', sizeHalfPt: 18 }], { spacingAfter: 100, keepNext: true })
    );

    // Enunciado
    bodyBlocks.push(
      docxParagraph([{ text: q.enunciation || '', color: '0F172A', sizeHalfPt: 21 }], { spacingAfter: 100 })
    );

    // Alternativas
    if (Array.isArray(q.alternatives) && q.alternatives.length > 0) {
      for (const alt of q.alternatives) {
        bodyBlocks.push(
          docxParagraph(
            [
              { text: `${alt.letter}) `, bold: true, color: '1E293B', sizeHalfPt: 20 },
              { text: alt.text || '', color: '1E293B', sizeHalfPt: 20 }
            ],
            { spacingAfter: 40 }
          )
        );
      }
    }

    // Gabarito e Diagnóstico
    bodyBlocks.push(
      docxParagraph(
        [
          { text: 'Sua resposta: ', bold: true, sizeHalfPt: 20 },
          { text: `${q.userAnswer || '—'}   |   `, sizeHalfPt: 20 },
          { text: 'Gabarito oficial: ', bold: true, color: '166534', sizeHalfPt: 20 },
          { text: `${q.officialAnswer || '—'}   |   `, bold: true, color: '166534', sizeHalfPt: 20 },
          { text: 'Diagnóstico: ', bold: true, sizeHalfPt: 20 },
          { text: formatTags(q), sizeHalfPt: 20 }
        ],
        { spacingBefore: 60, spacingAfter: 100, shadingFill: 'F8FAFC' }
      )
    );

    // Ficha de Reconstrução do Conhecimento (8 campos)
    const rec = q.reconstruction || {};
    const recFields = [
      ['O que pensei ao responder: ', rec.thoughtProcess, 'FFFBEB', 'F59E0B'],
      ['Por que errei: ', rec.whyMissed || q.justification, 'FFFBEB', 'F59E0B'],
      ['Regra correta: ', rec.correctRule, 'F0FDF4', '16A34A'],
      ['Fundamento legal: ', rec.legalBasis, 'F0FDF4', '16A34A'],
      ['Jurisprudência pertinente: ', rec.jurisprudence, 'F0FDF4', '16A34A'],
      ['Instituto confundido: ', rec.confusedInstitute, 'FFFBEB', 'F59E0B'],
      ['Distinção entre institutos: ', rec.distinction, 'F0FDF4', '16A34A'],
      ['Regra de bolso: ', rec.ruleOfThumb, 'F0FDF4', '16A34A'],
      ['Anotações complementares: ', q.notes, 'F8FAFC', '64748B']
    ];

    for (const [label, val, fill, border] of recFields) {
      if (val && String(val).trim()) {
        bodyBlocks.push(
          docxParagraph(
            [
              { text: label, bold: true, color: '0F172A', sizeHalfPt: 20 },
              { text: String(val).trim(), color: '1E293B', sizeHalfPt: 20 }
            ],
            { spacingAfter: 60, shadingFill: fill, leftBorderColor: border }
          )
        );
      }
    }

    const safeUrl = sanitizeUrl(q.url);
    if (safeUrl) {
      bodyBlocks.push(
        docxParagraph(
          [{ text: `Link original: ${safeUrl}`, italic: true, color: '64748B', sizeHalfPt: 17 }],
          { spacingAfter: 80 }
        )
      );
    }

    if (options.includeHistory) {
      const qReviews = byQ.get(q.id) || [];
      if (qReviews.length > 0) {
        bodyBlocks.push(
          docxParagraph(
            [{ text: `Histórico de Revisões (${qReviews.length}):`, bold: true, color: '334155', sizeHalfPt: 19 }],
            { spacingBefore: 40, spacingAfter: 40 }
          )
        );
        for (const r of qReviews) {
          const rLine = `• ${fmtDateTime(r.reviewedAt)} — ${RESULT_LABELS[r.outcome] || r.outcome}${r.confidence ? ` (Confiança: ${CONFIDENCE_MAP[r.confidence] || r.confidence})` : ''} → ${r.nextIntervalLabel || '—'}${r.notes ? ': ' + r.notes : ''}`;
          bodyBlocks.push(
            docxParagraph([{ text: rLine, color: '475569', sizeHalfPt: 18 }], { spacingAfter: 30 })
          );
        }
      }
    }
  });

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;

  const relsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    ${bodyBlocks.join('\n    ')}
    <w:sectPr>
      <w:pgSz w:w="11906" w:h="16838"/>
      <w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="708" w:footer="708" w:gutter="0"/>
    </w:sectPr>
  </w:body>
</w:document>`;

  return buildZipBytes([
    { path: '[Content_Types].xml', data: contentTypesXml },
    { path: '_rels/.rels', data: relsXml },
    { path: 'word/document.xml', data: documentXml }
  ]);
}

export function exportToWord(questions, reviews, options = {}) {
  const bytes = buildDocxBytes(questions, reviews, { includeHistory: Boolean(options.includeHistory) });
  const blob = new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
  triggerBlobDownload(blob, `caderno-erros-${getDateStamp()}.docx`);
}

// ============================================================================
// 3. EXPORTAÇÃO REAL EM EXCEL OPENXML MULTI-ABAS (.XLSX)
// ============================================================================
function colIndexToLetter(index) {
  let n = index + 1;
  let letters = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters;
}

function buildWorksheetXml(rows) {
  const rowsXml = rows.map((row, rIdx) => {
    const rowNum = rIdx + 1;
    const isHeader = rIdx === 0;
    const cellsXml = row.map((val, cIdx) => {
      const ref = `${colIndexToLetter(cIdx)}${rowNum}`;
      const styleId = isHeader ? 1 : 2;
      if (typeof val === 'number' && Number.isFinite(val)) {
        return `<c r="${ref}" s="${styleId}"><v>${val}</v></c>`;
      }
      return `<c r="${ref}" t="inlineStr" s="${styleId}"><is><t xml:space="preserve">${escapeXml(val ?? '')}</t></is></c>`;
    }).join('');
    return `<row r="${rowNum}"${isHeader ? ' ht="24" customHeight="1"' : ''}>${cellsXml}</row>`;
  }).join('');

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>${rowsXml}</sheetData>
</worksheet>`;
}

export function buildXlsxBytes(questions, reviews = []) {
  const qIds = new Set(questions.map((q) => q.id));
  const filteredReviews = (reviews || []).filter((r) => qIds.has(r.questionId));

  // Aba 1: Questões (completa)
  const sheet1Rows = [
    [
      'ID Original', 'Plataforma', 'Disciplina', 'Assunto', 'Banca', 'Órgão', 'Cargo', 'Ano',
      'Resultado', 'Confiança Inicial', 'Diagnósticos', 'Situação SRS', 'Fator Facilidade',
      'Reincidências', 'Próxima Revisão', 'Sua Resposta', 'Gabarito Oficial', 'Enunciado',
      'O que pensei', 'Por que errei', 'Regra Correta', 'Fundamento Legal', 'Jurisprudência',
      'Instituto Confundido', 'Distinção', 'Regra de Bolso', 'Anotações', 'URL'
    ],
    ...questions.map((q) => {
      const rec = q.reconstruction || {};
      return [
        q.originalId || '',
        q.platform || '',
        q.discipline || '',
        q.subject || '',
        q.board || '',
        q.exam || '',
        q.role || '',
        q.year || '',
        RESULT_LABELS[q.result] || q.result || '',
        q.confidence ? (CONFIDENCE_MAP[q.confidence] || q.confidence) : '',
        formatTags(q),
        STATUS_LABELS[q.status] || q.status || '',
        typeof q.easeFactor === 'number' ? Number(q.easeFactor.toFixed(2)) : 2.3,
        Number(q.lapseCount || 0),
        q.nextReviewDate ? fmtDate(q.nextReviewDate) : '—',
        q.userAnswer || '',
        q.officialAnswer || '',
        q.enunciation || '',
        rec.thoughtProcess || '',
        rec.whyMissed || q.justification || '',
        rec.correctRule || '',
        rec.legalBasis || '',
        rec.jurisprudence || '',
        rec.confusedInstitute || '',
        rec.distinction || '',
        rec.ruleOfThumb || '',
        q.notes || '',
        sanitizeUrl(q.url)
      ];
    })
  ];

  // Aba 2: Histórico de Revisões
  const sheet2Rows = [
    [
      'ID Original', 'Disciplina', 'Assunto', 'Data da Revisão', 'Avaliação SRS',
      'Resultado', 'Confiança Declarada', 'Dificuldade Percebida', 'Tentativa Registrada',
      'Próximo Passo', 'Observações'
    ],
    ...filteredReviews.map((r) => [
      r.originalId || 'Manual',
      r.discipline || '',
      r.subject || '',
      fmtDateTime(r.reviewedAt),
      r.rating || '',
      RESULT_LABELS[r.outcome] || r.outcome || '',
      r.confidence ? (CONFIDENCE_MAP[r.confidence] || r.confidence) : '',
      r.perceivedDifficulty || '',
      r.chosenAnswer || '',
      r.nextIntervalLabel || '—',
      r.notes || ''
    ])
  ];

  // Aba 3: Resumo & Diagnóstico
  const discMap = new Map();
  for (const q of questions) {
    const d = q.discipline || 'Sem disciplina';
    if (!discMap.has(d)) discMap.set(d, { total: 0, errors: 0, doubts: 0, consolidated: 0 });
    const entry = discMap.get(d);
    entry.total += 1;
    if (q.result === 'errou') entry.errors += 1;
    if (q.result === 'acertou_duvida') entry.doubts += 1;
    if (q.status === 'consolidada') entry.consolidated += 1;
  }

  const sheet3Rows = [
    ['Disciplina', 'Total Questões', 'Erros', 'Acertos c/ Dúvida', 'Consolidadas'],
    ...Array.from(discMap.entries())
      .sort((a, b) => b[1].errors - a[1].errors)
      .map(([disc, st]) => [disc, st.total, st.errors, st.doubts, st.consolidated])
  ];

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/worksheets/sheet3.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
</Types>`;

  const relsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="Questoes" sheetId="1" r:id="rId1"/>
    <sheet name="Historico Revisoes" sheetId="2" r:id="rId2"/>
    <sheet name="Resumo Diagnostico" sheetId="3" r:id="rId3"/>
  </sheets>
</workbook>`;

  const workbookRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet3.xml"/>
  <Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="2">
    <font><sz val="10"/><name val="Calibri"/></font>
    <font><b/><sz val="10"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>
  </fonts>
  <fills count="3">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF1E3A8A"/></patternFill></fill>
  </fills>
  <borders count="2">
    <border/>
    <border><left style="thin"/><right style="thin"/><top style="thin"/><bottom style="thin"/></border>
  </borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="3">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment wrapText="1" vertical="top"/></xf>
  </cellXfs>
</styleSheet>`;

  return buildZipBytes([
    { path: '[Content_Types].xml', data: contentTypesXml },
    { path: '_rels/.rels', data: relsXml },
    { path: 'xl/workbook.xml', data: workbookXml },
    { path: 'xl/_rels/workbook.xml.rels', data: workbookRelsXml },
    { path: 'xl/styles.xml', data: stylesXml },
    { path: 'xl/worksheets/sheet1.xml', data: buildWorksheetXml(sheet1Rows) },
    { path: 'xl/worksheets/sheet2.xml', data: buildWorksheetXml(sheet2Rows) },
    { path: 'xl/worksheets/sheet3.xml', data: buildWorksheetXml(sheet3Rows) }
  ]);
}

export function exportToExcel(questions, reviews = []) {
  const bytes = buildXlsxBytes(questions, reviews);
  const blob = new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  triggerBlobDownload(blob, `caderno-erros-${getDateStamp()}.xlsx`);
}

// ============================================================================
// 4. CSV E JSON
// ============================================================================
export function exportToCSV(questions) {
  const headers = [
    'ID Original', 'Plataforma', 'Disciplina', 'Assunto', 'Banca', 'Orgao', 'Cargo', 'Ano',
    'Resultado', 'Confianca Inicial', 'Diagnosticos', 'Situacao SRS', 'Fator Facilidade',
    'Reincidencias', 'Sua Resposta', 'Gabarito', 'Enunciado', 'O que pensei',
    'Por que errei', 'Regra Correta', 'Fundamento Legal', 'Jurisprudencia',
    'Instituto Confundido', 'Distincao', 'Regra de Bolso', 'Anotacoes', 'URL'
  ];
  const csvCell = (val) => `"${String(val ?? '').replace(/"/g, '""').replace(/\r?\n/g, ' ')}"`;
  const rows = questions.map((q) => {
    const rec = q.reconstruction || {};
    return [
      q.originalId,
      q.platform,
      q.discipline,
      q.subject,
      q.board,
      q.exam,
      q.role,
      q.year,
      RESULT_LABELS[q.result] || q.result,
      q.confidence ? (CONFIDENCE_MAP[q.confidence] || q.confidence) : '',
      formatTags(q),
      STATUS_LABELS[q.status] || q.status,
      typeof q.easeFactor === 'number' ? q.easeFactor.toFixed(2) : '2.30',
      Number(q.lapseCount || 0),
      q.userAnswer,
      q.officialAnswer,
      q.enunciation,
      rec.thoughtProcess,
      rec.whyMissed || q.justification,
      rec.correctRule,
      rec.legalBasis,
      rec.jurisprudence,
      rec.confusedInstitute,
      rec.distinction,
      rec.ruleOfThumb,
      q.notes,
      sanitizeUrl(q.url)
    ].map(csvCell).join(';');
  });

  const blob = new Blob(['\ufeff' + [headers.map(csvCell).join(';'), ...rows].join('\r\n')], {
    type: 'text/csv;charset=utf-8'
  });
  triggerBlobDownload(blob, `caderno-erros-${getDateStamp()}.csv`);
}

export function exportToJSON(dataObject, prefix = 'caderno-erros-export') {
  const blob = new Blob([JSON.stringify(dataObject, null, 2)], {
    type: 'application/json;charset=utf-8'
  });
  triggerBlobDownload(blob, `${prefix}-${getDateStamp()}.json`);
}
