// src/dashboard/dashboard.js
// Caderno Inteligente de Erros — Fase 6 (Dashboard + Questões + Revisões + Flashcards + Mapa de Calor + Relatórios & Backup)

import {
  getCloudConfig,
  saveCloudConfig,
  signUpSupabaseAccount,
  signInSupabaseAccount,
  disconnectCloudAccount,
  syncWithSupabase
} from '../core/supabase-sync.js';

import {
  escapeHtml,
  sanitizeUrl,
  sanitizeImageUrls
} from '../core/security.js';

import {
  ALL_ERROR_TYPES,
  ERROR_TYPE_MAP,
  RESULT_LABELS_MAP
} from '../core/taxonomy.js';

import {
  getAllQuestions,
  getAllReviews,
  getAllFlashcards,
  getRecentActivityLogs,
  saveQuestion,
  archiveQuestion,
  archiveQuestionsBulk,
  restoreArchivedQuestion,
  recordQuestionReview,
  saveStudySession,
  getAllStudySessions,
  saveFlashcard,
  deleteFlashcard,
  exportFullBackupData,
  validateBackupObject,
  importFullBackupData
} from '../db/database.js';

import {
  computeCalibrationMetrics,
  CONFIDENCE_LABELS
} from '../core/calibration.js';

import {
  computeDashboardAnalytics,
  buildMethodologicalHeatmap,
  buildLegalDiagnosisReport
} from '../core/analytics-engine.js';

import {
  computeNextReviewState,
  computeNextFlashcardState,
  normalizeIntervals,
  DEFAULT_SRS_INTERVALS,
  DEFAULT_CONSOLIDATION_STREAK,
  RATING_LABELS
} from '../core/srs-engine.js';

import {
  buildStudySessionPlan,
  buildSessionSummary,
  computeQuestionPriority
} from '../core/session-planner.js';

import {
  exportToPDFPrint,
  exportToWord,
  exportToExcel,
  exportToCSV,
  exportToJSON
} from '../core/exporters.js';

const RESULT_LABELS = RESULT_LABELS_MAP;
const ERROR_TYPE_LABELS = ERROR_TYPE_MAP;
const DIFFICULTY_LABELS = { facil: 'Fácil', media: 'Média', dificil: 'Difícil' };
const STATUS_LABELS = {
  pendente: 'Pendente',
  em_revisao: 'Em revisão',
  revisada: 'Revisada',
  reforco: 'Reforço necessário',
  consolidada: 'Consolidada'
};

let allQuestions = [];
let allReviews = [];
let allFlashcards = [];
let allStudySessions = [];
let filteredQuestions = [];
const selectedIds = new Set();

let activeReviewQuestion = null;
let activeReviewConfidence = '';
let activeReviewRevealed = false;
let activeReviewAttempt = '';
let activeSmartSession = null; // { mode, modeLabel, queue, index, results }
let studyQueue = [];
let studyIndex = 0;
let pendingBackupObject = null;

function formatDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleDateString('pt-BR');
}
function formatDateTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
}
function showToast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('show');
  setTimeout(() => el.classList.remove('show'), 2800);
}

// Navegação lateral
document.querySelectorAll('.nav-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.nav-btn').forEach((b) => b.classList.remove('active'));
    document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
    btn.classList.add('active');
    document.getElementById(`view-${btn.dataset.view}`).classList.add('active');
  });
});

document.querySelectorAll('.tab-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    const tab = btn.dataset.revtab;
    document.getElementById('reviews-due-list').style.display = tab === 'due' ? 'flex' : 'none';
    document.getElementById('reviews-upcoming-list').style.display = tab === 'upcoming' ? 'flex' : 'none';
    document.getElementById('reviews-history-list').style.display = tab === 'history' ? 'flex' : 'none';
    document.getElementById('reviews-sessions-list').style.display = tab === 'sessions' ? 'flex' : 'none';
  });
});

function renderBarList(containerId, items, variant = '') {
  const container = document.getElementById(containerId);
  if (!items || items.length === 0) {
    container.innerHTML = '<p class="muted">Sem dados suficientes ainda.</p>';
    return;
  }
  const max = Math.max(...items.map((i) => i.count), 1);
  container.innerHTML = items.map((item) => `
    <div class="bar-item">
      <div class="bar-head"><span>${escapeHtml(item.label)}</span><strong>${item.display || item.count}</strong></div>
      <div class="bar-track"><div class="bar-fill ${variant}" style="width: ${Math.round((item.count / max) * 100)}%"></div></div>
    </div>
  `).join('');
}

function getConfiguredIntervals() {
  const raw = (document.getElementById('cfg-intervals')?.value || '').split(',');
  return normalizeIntervals(raw);
}

function getDueQuestions() {
  const now = Date.now();
  return allQuestions.filter((q) => {
    if (q.archived) return false;
    if (!q.nextReviewDate) return q.status !== 'consolidada';
    return new Date(q.nextReviewDate).getTime() <= now;
  });
}

async function renderDashboard() {
  const errors = allQuestions.filter((q) => q.result === 'errou');
  const doubts = allQuestions.filter((q) => q.result === 'acertou_duvida');
  const due = getDueQuestions();
  const dashAnalytics = computeDashboardAnalytics(allQuestions, allReviews);

  document.getElementById('kpi-total').textContent = allQuestions.length;
  document.getElementById('kpi-errors').textContent = errors.length;
  document.getElementById('kpi-recurrent').textContent = dashAnalytics.recurrentCount;
  document.getElementById('kpi-doubts').textContent = doubts.length;
  document.getElementById('kpi-due').textContent = due.length;
  document.getElementById('nav-due-badge').textContent = due.length;
  document.getElementById('kpi-retention-rate').textContent =
    dashAnalytics.retentionRate !== null ? `${dashAnalytics.retentionRate}%` : '—';

  if (allReviews.length > 0) {
    const okReviews = allReviews.filter((r) => r.outcome !== 'errou').length;
    document.getElementById('kpi-review-rate').textContent = `${Math.round((okReviews / allReviews.length) * 100)}%`;
  } else {
    document.getElementById('kpi-review-rate').textContent = '—';
  }

  renderBarList('dashboard-retention-curve', dashAnalytics.retentionCurve, 'success');

  const recListEl = document.getElementById('dashboard-recurrent-list');
  recListEl.innerHTML = dashAnalytics.recurrentQuestions.length === 0
    ? '<li class="muted">Nenhum erro recorrente registrado ainda.</li>'
    : dashAnalytics.recurrentQuestions.map((rq) => `
      <li class="log-item" style="align-items:center;">
        <div>
          <strong>${escapeHtml(rq.originalId)}</strong> • ${escapeHtml(rq.discipline)} (${escapeHtml(rq.subject)})
          <div style="font-size:11px;color:#991b1b;">${rq.lapses} reincidência(s) • ${rq.totalMisses} erro(s) totais${rq.hasHighConfMiss ? ' • Erro c/ Alta Conf.' : ''}</div>
        </div>
        <button type="button" class="btn-primary btn-start-review" data-id="${escapeHtml(rq.id)}" style="padding:4px 10px;font-size:11px;">Revisar</button>
      </li>
    `).join('');

  const countBy = (list, keyFn) => {
    const map = new Map();
    list.forEach((item) => { const k = keyFn(item); if (k) map.set(k, (map.get(k) || 0) + 1); });
    return Array.from(map.entries()).map(([label, count]) => ({ label, count })).sort((a, b) => b.count - a.count).slice(0, 6);
  };

  // Contagem multi-tag de todos os diagnósticos (cognitivos e jurídicos)
  const tagCounts = new Map();
  errors.forEach((q) => {
    const tags = Array.isArray(q.errorTags) && q.errorTags.length > 0 ? q.errorTags : (q.errorType ? [q.errorType] : []);
    tags.forEach((t) => {
      const label = ERROR_TYPE_LABELS[t] || t;
      tagCounts.set(label, (tagCounts.get(label) || 0) + 1);
    });
  });
  const tagBreakdown = Array.from(tagCounts.entries())
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 8);

  renderBarList('top-disciplines', countBy(errors, (q) => q.discipline || 'Não informada'), 'danger');
  renderBarList('top-subjects', countBy(errors, (q) => q.subject || 'Sem assunto'), 'danger');
  renderBarList('error-types-breakdown', tagBreakdown, '');

  const logs = await getRecentActivityLogs(12);
  const logEl = document.getElementById('activity-log-list');
  logEl.innerHTML = logs.length === 0
    ? '<li class="muted">Nenhuma atividade registrada ainda.</li>'
    : logs.map((l) => `<li class="log-item"><span>${escapeHtml(l.message)}</span><span class="log-time">${formatDateTime(l.timestamp)}</span></li>`).join('');

  const lastBackup = logs.find((l) => l.type === 'BACKUP_EXPORTED');
  document.getElementById('last-backup-info').textContent = lastBackup
    ? `Último backup registrado: ${formatDateTime(lastBackup.timestamp)}`
    : 'Nenhum backup realizado ainda.';
}

function populateFilterOptions() {
  const fillSelect = (id, values, defaultLabel) => {
    const sel = document.getElementById(id);
    if (!sel) return;
    const current = sel.value;
    const unique = Array.from(new Set(values.filter(Boolean))).sort((a, b) => a.localeCompare(b, 'pt-BR'));
    sel.innerHTML = `<option value="">${defaultLabel}</option>` + unique.map((v) => `<option value="${escapeHtml(v)}">${escapeHtml(v)}</option>`).join('');
    if (unique.includes(current)) sel.value = current;
  };
  fillSelect('filter-discipline', allQuestions.map((q) => q.discipline), 'Todas as disciplinas');
  fillSelect('filter-subject', allQuestions.map((q) => q.subject), 'Todos os assuntos');
  fillSelect('filter-board', allQuestions.map((q) => q.board), 'Todas as bancas');
  fillSelect('filter-exam', allQuestions.map((q) => q.exam), 'Todos os órgãos/concursos');

  fillSelect('exp-discipline', allQuestions.map((q) => q.discipline), 'Todas as disciplinas');
  fillSelect('heatmap-discipline-filter', allQuestions.map((q) => q.discipline), 'Todas as disciplinas');
  fillSelect('exp-board', allQuestions.map((q) => q.board), 'Todas as bancas');
  fillSelect('sess-discipline', allQuestions.map((q) => q.discipline), 'Selecione a disciplina');
  fillSelect('sess-subject', allQuestions.map((q) => q.subject), 'Selecione o assunto');
  updateSessionPlannerPreview();
}

function applyFiltersAndRender() {
  const search = document.getElementById('filter-search').value.trim().toLowerCase();
  const disc = document.getElementById('filter-discipline').value;
  const subj = document.getElementById('filter-subject').value;
  const board = document.getElementById('filter-board').value;
  const exam = document.getElementById('filter-exam').value;
  const errType = document.getElementById('filter-error-type').value;
  const diff = document.getElementById('filter-difficulty').value;
  const periodDays = Number(document.getElementById('filter-period').value || 0);
  const sort = document.getElementById('filter-sort').value;
  const cutoff = periodDays > 0 ? Date.now() - periodDays * 24 * 60 * 60 * 1000 : 0;

  filteredQuestions = allQuestions.filter((q) => {
    if (disc && q.discipline !== disc) return false;
    if (subj && q.subject !== subj) return false;
    if (board && q.board !== board) return false;
    if (exam && q.exam !== exam) return false;
    if (errType && q.errorType !== errType) return false;
    if (diff && q.difficulty !== diff) return false;
    if (cutoff && new Date(q.createdAt || 0).getTime() < cutoff) return false;
    if (search) {
      const hay = [q.originalId, q.discipline, q.subject, q.board, q.exam, q.role, q.enunciation, q.justification, q.notes].join(' ').toLowerCase();
      if (!hay.includes(search)) return false;
    }
    return true;
  });

  if (sort === 'newest') filteredQuestions.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
  else if (sort === 'oldest') filteredQuestions.sort((a, b) => new Date(a.createdAt || 0) - new Date(b.createdAt || 0));
  else if (sort === 'review_asc') filteredQuestions.sort((a, b) => new Date(a.nextReviewDate || 0) - new Date(b.nextReviewDate || 0));

  renderQuestionsList();
}

function updateBulkUI() {
  document.getElementById('bulk-count').textContent = `${selectedIds.size} selecionada(s)`;
  document.getElementById('select-all-visible').checked = filteredQuestions.length > 0 && filteredQuestions.every((q) => selectedIds.has(q.id));
}

function renderQuestionsList() {
  const listEl = document.getElementById('questions-list');
  document.getElementById('questions-counter').textContent = `${filteredQuestions.length} questão(ões) exibida(s) de ${allQuestions.length}`;
  if (filteredQuestions.length === 0) {
    listEl.innerHTML = '<div class="empty-state">Nenhuma questão encontrada com os filtros atuais.</div>';
    updateBulkUI();
    return;
  }
  listEl.innerHTML = filteredQuestions.map((q) => {
    const metaParts = [q.discipline, q.subject, q.board, q.exam, q.year].filter(Boolean).join(' • ');
    const notesHtml = q.justification || q.notes
      ? `<div class="q-notes-box">${q.justification ? `<div><strong>Justificativa:</strong> ${escapeHtml(q.justification)}</div>` : ''}${q.notes ? `<div style="margin-top:4px;"><strong>Anotações:</strong> ${escapeHtml(q.notes)}</div>` : ''}</div>`
      : '';
    return `
      <article class="q-card ${q.archived ? 'archived-card' : ''}" data-id="${escapeHtml(q.id)}">
        <div class="q-card-top">
          <div class="q-card-left">
            <input type="checkbox" class="q-select-cb" data-id="${escapeHtml(q.id)}" ${selectedIds.has(q.id) ? 'checked' : ''} />
            <span class="q-id-tag">${escapeHtml(q.originalId || 'Cadastro Manual')}</span>
            <span class="pill ${escapeHtml(q.result)}">${RESULT_LABELS[q.result] || q.result}</span>
            ${(Array.isArray(q.errorTags) && q.errorTags.length > 0 ? q.errorTags : (q.errorType ? [q.errorType] : [])).map((t) => `<span class="pill legal-pill">${escapeHtml(ERROR_TYPE_LABELS[t] || t)}</span>`).join("")}${q.archived ? `<span class="pill archived-pill">Arquivada</span>` : ""}
            <span class="pill">${DIFFICULTY_LABELS[q.difficulty] || 'Média'}</span>
            <span class="pill status-${escapeHtml(q.status)}">${STATUS_LABELS[q.status] || q.status}</span>
          </div>
          <span class="q-meta">Revisões: ${q.reviewCount || 0} • Próx.: ${q.status === 'consolidada' ? 'Manutenção ' + formatDate(q.nextReviewDate) : formatDate(q.nextReviewDate)}</span>
        </div>
        <div class="q-meta">${escapeHtml(metaParts || 'Sem metadados')}</div>
        <div class="q-enunciation">${escapeHtml(q.enunciation)}</div>${sanitizeImageUrls(q.imageUrls).length > 0 ? `<div style="display:flex;gap:8px;flex-wrap:wrap;margin:6px 0;">${sanitizeImageUrls(q.imageUrls).map((u) => `<img src="${escapeHtml(u)}" alt="Imagem" style="max-width:100%;max-height:220px;border-radius:8px;border:1px solid #e2e8f0;" />`).join("")}</div>` : ""}
        <div class="q-answers">
          <span><strong>Sua resposta:</strong> ${escapeHtml(q.userAnswer || 'Não informada')}</span>
          <span><strong>Gabarito oficial:</strong> ${escapeHtml(q.officialAnswer || 'Não informado')}</span>
        </div>
        ${notesHtml}
        <div class="q-card-footer">
          <div>${sanitizeUrl(q.url) ? `<a href="${escapeHtml(sanitizeUrl(q.url))}" target="_blank" rel="noopener noreferrer" class="btn-link">Abrir questão original ↗</a>` : ''}</div>
          <div class="q-actions">
            <button type="button" class="btn-primary btn-start-review" data-id="${escapeHtml(q.id)}">Revisar agora</button>
            <button type="button" class="btn-secondary btn-to-flashcard" data-id="${escapeHtml(q.id)}">+ Flashcard</button>
            <button type="button" class="btn-secondary btn-edit" data-id="${escapeHtml(q.id)}">Editar</button>
            ${q.archived ? `<button type="button" class="btn-success btn-restore-arch" data-id="${escapeHtml(q.id)}">Restaurar</button>` : `<button type="button" class="btn-danger btn-delete" data-id="${escapeHtml(q.id)}">Arquivar</button>`}
          </div>
        </div>
      </article>
    `;
  }).join('');
  updateBulkUI();
}

function renderReviewsView() {
  const nowObj = new Date();
  const now = nowObj.getTime();
  const reviewsByQ = new Map();
  allReviews.forEach((r) => {
    if (!reviewsByQ.has(r.questionId)) reviewsByQ.set(r.questionId, []);
    reviewsByQ.get(r.questionId).push(r);
  });

  const dueScored = getDueQuestions()
    .map((q) => ({ q, ...computeQuestionPriority(q, reviewsByQ.get(q.id) || [], nowObj) }))
    .sort((a, b) => b.score - a.score);

  const upcoming = allQuestions
    .filter((q) => !q.archived && q.nextReviewDate && new Date(q.nextReviewDate).getTime() > now)
    .sort((a, b) => new Date(a.nextReviewDate) - new Date(b.nextReviewDate));

  document.getElementById('count-rev-due').textContent = dueScored.length;
  document.getElementById('count-rev-upcoming').textContent = upcoming.length;
  document.getElementById('count-rev-history').textContent = allReviews.length;
  document.getElementById('count-rev-sessions').textContent = allStudySessions.length;

  document.getElementById('reviews-due-list').innerHTML = dueScored.length === 0
    ? '<div class="empty-state">Nenhuma revisão vencida para agora. Você pode iniciar uma Sessão Inteligente acima para revisar questões próximas ou recorrentes!</div>'
    : dueScored.map(({ q, reasons }) => `
      <article class="q-card">
        <div class="q-card-top">
          <div class="q-card-left">
            <span class="q-id-tag">${escapeHtml(q.originalId || 'Manual')}</span>
            <span class="pill status-${escapeHtml(q.status)}">${STATUS_LABELS[q.status] || q.status}</span>
            <span class="pill">${escapeHtml(q.discipline)}</span>
            ${reasons.map((rs) => `<span class="priority-tag">${escapeHtml(rs)}</span>`).join('')}
          </div>
          <span class="q-meta">Prevista: ${formatDate(q.nextReviewDate)} • Fator: ${(q.easeFactor || 2.3).toFixed(2)} • Sequência: ${q.consecutiveCorrect || 0}</span>
        </div>
        <div class="q-enunciation">${escapeHtml(q.enunciation.slice(0, 240))}${q.enunciation.length > 240 ? '...' : ''}</div>
        <div class="q-card-footer">
          <span class="q-meta">Revisões: ${q.reviewCount || 0} • Lapses: ${q.lapseCount || 0}</span>
          <button type="button" class="btn-primary btn-start-review" data-id="${escapeHtml(q.id)}">Iniciar Revisão</button>
        </div>
      </article>
    `).join('');

  document.getElementById('reviews-upcoming-list').innerHTML = upcoming.length === 0
    ? '<div class="empty-state">Nenhuma revisão futura agendada.</div>'
    : upcoming.map((q) => `
      <article class="q-card">
        <div class="q-card-top">
          <div class="q-card-left">
            <span class="q-id-tag">${escapeHtml(q.originalId || 'Manual')}</span>
            <span class="pill">${escapeHtml(q.discipline)}</span>
            <span class="pill status-${escapeHtml(q.status)}">${STATUS_LABELS[q.status] || q.status}</span>
          </div>
          <span class="q-meta">Agendada para: <strong>${formatDate(q.nextReviewDate)}</strong></span>
        </div>
        <div class="q-enunciation">${escapeHtml(q.enunciation.slice(0, 180))}${q.enunciation.length > 180 ? '...' : ''}</div>
        <div class="q-card-footer">
          <span class="q-meta">Sequência segura: ${q.consecutiveCorrect || 0} • Fator: ${(q.easeFactor || 2.3).toFixed(2)}</span>
          <button type="button" class="btn-secondary btn-start-review" data-id="${escapeHtml(q.id)}">Antecipar Revisão</button>
        </div>
      </article>
    `).join('');

  document.getElementById('reviews-history-list').innerHTML = allReviews.length === 0
    ? '<div class="empty-state">Nenhuma revisão registrada no histórico ainda.</div>'
    : allReviews.slice(0, 40).map((r) => `
      <article class="q-card">
        <div class="q-card-top">
          <div class="q-card-left">
            <span class="q-id-tag">${escapeHtml(r.originalId || 'Manual')}</span>
            <span class="pill ${escapeHtml(r.outcome)}">${r.rating ? escapeHtml(RATING_LABELS[r.rating] || r.rating) : (RESULT_LABELS[r.outcome] || r.outcome)}</span>
            <span class="pill">${escapeHtml(r.discipline)}</span>
            ${r.confidence ? `<span class="pill">Confiança: ${escapeHtml(CONFIDENCE_LABELS[r.confidence] || r.confidence)}</span>` : ''}${r.outcome === 'errou' && r.confidence === 'alta' ? `<span class="priority-badge">Erro c/ Alta Conf.</span>` : ''}<span class="pill">Próximo passo: ${escapeHtml(r.nextIntervalLabel || '—')}</span>
          </div>
          <span class="q-meta">${formatDateTime(r.reviewedAt)}</span>
        </div>
        ${r.notes ? `<div class="q-notes-box"><strong>Observações:</strong> ${escapeHtml(r.notes)}</div>` : ''}
      </article>
    `).join('');

  document.getElementById('reviews-sessions-list').innerHTML = allStudySessions.length === 0
    ? '<div class="empty-state">Nenhuma sessão inteligente concluída ainda. Use o planejador acima para iniciar!</div>'
    : allStudySessions.slice(0, 30).map((s) => `
      <article class="q-card">
        <div class="q-card-top">
          <div class="q-card-left">
            <span class="q-id-tag">${escapeHtml(s.modeLabel || s.mode)}</span>
            <span class="pill status-consolidada">${s.hits || 0} acerto(s)</span>
            <span class="pill errou">${s.misses || 0} erro(s)</span>
            <span class="pill acertou_duvida">${s.doubts || 0} dúvida(s)</span>
            <span class="pill">Conf. média: ${s.avgConfidence ? `${s.avgConfidence}/3 (${s.avgConfidenceLabel})` : '—'}</span>
          </div>
          <span class="q-meta">${formatDateTime(s.completedAt)}</span>
        </div>
        ${Array.isArray(s.weakSubjects) && s.weakSubjects.length > 0 ? `<div class="q-meta"><strong>Assuntos para reforço:</strong> ${escapeHtml(s.weakSubjects.map((w) => `${w.label} (${w.count})`).join(' • '))}</div>` : ''}
      </article>
    `).join('');
}

function openReviewModal(question) {
  activeReviewQuestion = question;
  activeReviewConfidence = '';
  activeReviewRevealed = false;
  activeReviewAttempt = '';

  const sessBanner = document.getElementById('rev-session-banner');
  if (activeSmartSession) {
    sessBanner.style.display = 'flex';
    document.getElementById('rev-session-progress').textContent =
      `${activeSmartSession.modeLabel} • Questão ${activeSmartSession.index + 1} de ${activeSmartSession.queue.length}`;
  } else {
    sessBanner.style.display = 'none';
  }

  document.getElementById('rev-modal-title').textContent = `Revisão Ativa — ${question.originalId || 'Questão Manual'}`;
  document.getElementById('rev-modal-meta').textContent = [question.discipline, question.subject, question.board, question.year].filter(Boolean).join(' • ');
  document.getElementById('rev-enunciation').textContent = question.enunciation || '';
  document.getElementById('rev-notes').value = '';
  document.getElementById('rev-free-answer').value = '';
  document.getElementById('rev-perceived-diff').value = question.difficulty || 'media';
  document.getElementById('rev-validation-msg').textContent = '';

  const imgBox = document.getElementById('rev-images');
  const safeRevImgs = sanitizeImageUrls(question.imageUrls);
  imgBox.innerHTML = safeRevImgs.length > 0
    ? safeRevImgs.map((u) => `<img src="${escapeHtml(u)}" alt="Imagem" style="max-width:100%;max-height:220px;border-radius:8px;border:1px solid #e2e8f0;margin-top:6px;" />`).join('')
    : '';

  document.getElementById('rev-answer-panel').style.display = 'none';
  document.getElementById('rev-post-reveal-block').style.display = 'none';
  document.getElementById('btn-reveal-answer').style.display = 'inline-flex';
  document.querySelectorAll('#rev-confidence-group .conf-btn').forEach((b) => {
    b.classList.remove('selected');
    b.disabled = false;
  });

  const altBox = document.getElementById('rev-alternatives');
  const freeBox = document.getElementById('rev-free-answer-box');
  if (Array.isArray(question.alternatives) && question.alternatives.length > 0) {
    altBox.style.display = 'flex';
    freeBox.style.display = 'none';
    altBox.innerHTML = question.alternatives.map((alt) => `<label class="rev-alt-item"><input type="radio" name="rev-choice" value="${escapeHtml(alt.letter)}" /><span><strong>${escapeHtml(alt.letter)})</strong> ${escapeHtml(alt.text)}</span></label>`).join('');
  } else {
    altBox.style.display = 'none';
    altBox.innerHTML = '';
    freeBox.style.display = 'flex';
  }

  document.getElementById('rev-official-answer').textContent = question.officialAnswer || 'Não informado';
  const rec = question.reconstruction || {};
  const feedbackParts = [];
  if (rec.correctRule) feedbackParts.push(`<div><strong>Regra correta:</strong> ${escapeHtml(rec.correctRule)}</div>`);
  if (rec.legalBasis) feedbackParts.push(`<div><strong>Fundamento legal:</strong> ${escapeHtml(rec.legalBasis)}</div>`);
  if (rec.ruleOfThumb) feedbackParts.push(`<div><strong>Regra de bolso:</strong> ${escapeHtml(rec.ruleOfThumb)}</div>`);
  if (rec.whyMissed || question.justification) feedbackParts.push(`<div><strong>Por que errou anteriormente:</strong> ${escapeHtml(rec.whyMissed || question.justification)}</div>`);
  if (question.notes) feedbackParts.push(`<div><strong>Anotações:</strong> ${escapeHtml(question.notes)}</div>`);
  document.getElementById('rev-justification-box').innerHTML = feedbackParts.join('<div style="height:4px;"></div>');

  document.getElementById('review-modal').classList.add('open');
}

function getFilteredFlashcards() {
  const search = (document.getElementById('fc-filter-search')?.value || '').trim().toLowerCase();
  const type = document.getElementById('fc-filter-type')?.value || '';
  const scope = document.getElementById('fc-filter-scope')?.value || 'all';
  const now = Date.now();

  return allFlashcards.filter((fc) => {
    if (type && (fc.cardType || 'frente_verso') !== type) return false;
    if (scope === 'due') {
      if (fc.nextReviewDate && new Date(fc.nextReviewDate).getTime() > now) return false;
    } else if (scope === 'from_errors') {
      if (fc.sourceResult !== 'errou' && !fc.questionId) return false;
    }
    if (search) {
      const hay = [fc.discipline, fc.subject, fc.front, fc.back].join(' ').toLowerCase();
      if (!hay.includes(search)) return false;
    }
    return true;
  });
}

function renderFlashcardsView() {
  const filtered = getFilteredFlashcards();
  const dueCount = allFlashcards.filter((c) => !c.nextReviewDate || new Date(c.nextReviewDate).getTime() <= Date.now()).length;
  document.getElementById('fc-counter').textContent = `${allFlashcards.length} flashcard(s) cadastrado(s) • ${dueCount} pendente(s) para hoje`;
  const listEl = document.getElementById('flashcards-list');
  if (filtered.length === 0) {
    listEl.innerHTML = '<div class="empty-state">Nenhum flashcard encontrado. Crie manualmente ou clique em "+ Flashcard" em qualquer questão/erro para gerar uma pergunta objetiva.</div>';
    return;
  }
  listEl.innerHTML = filtered.map((fc) => `
    <article class="fc-item">
      <div class="q-card-top">
        <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
          <span class="pill">${escapeHtml(fc.discipline)}</span>
          <span class="fc-type-pill">${escapeHtml(FLASHCARD_TYPE_MAP[fc.cardType] || 'Frente e Verso')}</span>
          ${fc.sourceResult === 'errou' ? '<span class="pill errou">De erro</span>' : ''}
        </div>
        <span class="q-meta">Próx.: ${formatDate(fc.nextReviewDate)}</span>
      </div>
      ${fc.subject ? `<div class="q-meta">Assunto: ${escapeHtml(fc.subject)}</div>` : ''}
      <div><strong>Frente:</strong> ${escapeHtml(fc.front)}</div>
      <div class="q-meta"><strong>Verso:</strong> ${escapeHtml(fc.back.slice(0, 150))}${fc.back.length > 150 ? '...' : ''}</div>
      <div class="q-card-footer">
        <span class="q-meta">Revisões: ${fc.reviewCount || 0} • Fator: ${(fc.easeFactor || 2.3).toFixed(2)}${fc.lastConfidence ? ' • Últ. conf.: ' + (CONFIDENCE_LABELS[fc.lastConfidence] || fc.lastConfidence) : ''}</span>
        <div class="q-actions">
          <button type="button" class="btn-secondary btn-edit-fc" data-id="${escapeHtml(fc.id)}">Editar</button>
          <button type="button" class="btn-danger btn-del-fc" data-id="${escapeHtml(fc.id)}">Excluir</button>
        </div>
      </div>
    </article>
  `).join('');
}

function updateFlashcardCharHint() {
  const frontVal = document.getElementById('fc-front').value || '';
  const hint = document.getElementById('fc-front-char-hint');
  if (!hint) return;
  if (frontVal.length > MAX_RECOMMENDED_FRONT_LENGTH) {
    hint.className = 'char-hint warn';
    hint.textContent = `${frontVal.length}/${MAX_RECOMMENDED_FRONT_LENGTH} caracteres — Dica: perguntas curtas e objetivas favorecem recuperação ativa mais eficaz.`;
  } else {
    hint.className = 'char-hint';
    hint.textContent = `${frontVal.length}/${MAX_RECOMMENDED_FRONT_LENGTH} caracteres recomendados`;
  }
}

function openFlashcardModal(card = null, prefillQuestion = null) {
  prefillSourceQuestion = prefillQuestion || null;
  document.getElementById('fc-modal-title').textContent = card
    ? 'Editar Flashcard'
    : (prefillQuestion ? 'Criar Flashcard Objetivo a partir da Questão' : 'Novo Flashcard Inteligente');
  document.getElementById('fc-id').value = card ? card.id : '';
  document.getElementById('fc-question-id').value = card ? (card.questionId || '') : (prefillQuestion ? prefillQuestion.id : '');
  document.getElementById('fc-source-result').value = card ? (card.sourceResult || '') : (prefillQuestion ? prefillQuestion.result || '' : '');

  const regenBtn = document.getElementById('btn-fc-regenerate-draft');
  if (regenBtn) regenBtn.style.display = (!card && prefillQuestion) ? 'inline-flex' : 'none';

  if (card) {
    document.getElementById('fc-card-type').value = card.cardType || 'frente_verso';
    document.getElementById('fc-discipline').value = card.discipline || '';
    document.getElementById('fc-subject').value = card.subject || '';
    document.getElementById('fc-front').value = card.front || '';
    document.getElementById('fc-back').value = card.back || '';
  } else if (prefillQuestion) {
    const draft = buildSmartFlashcardDraft(prefillQuestion);
    document.getElementById('fc-card-type').value = draft.cardType;
    document.getElementById('fc-discipline').value = draft.discipline;
    document.getElementById('fc-subject').value = draft.subject;
    document.getElementById('fc-front').value = draft.front;
    document.getElementById('fc-back').value = draft.back;
  } else {
    document.getElementById('fc-card-type').value = 'pergunta_aberta';
    document.getElementById('fc-discipline').value = '';
    document.getElementById('fc-subject').value = '';
    document.getElementById('fc-front').value = '';
    document.getElementById('fc-back').value = '';
  }

  updateFlashcardCharHint();
  document.getElementById('flashcard-modal').classList.add('open');
}

function updateFlashcardSRSPreviews() {
  const card = studyQueue[studyIndex];
  if (!card || !fcStudyConfidence) return;
  const intervals = getConfiguredIntervals();
  const perceivedDifficulty = document.getElementById('fc-study-difficulty').value || 'media';
  for (const r of ['novamente', 'dificil', 'bom', 'facil']) {
    const sim = computeNextFlashcardState(card, r, { intervals, confidence: fcStudyConfidence, perceivedDifficulty });
    const el = document.getElementById(`fc-prev-${r}`);
    if (el) el.textContent = sim.intervalLabel;
  }
}

function renderStudyCard() {
  const area = document.getElementById('fc-study-area');
  if (studyIndex >= studyQueue.length) {
    area.style.display = 'none';
    showToast('Sessão de flashcards concluída!');
    refreshAll();
    return;
  }
  const card = studyQueue[studyIndex];
  fcStudyConfidence = '';
  fcStudyAttempt = '';
  fcStudyFlipped = false;

  document.getElementById('fc-study-meta').textContent =
    `Cartão ${studyIndex + 1} de ${studyQueue.length} • ${card.discipline}${card.subject ? ' • ' + card.subject : ''} • ${FLASHCARD_TYPE_MAP[card.cardType] || 'Frente e Verso'}`;
  document.getElementById('fc-face-label').textContent = 'FRENTE • RECUPERAÇÃO ATIVA';
  document.getElementById('fc-study-content').textContent = card.front;
  document.getElementById('fc-study-attempt').value = '';
  document.getElementById('fc-study-msg').textContent = '';
  document.getElementById('fc-study-difficulty').value = card.difficulty || 'media';

  document.querySelectorAll('#fc-confidence-group .conf-btn').forEach((b) => {
    b.classList.remove('selected');
    b.disabled = false;
  });

  document.getElementById('fc-pre-flip-box').style.display = 'flex';
  document.getElementById('fc-post-flip-box').style.display = 'none';
  area.style.display = 'block';
}

function renderHeatmapOnly() {
  const discFilter = document.getElementById('heatmap-discipline-filter')?.value || '';
  const heatmap = buildMethodologicalHeatmap(allQuestions, allReviews, { discipline: discFilter });
  const heatEl = document.getElementById('heatmap-grid');
  const levelToColor = { critico: 'red', atencao: 'yellow', dominado: 'green', insuficiente: 'gray' };

  heatEl.innerHTML = heatmap.cells.length === 0
    ? '<div class="empty-state">Capture ou cadastre questões para gerar o Mapa de Calor metodológico.</div>'
    : heatmap.cells.map((item) => {
        const color = levelToColor[item.level] || 'gray';
        const recentStr = item.recentAccuracy !== null ? `${item.recentAccuracy}%` : '—';
        const spacedStr = item.spacedRetention !== null ? `${item.spacedRetention}% (${item.spacedReviewCount} rev.)` : 'Nenhuma';
        return `
          <div class="heat-cell ${color}">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
              <span class="heat-sub">${escapeHtml(item.discipline)}</span>
              <span class="heat-badge">${escapeHtml(item.levelLabel)}</span>
            </div>
            <span class="heat-title">${escapeHtml(item.subject)}</span>
            <div class="heat-metrics-row">
              <div class="heat-metric-box">
                <span>Desempenho recente</span>
                <strong>${recentStr}</strong>
              </div>
              <div class="heat-metric-box">
                <span>Retenção espaçada</span>
                <strong>${spacedStr}</strong>
              </div>
            </div>
            <span class="heat-sub">${item.questionCount} questão(ões) • ${item.observationCount} obs.</span>
            <span class="heat-sub" style="font-style:italic;">${escapeHtml(item.diagnosticNote)}</span>
          </div>
        `;
      }).join('');
}

function renderAnalyticsView() {
  renderHeatmapOnly();

  // Diagnóstico Jurídico Especializado (Fase 6)
  const legalDiag = buildLegalDiagnosisReport(allQuestions);
  document.getElementById('legal-total-classifications').textContent = legalDiag.totalLegalClassifications;
  document.getElementById('legal-missing-basis').textContent = legalDiag.missingLegalBasisCount;

  renderBarList(
    'legal-errors-breakdown',
    legalDiag.legalBreakdown.map((i) => ({ label: i.label, count: i.count, display: `${i.count} erro(s)` })),
    ''
  );
  renderBarList('legal-by-discipline', legalDiag.disciplinePatterns, 'danger');
  renderBarList('legal-confused-institutes', legalDiag.confusedInstitutes, 'danger');

  const weeks = [];
  const now = Date.now();
  for (let w = 3; w >= 0; w--) {
    const start = now - (w + 1) * 7 * 24 * 60 * 60 * 1000;
    const end = now - w * 7 * 24 * 60 * 60 * 1000;
    const inWeek = allReviews.filter((r) => { const t = new Date(r.reviewedAt).getTime(); return t >= start && t < end; });
    const ok = inWeek.filter((r) => r.outcome !== 'errou').length;
    const pct = inWeek.length > 0 ? Math.round((ok / inWeek.length) * 100) : 0;
    weeks.push({ label: w === 0 ? 'Esta semana' : `Há ${w} semana(s)`, count: inWeek.length, display: `${inWeek.length} rev. (${pct}% acerto)` });
  }
  renderBarList('weekly-evolution', weeks, 'success');

  const boardMap = new Map();
  allQuestions.filter((q) => q.result === 'errou').forEach((q) => { const b = q.board || 'Não informada'; boardMap.set(b, (boardMap.get(b) || 0) + 1); });
  renderBarList('stats-by-board', Array.from(boardMap.entries()).map(([label, count]) => ({ label, count })).sort((a, b) => b.count - a.count).slice(0, 6), 'danger');

  // Calibração da Confiança (Fase 3)
  const cal = computeCalibrationMetrics(allReviews);
  document.getElementById('cal-hit-high').textContent = cal.counts.hitHigh;
  document.getElementById('cal-hit-high-pct').textContent = `${cal.pctHitHigh}% dos acertos calibrados`;
  document.getElementById('cal-hit-low').textContent = cal.counts.hitLow;
  document.getElementById('cal-hit-low-pct').textContent = `${cal.pctHitLow}% dos acertos (insegurança)`;
  document.getElementById('cal-miss-high').textContent = cal.counts.missHigh;
  document.getElementById('cal-miss-low').textContent = cal.counts.missLow;

  renderBarList('cal-overconfident-list', cal.overconfidentSubjects.map((s) => ({ label: s.label, count: s.missHigh, display: `${s.missHigh} erro(s) c/ alta conf.` })), 'danger');
  renderBarList('cal-underconfident-list', cal.underconfidentSubjects.map((s) => ({ label: s.label, count: s.hitLow, display: `${s.hitLow} acerto(s) c/ baixa conf.` })), '');
  renderBarList('cal-weekly-evolution', cal.weeklyConfidence, 'success');
}

// --- RELATÓRIOS & BACKUP (FASE 6) ---
function getExportFilteredQuestions() {
  const disc = document.getElementById('exp-discipline').value;
  const board = document.getElementById('exp-board').value;
  const errType = document.getElementById('exp-error-type').value;
  const status = document.getElementById('exp-status').value;

  return allQuestions.filter((q) => {
    if (disc && q.discipline !== disc) return false;
    if (board && q.board !== board) return false;
    if (errType) {
      const tags = Array.isArray(q.errorTags) && q.errorTags.length > 0 ? q.errorTags : (q.errorType ? [q.errorType] : []);
      if (!tags.includes(errType)) return false;
    }
    if (status && q.status !== status) return false;
    return true;
  });
}

function updateExportCounter() {
  const list = getExportFilteredQuestions();
  document.getElementById('exp-match-count').textContent = `${list.length} questão(ões) selecionada(s) para exportação.`;
}

['exp-discipline', 'exp-board', 'exp-error-type', 'exp-status'].forEach((id) => {
  document.getElementById(id).addEventListener('change', updateExportCounter);
});

document.getElementById('btn-export-pdf').addEventListener('click', () => {
  const list = getExportFilteredQuestions();
  if (list.length === 0) { alert('Nenhuma questão corresponde aos filtros selecionados.'); return; }
  try {
    exportToPDFPrint(list, allReviews, { includeHistory: document.getElementById('exp-include-history').checked });
  } catch (err) { alert(err.message); }
});

document.getElementById('btn-export-word').addEventListener('click', () => {
  const list = getExportFilteredQuestions();
  if (list.length === 0) { alert('Nenhuma questão corresponde aos filtros selecionados.'); return; }
  exportToWord(list, allReviews, { includeHistory: document.getElementById('exp-include-history').checked });
  showToast('Arquivo Word OpenXML (.docx) gerado!');
});

document.getElementById('btn-export-excel').addEventListener('click', () => {
  const list = getExportFilteredQuestions();
  if (list.length === 0) { alert('Nenhuma questão corresponde aos filtros selecionados.'); return; }
  exportToExcel(list, allReviews);
  showToast('Planilha Excel OpenXML (.xlsx) multi-abas gerada!');
});

document.getElementById('btn-export-csv').addEventListener('click', () => {
  const list = getExportFilteredQuestions();
  if (list.length === 0) { alert('Nenhuma questão corresponde aos filtros selecionados.'); return; }
  exportToCSV(list);
  showToast('Arquivo CSV gerado!');
});

document.getElementById('btn-export-json-filtered').addEventListener('click', () => {
  const list = getExportFilteredQuestions();
  if (list.length === 0) { alert('Nenhuma questão corresponde aos filtros selecionados.'); return; }
  exportToJSON({ exportedAt: new Date().toISOString(), count: list.length, questions: list }, 'caderno-erros-filtrado');
  showToast('JSON filtrado exportado!');
});

document.getElementById('btn-backup-full').addEventListener('click', async () => {
  const backup = await exportFullBackupData();
  exportToJSON(backup, 'qconcursos-caderno-backup');
  await refreshAll();
  showToast('Backup completo salvo em JSON!');
});

document.getElementById('backup-file-input').addEventListener('change', async (e) => {
  const file = e.target.files && e.target.files[0];
  const preview = document.getElementById('backup-preview');
  const actions = document.getElementById('backup-restore-actions');
  pendingBackupObject = null;

  if (!file) {
    preview.style.display = 'none';
    actions.style.display = 'none';
    return;
  }

  try {
    const text = await file.text();
    const parsed = JSON.parse(text);
    const check = validateBackupObject(parsed);

    if (!check.valid) {
      preview.className = 'backup-preview err';
      preview.textContent = `Arquivo inválido: ${check.error}`;
      preview.style.display = 'block';
      actions.style.display = 'none';
      return;
    }

    pendingBackupObject = parsed;
    preview.className = 'backup-preview';
    preview.innerHTML = `
      <strong>Backup validado com sucesso!</strong> (Esquema v${check.summary.schemaVersion})<br/>
      Questões: <strong>${check.summary.questions}</strong>${check.summary.archivedQuestions ? ` (${check.summary.archivedQuestions} arquivada(s))` : ''} •
      Revisões: <strong>${check.summary.reviews}</strong> •
      Flashcards: <strong>${check.summary.flashcards}</strong><br/>
      Grupos Intercalados: <strong>${check.summary.interleavingGroups || 0}</strong> •
      Sessões: <strong>${check.summary.studySessions || 0}</strong> •
      Logs: <strong>${check.summary.activityLogs || 0}</strong>
      ${check.summary.exportedAt ? `<br/>Data do backup: ${formatDateTime(check.summary.exportedAt)}` : ''}
    `;
    preview.style.display = 'block';
    actions.style.display = 'flex';
  } catch (err) {
    preview.className = 'backup-preview err';
    preview.textContent = 'Não foi possível ler o arquivo JSON: ' + err.message;
    preview.style.display = 'block';
    actions.style.display = 'none';
  }
});

document.getElementById('btn-restore-merge').addEventListener('click', async () => {
  if (!pendingBackupObject) return;
  try {
    const res = await importFullBackupData(pendingBackupObject, 'merge');
    pendingBackupObject = null;
    document.getElementById('backup-file-input').value = '';
    document.getElementById('backup-preview').style.display = 'none';
    document.getElementById('backup-restore-actions').style.display = 'none';
    await refreshAll();
    showToast(`Importado: ${res.addedQuestions} nova(s), ${res.skippedDuplicates} duplicada(s), ${res.addedLogs || 0} log(s).`);
  } catch (err) { alert('Erro na importação: ' + err.message); }
});

document.getElementById('btn-restore-replace').addEventListener('click', async () => {
  if (!pendingBackupObject) return;
  if (!confirm('ATENÇÃO: Esta ação substituirá TODOS os dados atuais pelos dados do backup selecionado. Deseja continuar?')) return;
  try {
    const res = await importFullBackupData(pendingBackupObject, 'replace');
    pendingBackupObject = null;
    document.getElementById('backup-file-input').value = '';
    document.getElementById('backup-preview').style.display = 'none';
    document.getElementById('backup-restore-actions').style.display = 'none';
    await refreshAll();
    showToast(`Banco restaurado com ${res.addedQuestions} questão(ões)!`);
  } catch (err) { alert('Erro na restauração: ' + err.message); }
});

// Modal de questão + eventos
function openQuestionModal(question = null) {
  document.getElementById('modal-title').textContent = question ? 'Editar Questão' : 'Cadastrar Nova Questão';
  document.getElementById('q-id').value = question ? question.id : '';
  document.getElementById('q-original-id').value = question ? question.originalId || '' : '';
  document.getElementById('q-platform').value = question ? question.platform || 'qconcursos' : 'manual';
  document.getElementById('q-url').value = question ? question.url || '' : '';
  document.getElementById('q-discipline').value = question ? question.discipline || '' : '';
  document.getElementById('q-subject').value = question ? question.subject || '' : '';
  document.getElementById('q-board').value = question ? question.board || '' : '';
  document.getElementById('q-exam').value = question ? question.exam || '' : '';
  document.getElementById('q-role').value = question ? question.role || '' : '';
  document.getElementById('q-year').value = question ? question.year || '' : '';
  document.getElementById('q-enunciation').value = question ? question.enunciation || '' : '';
  document.getElementById('q-user-answer').value = question ? question.userAnswer || '' : '';
  document.getElementById('q-official-answer').value = question ? question.officialAnswer || '' : '';
  document.getElementById('q-result').value = question ? question.result || 'errou' : 'errou';
  document.getElementById('q-difficulty').value = question ? question.difficulty || 'media' : 'media';
  document.getElementById('q-error-type').value = question ? question.errorType || 'falta_conhecimento' : 'falta_conhecimento';
  document.getElementById('q-status').value = question ? question.status || 'pendente' : 'pendente';
  document.getElementById('q-confidence').value = question ? question.confidence || '' : '';
  const rec = (question && question.reconstruction) || {};
  document.getElementById('rec-thought').value = rec.thoughtProcess || '';
  document.getElementById('q-justification').value = rec.whyMissed || (question ? question.justification || '' : '');
  document.getElementById('rec-rule').value = rec.correctRule || '';
  document.getElementById('rec-legal').value = rec.legalBasis || '';
  document.getElementById('rec-juris').value = rec.jurisprudence || '';
  document.getElementById('rec-confused').value = rec.confusedInstitute || '';
  document.getElementById('rec-distinction').value = rec.distinction || '';
  document.getElementById('rec-thumb').value = rec.ruleOfThumb || '';
  document.getElementById('q-notes').value = question ? question.notes || '' : '';
  const tagsSet = new Set(question && Array.isArray(question.errorTags) ? question.errorTags : (question && question.errorType ? [question.errorType] : []));
  const grid = document.getElementById('q-error-tags-grid');
  if (grid) {
    grid.innerHTML = ALL_ERROR_TYPES.map((t) => `<label class="tag-option"><input type="checkbox" class="q-tag-cb" value="${t.value}" ${tagsSet.has(t.value) ? 'checked' : ''} /><span>${t.label}</span></label>`).join('');
  }
  document.getElementById('question-modal').classList.add('open');
}

async function refreshAll() {
  const showArchEl = document.getElementById('filter-show-archived');
  const includeArchived = Boolean(showArchEl && showArchEl.checked);
  [allQuestions, allReviews, allFlashcards, allStudySessions, allInterleavingGroups] = await Promise.all([getAllQuestions({ includeArchived }), getAllReviews(), getAllFlashcards(), getAllStudySessions(), getAllInterleavingGroups()]);
  populateFilterOptions();
  await renderDashboard();
  applyFiltersAndRender();
  renderReviewsView();
  renderFlashcardsView();
  renderAnalyticsView();
  updateExportCounter();
  await renderCloudStatus();
}

async function renderCloudStatus() {
  const cfg = await getCloudConfig();
  const badge = document.getElementById('sidebar-cloud-badge');
  const box = document.getElementById('cloud-status-box');
  const txt = document.getElementById('cloud-status-text');
  const discBtn = document.getElementById('btn-cloud-disconnect');

  if (document.getElementById('cloud-supabase-url') && !document.getElementById('cloud-supabase-url').value && cfg.supabaseUrl) {
    document.getElementById('cloud-supabase-url').value = cfg.supabaseUrl;
  }
  if (document.getElementById('cloud-supabase-key') && !document.getElementById('cloud-supabase-key').value && cfg.supabaseAnonKey) {
    document.getElementById('cloud-supabase-key').value = cfg.supabaseAnonKey;
  }
  if (document.getElementById('cloud-email') && !document.getElementById('cloud-email').value && cfg.userEmail) {
    document.getElementById('cloud-email').value = cfg.userEmail;
  }
  if (document.getElementById('cloud-auto-sync')) {
    document.getElementById('cloud-auto-sync').checked = cfg.autoSync !== false;
  }

  if (cfg.enabled && cfg.userId) {
    if (discBtn) discBtn.style.display = 'inline-flex';
    const isErr = cfg.lastSyncStatus === 'error' || cfg.lastSyncStatus === 'auth_expired';
    if (badge) {
      badge.className = `cloud-badge ${isErr ? 'error' : 'synced'}`;
      badge.textContent = isErr ? 'Nuvem: Atenção' : `Nuvem: ${cfg.userEmail || 'Conectado'}`;
    }
    if (box) box.className = `cloud-status-card ${isErr ? 'error' : 'synced'}`;
    if (txt) {
      const when = cfg.lastSyncAt ? ` (Última: ${formatDateTime(cfg.lastSyncAt)})` : '';
      txt.textContent = `${cfg.lastSyncMessage || 'Conectado'}${when}`;
    }
  } else {
    if (discBtn) discBtn.style.display = 'none';
    if (badge) {
      badge.className = 'cloud-badge';
      badge.textContent = 'Nuvem: Local apenas';
    }
    if (box) box.className = 'cloud-status-card';
    if (txt) txt.textContent = cfg.lastSyncMessage || 'Não configurada (modo local ativo).';
  }
}

async function runCloudSyncAndRefresh(silent = false) {
  const res = await syncWithSupabase({ silent });
  if (res && res.ok) {
    if (res.pulled > 0) {
      await refreshAll();
    } else {
      await renderCloudStatus();
    }
    if (!silent) showToast(res.message || 'Sincronização concluída!');
  } else if (res && !res.skipped && !silent) {
    await renderCloudStatus();
    alert('Erro na sincronização: ' + (res.error || 'Falha desconhecida.'));
  }
}

document.getElementById('btn-refresh-all').addEventListener('click', async () => { await refreshAll(); showToast('Dados atualizados!'); });
document.getElementById('btn-new-question').addEventListener('click', () => openQuestionModal(null));
document.getElementById('btn-new-question-top').addEventListener('click', () => openQuestionModal(null));
document.getElementById('modal-close').addEventListener('click', () => document.getElementById('question-modal').classList.remove('open'));
document.getElementById('modal-cancel').addEventListener('click', () => document.getElementById('question-modal').classList.remove('open'));

document.getElementById('question-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const id = document.getElementById('q-id').value;
  const payload = {
    id: id || undefined,
    originalId: document.getElementById('q-original-id').value.trim(),
    platform: document.getElementById('q-platform').value,
    url: document.getElementById('q-url').value.trim(),
    discipline: document.getElementById('q-discipline').value.trim(),
    subject: document.getElementById('q-subject').value.trim(),
    board: document.getElementById('q-board').value.trim(),
    exam: document.getElementById('q-exam').value.trim(),
    role: document.getElementById('q-role').value.trim(),
    year: document.getElementById('q-year').value.trim(),
    enunciation: document.getElementById('q-enunciation').value.trim(),
    userAnswer: document.getElementById('q-user-answer').value.trim(),
    officialAnswer: document.getElementById('q-official-answer').value.trim(),
    result: document.getElementById('q-result').value,
    difficulty: document.getElementById('q-difficulty').value,
    confidence: document.getElementById('q-confidence').value,
    errorType: document.getElementById('q-error-type').value,
    errorTags: Array.from(new Set([
      document.getElementById('q-error-type').value,
      ...Array.from(document.querySelectorAll('.q-tag-cb:checked')).map((el) => el.value)
    ].filter(Boolean))),
    status: document.getElementById('q-status').value,
    justification: document.getElementById('q-justification').value.trim(),
    reconstruction: {
      thoughtProcess: document.getElementById('rec-thought').value.trim(),
      whyMissed: document.getElementById('q-justification').value.trim(),
      correctRule: document.getElementById('rec-rule').value.trim(),
      legalBasis: document.getElementById('rec-legal').value.trim(),
      jurisprudence: document.getElementById('rec-juris').value.trim(),
      confusedInstitute: document.getElementById('rec-confused').value.trim(),
      distinction: document.getElementById('rec-distinction').value.trim(),
      ruleOfThumb: document.getElementById('rec-thumb').value.trim()
    },
    notes: document.getElementById('q-notes').value.trim()
  };
  const res = await saveQuestion(payload, { allowUpdate: Boolean(id), captureSource: 'manual' });
  if (res.status === 'duplicate') { alert('Já existe uma questão com este ID ou enunciado.'); return; }
  document.getElementById('question-modal').classList.remove('open');
  await refreshAll();
  showToast(id ? 'Questão atualizada!' : 'Questão cadastrada!');
});

['filter-search', 'filter-discipline', 'filter-subject', 'filter-board', 'filter-exam', 'filter-error-type', 'filter-difficulty', 'filter-period', 'filter-sort'].forEach((id) => {
  document.getElementById(id).addEventListener('input', applyFiltersAndRender);
  document.getElementById(id).addEventListener('change', applyFiltersAndRender);
});

document.getElementById('btn-clear-filters').addEventListener('click', () => {
  ['filter-search', 'filter-discipline', 'filter-subject', 'filter-board', 'filter-exam', 'filter-error-type', 'filter-difficulty', 'filter-period'].forEach((id) => { document.getElementById(id).value = ''; });
  document.getElementById('filter-sort').value = 'newest';
  applyFiltersAndRender();
});

document.getElementById('select-all-visible').addEventListener('change', (e) => {
  if (e.target.checked) filteredQuestions.forEach((q) => selectedIds.add(q.id));
  else filteredQuestions.forEach((q) => selectedIds.delete(q.id));
  renderQuestionsList();
});

document.getElementById('btn-bulk-delete').addEventListener('click', async () => {
  if (selectedIds.size === 0) return;
  if (!confirm(`Arquivar ${selectedIds.size} questão(ões)? O histórico de revisões e estatísticas será preservado.`)) return;
  await archiveQuestionsBulk(Array.from(selectedIds));
  selectedIds.clear();
  await refreshAll();
  showToast('Questões arquivadas (histórico preservado)!');
});

document.addEventListener('click', async (e) => {
  const cb = e.target.closest('.q-select-cb');
  if (cb) { if (cb.checked) selectedIds.add(cb.dataset.id); else selectedIds.delete(cb.dataset.id); updateBulkUI(); return; }
  const revBtn = e.target.closest('.btn-start-review');
  if (revBtn) { const q = allQuestions.find((i) => i.id === revBtn.dataset.id); if (q) openReviewModal(q); return; }
  const fcBtn = e.target.closest('.btn-to-flashcard');
  if (fcBtn) { const q = allQuestions.find((i) => i.id === fcBtn.dataset.id); if (q) openFlashcardModal(null, q); return; }
  const editBtn = e.target.closest('.btn-edit');
  if (editBtn) { const q = allQuestions.find((i) => i.id === editBtn.dataset.id); if (q) openQuestionModal(q); return; }
  const delBtn = e.target.closest('.btn-delete');
  if (delBtn) {
    if (!confirm('Arquivar esta questão? O histórico de revisões e estatísticas permanecerá íntegro.')) return;
    await archiveQuestion(delBtn.dataset.id); selectedIds.delete(delBtn.dataset.id); await refreshAll(); showToast('Questão arquivada!'); return;
  }
  const restBtn = e.target.closest('.btn-restore-arch');
  if (restBtn) { await restoreArchivedQuestion(restBtn.dataset.id); await refreshAll(); showToast('Questão restaurada do arquivo!'); return; }
  const editFc = e.target.closest('.btn-edit-fc');
  if (editFc) { const fc = allFlashcards.find((i) => i.id === editFc.dataset.id); if (fc) openFlashcardModal(fc, null); return; }
  const delFc = e.target.closest('.btn-del-fc');
  if (delFc) { if (!confirm('Excluir este flashcard definitivamente?')) return; await deleteFlashcard(delFc.dataset.id); await refreshAll(); showToast('Flashcard excluído!'); }
});

function getSessionPlannerOptions() {
  const igId = document.getElementById('sess-interleaving-group')?.value || '';
  const interleavingGroup = allInterleavingGroups.find((g) => g.id === igId) || null;
  return {
    mode: document.getElementById('sess-mode').value,
    interleavingGroup,
    discipline: document.getElementById('sess-discipline').value,
    subject: document.getElementById('sess-subject').value,
    limit: Number(document.getElementById('sess-limit').value || 10)
  };
}

function updateSessionPlannerPreview() {
  const opts = getSessionPlannerOptions();
  document.getElementById('sess-interleaving-wrap').style.display = opts.mode === 'intercalada' ? 'flex' : 'none';
  document.getElementById('sess-discipline-wrap').style.display = opts.mode === 'disciplina' ? 'flex' : 'none';
  document.getElementById('sess-subject-wrap').style.display = opts.mode === 'assunto' ? 'flex' : 'none';
  const plan = buildStudySessionPlan(allQuestions, allReviews, opts);
  document.getElementById('session-candidates-info').textContent =
    `${plan.queue.length} questão(ões) na fila (${plan.totalCandidates} elegível(is))`;
}

['sess-mode', 'sess-interleaving-group', 'sess-discipline', 'sess-subject', 'sess-limit'].forEach((id) => {
  const el = document.getElementById(id);
  if (el) el.addEventListener('change', updateSessionPlannerPreview);
});

async function finalizeSmartSession() {
  if (!activeSmartSession) return;
  const completed = activeSmartSession;
  activeSmartSession = null;
  document.getElementById('review-modal').classList.remove('open');

  if (completed.results.length === 0) {
    showToast('Sessão encerrada sem respostas registradas.');
    await refreshAll();
    return;
  }

  const summary = buildSessionSummary(completed.results, {
    mode: completed.mode,
    modeLabel: completed.modeLabel
  });
  await saveStudySession(summary);
  await refreshAll();

  document.getElementById('sum-mode-label').textContent = summary.modeLabel;
  document.getElementById('sum-answered').textContent = summary.answeredCount;
  document.getElementById('sum-hits').textContent = summary.hits;
  document.getElementById('sum-misses').textContent = summary.misses;
  document.getElementById('sum-doubts').textContent = summary.doubts;
  document.getElementById('sum-confidence').textContent = summary.avgConfidence
    ? `${summary.avgConfidence}/3 (${summary.avgConfidenceLabel})`
    : '—';

  renderBarList(
    'sum-weak-subjects',
    summary.weakSubjects.map((w) => ({ label: w.label, count: w.count, display: `${w.count} atenção` })),
    'danger'
  );

  document.getElementById('sum-next-reviews').innerHTML = summary.nextReviews
    .map((nr) => `
      <li class="log-item">
        <span><strong>${escapeHtml(nr.originalId)}</strong> • ${escapeHtml(nr.discipline)}${nr.subject ? ' (' + escapeHtml(nr.subject) + ')' : ''} — <em>${escapeHtml(RATING_LABELS[nr.rating] || nr.rating)}</em></span>
        <span class="log-time"><strong>${escapeHtml(nr.intervalLabel)}</strong> (${formatDate(nr.nextReviewDate)})</span>
      </li>
    `).join('');

  document.getElementById('session-summary-modal').classList.add('open');
}

document.getElementById('sum-modal-close').addEventListener('click', () => document.getElementById('session-summary-modal').classList.remove('open'));
document.getElementById('sum-modal-ok').addEventListener('click', () => document.getElementById('session-summary-modal').classList.remove('open'));

document.getElementById('btn-start-smart-session').addEventListener('click', () => {
  const opts = getSessionPlannerOptions();
  if (opts.mode === 'intercalada' && !opts.interleavingGroup) { alert('Selecione um grupo de prática intercalada para iniciar a sessão.'); return; }
  if (opts.mode === 'disciplina' && !opts.discipline) { alert('Selecione uma disciplina para iniciar a sessão.'); return; }
  if (opts.mode === 'assunto' && !opts.subject) { alert('Selecione um assunto para iniciar a sessão.'); return; }

  const plan = buildStudySessionPlan(allQuestions, allReviews, opts);
  if (plan.queue.length === 0) {
    alert('Nenhuma questão elegível encontrada para os critérios desta sessão.');
    return;
  }

  activeSmartSession = {
    mode: plan.mode,
    modeLabel: plan.modeLabel,
    queue: plan.queue.map((item) => item.question),
    index: 0,
    results: []
  };
  openReviewModal(activeSmartSession.queue[0]);
});

document.getElementById('btn-finish-session-early').addEventListener('click', finalizeSmartSession);

document.getElementById('rev-modal-close').addEventListener('click', () => {
  if (activeSmartSession) {
    finalizeSmartSession();
    return;
  }
  document.getElementById('review-modal').classList.remove('open');
});

function updateSRSButtonPreviews() {
  if (!activeReviewQuestion || !activeReviewConfidence) return;
  const intervals = getConfiguredIntervals();
  const requiredStreak = Number(document.getElementById('cfg-consolidation').value || DEFAULT_CONSOLIDATION_STREAK);
  const perceivedDifficulty = document.getElementById('rev-perceived-diff').value || 'media';
  const qRevs = allReviews.filter((r) => r.questionId === activeReviewQuestion.id);

  for (const r of ['novamente', 'dificil', 'bom', 'facil']) {
    const sim = computeNextReviewState(activeReviewQuestion, r, {
      intervals,
      requiredStreak,
      confidence: activeReviewConfidence,
      perceivedDifficulty,
      reviewHistory: qRevs
    });
    const el = document.getElementById(`srs-preview-${r}`);
    if (el) el.textContent = sim.intervalLabel;
  }
}

document.getElementById('rev-perceived-diff').addEventListener('change', updateSRSButtonPreviews);

document.querySelectorAll('#rev-confidence-group .conf-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    if (activeReviewRevealed) return;
    activeReviewConfidence = btn.dataset.conf;
    document.querySelectorAll('#rev-confidence-group .conf-btn').forEach((b) => b.classList.remove('selected'));
    btn.classList.add('selected');
    document.getElementById('rev-validation-msg').textContent = '';
  });
});

document.getElementById('btn-reveal-answer').addEventListener('click', () => {
  if (!activeReviewQuestion) return;
  const msgEl = document.getElementById('rev-validation-msg');
  const hasAlternatives = Array.isArray(activeReviewQuestion.alternatives) && activeReviewQuestion.alternatives.length > 0;
  let attempt = '';

  if (hasAlternatives) {
    const chosenInput = document.querySelector('input[name="rev-choice"]:checked');
    attempt = chosenInput ? chosenInput.value.trim() : '';
  } else {
    attempt = document.getElementById('rev-free-answer').value.trim();
  }

  if (!attempt) {
    msgEl.textContent = hasAlternatives
      ? 'Selecione uma alternativa antes de revelar o gabarito.'
      : 'Escreva sua resposta livre antes de revelar o gabarito.';
    return;
  }
  if (!activeReviewConfidence) {
    msgEl.textContent = 'Declare seu nível de confiança (Baixa, Média ou Alta) antes de revelar o gabarito.';
    return;
  }

  msgEl.textContent = '';
  activeReviewAttempt = attempt;
  activeReviewRevealed = true;

  document.querySelectorAll('#rev-confidence-group .conf-btn').forEach((b) => { b.disabled = true; });
  document.getElementById('btn-reveal-answer').style.display = 'none';

  const cmpBox = document.getElementById('rev-comparison-box');
  const official = (activeReviewQuestion.officialAnswer || '').trim();
  if (hasAlternatives && official) {
    const normAttempt = attempt.toUpperCase();
    const normOfficial = official.toUpperCase();
    const isMatch = normAttempt === normOfficial ||
      (normAttempt === 'C' && normOfficial === 'CERTO') ||
      (normAttempt === 'E' && normOfficial === 'ERRADO') ||
      (normAttempt === 'CERTO' && normOfficial === 'C') ||
      (normAttempt === 'ERRADO' && normOfficial === 'E');
    cmpBox.className = `ar-compare-box ${isMatch ? 'match' : 'mismatch'}`;
    cmpBox.innerHTML = isMatch
      ? `<strong>Correspondência:</strong> Sua tentativa (<strong>${escapeHtml(attempt)}</strong>) coincide com o gabarito oficial (<strong>${escapeHtml(official)}</strong>). Confiança declarada: <strong>${CONFIDENCE_LABELS[activeReviewConfidence]}</strong>.`
      : `<strong>Divergência:</strong> Sua tentativa foi <strong>${escapeHtml(attempt)}</strong>, mas o gabarito oficial é <strong>${escapeHtml(official)}</strong>. Confiança declarada: <strong>${CONFIDENCE_LABELS[activeReviewConfidence]}</strong>.`;
  } else {
    cmpBox.className = 'ar-compare-box neutral';
    cmpBox.innerHTML = `<strong>Sua resposta registrada:</strong> ${escapeHtml(attempt)} • <strong>Confiança declarada:</strong> ${CONFIDENCE_LABELS[activeReviewConfidence]}. Compare com o gabarito abaixo.`;
  }

  updateSRSButtonPreviews();
  document.getElementById('rev-answer-panel').style.display = 'block';
  document.getElementById('rev-post-reveal-block').style.display = 'flex';
});

document.querySelectorAll('.srs-4-grid button').forEach((btn) => {
  btn.addEventListener('click', async () => {
    if (!activeReviewQuestion || !activeReviewRevealed || !activeReviewConfidence) {
      document.getElementById('rev-validation-msg').textContent = 'Registre sua tentativa e confiança antes de concluir a revisão.';
      return;
    }
    const rating = btn.dataset.rating;
    const intervals = getConfiguredIntervals();
    const requiredStreak = Number(document.getElementById('cfg-consolidation').value || DEFAULT_CONSOLIDATION_STREAK);
    const perceivedDifficulty = document.getElementById('rev-perceived-diff').value || 'media';
    const qRevs = allReviews.filter((r) => r.questionId === activeReviewQuestion.id);

    const srsUpdate = computeNextReviewState(activeReviewQuestion, rating, {
      intervals,
      requiredStreak,
      confidence: activeReviewConfidence,
      perceivedDifficulty,
      reviewHistory: qRevs
    });

    await recordQuestionReview({
      question: activeReviewQuestion,
      outcome: srsUpdate.outcome,
      rating,
      perceivedDifficulty,
      chosenAnswer: activeReviewAttempt,
      confidence: activeReviewConfidence,
      notes: document.getElementById('rev-notes').value.trim(),
      srsUpdate
    });

    if (activeSmartSession) {
      activeSmartSession.results.push({
        questionId: activeReviewQuestion.id,
        originalId: activeReviewQuestion.originalId,
        discipline: activeReviewQuestion.discipline,
        subject: activeReviewQuestion.subject,
        rating,
        confidence: activeReviewConfidence,
        intervalLabel: srsUpdate.intervalLabel,
        nextReviewDate: srsUpdate.nextReviewDate
      });

      activeSmartSession.index += 1;
      if (activeSmartSession.index < activeSmartSession.queue.length) {
        await refreshAll();
        const nextQ = allQuestions.find((q) => q.id === activeSmartSession.queue[activeSmartSession.index].id)
          || activeSmartSession.queue[activeSmartSession.index];
        openReviewModal(nextQ);
        showToast(`Registrado (${RATING_LABELS[rating]}) → ${srsUpdate.intervalLabel}`);
        return;
      } else {
        activeReviewQuestion = null;
        activeReviewRevealed = false;
        activeReviewConfidence = '';
        activeReviewAttempt = '';
        await finalizeSmartSession();
        return;
      }
    }

    document.getElementById('review-modal').classList.remove('open');
    activeReviewQuestion = null;
    activeReviewRevealed = false;
    activeReviewConfidence = '';
    activeReviewAttempt = '';
    await refreshAll();
    showToast(`Revisão adaptativa salva! Próximo passo: ${srsUpdate.intervalLabel}`);
  });
});

// --- EVENTOS: PRÁTICA INTERCALADA (FASE 5) ---
function openInterleavingModal(group = null) {
  document.getElementById('ig-modal-title').textContent = group ? 'Editar Grupo Intercalado' : 'Novo Grupo de Prática Intercalada';
  document.getElementById('ig-id').value = group ? group.id : '';
  document.getElementById('ig-name').value = group ? group.name || '' : '';
  document.getElementById('ig-discipline').value = group ? group.discipline || '' : '';
  document.getElementById('ig-concepts').value = group && Array.isArray(group.concepts) ? group.concepts.join(', ') : '';
  document.getElementById('ig-goal').value = group ? group.pedagogicalGoal || '' : '';
  document.getElementById('ig-enabled').checked = group ? group.enabled !== false : true;
  document.getElementById('interleaving-modal').classList.add('open');
}

document.getElementById('btn-new-ig-group').addEventListener('click', () => openInterleavingModal(null));
document.getElementById('ig-modal-close').addEventListener('click', () => document.getElementById('interleaving-modal').classList.remove('open'));
document.getElementById('ig-modal-cancel').addEventListener('click', () => document.getElementById('interleaving-modal').classList.remove('open'));

document.getElementById('interleaving-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const id = document.getElementById('ig-id').value;
    const existing = allInterleavingGroups.find((g) => g.id === id);
    const concepts = document.getElementById('ig-concepts').value.split(',').map((s) => s.trim()).filter(Boolean);
    await saveInterleavingGroup({
      ...(existing || {}),
      id: id || undefined,
      name: document.getElementById('ig-name').value.trim(),
      discipline: document.getElementById('ig-discipline').value.trim(),
      concepts,
      pedagogicalGoal: document.getElementById('ig-goal').value.trim(),
      enabled: document.getElementById('ig-enabled').checked
    });
    document.getElementById('interleaving-modal').classList.remove('open');
    await refreshAll();
    showToast('Grupo de prática intercalada salvo!');
  } catch (err) {
    alert(err.message);
  }
});

document.addEventListener('click', async (e) => {
  const tplBtn = e.target.closest('.btn-add-ig-tpl');
  if (tplBtn) {
    const tpl = LEGAL_INTERLEAVING_TEMPLATES.find((t) => t.templateId === tplBtn.dataset.tpl);
    if (!tpl) return;
    await saveInterleavingGroup(tpl);
    await refreshAll();
    showToast(`Grupo "${tpl.name}" adicionado!`);
    return;
  }
  const runIg = e.target.closest('.btn-run-ig');
  if (runIg) {
    const group = allInterleavingGroups.find((g) => g.id === runIg.dataset.id);
    if (!group) return;
    document.getElementById('sess-mode').value = 'intercalada';
    updateSessionPlannerPreview();
    document.getElementById('sess-interleaving-group').value = group.id;
    updateSessionPlannerPreview();
    document.getElementById('btn-start-smart-session').click();
    return;
  }
  const editIg = e.target.closest('.btn-edit-ig');
  if (editIg) {
    const group = allInterleavingGroups.find((g) => g.id === editIg.dataset.id);
    if (group) openInterleavingModal(group);
    return;
  }
  const delIg = e.target.closest('.btn-del-ig');
  if (delIg) {
    if (!confirm('Remover este grupo de prática intercalada? Suas questões não serão afetadas.')) return;
    await deleteInterleavingGroup(delIg.dataset.id);
    await refreshAll();
    showToast('Grupo removido!');
  }
});

// --- EVENTOS: FLASHCARDS INTELIGENTES (FASE 5) ---
['fc-filter-search', 'fc-filter-type', 'fc-filter-scope'].forEach((id) => {
  const el = document.getElementById(id);
  if (el) {
    el.addEventListener('input', renderFlashcardsView);
    el.addEventListener('change', renderFlashcardsView);
  }
});

document.getElementById('fc-front').addEventListener('input', updateFlashcardCharHint);

document.getElementById('btn-fc-regenerate-draft').addEventListener('click', () => {
  if (!prefillSourceQuestion) return;
  const chosenType = document.getElementById('fc-card-type').value;
  const draft = buildSmartFlashcardDraft(prefillSourceQuestion, chosenType);
  document.getElementById('fc-front').value = draft.front;
  document.getElementById('fc-back').value = draft.back;
  updateFlashcardCharHint();
});

document.getElementById('btn-new-flashcard').addEventListener('click', () => openFlashcardModal(null, null));
document.getElementById('fc-modal-close').addEventListener('click', () => document.getElementById('flashcard-modal').classList.remove('open'));
document.getElementById('fc-modal-cancel').addEventListener('click', () => document.getElementById('flashcard-modal').classList.remove('open'));
document.getElementById('flashcard-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const existingId = document.getElementById('fc-id').value;
  const existing = allFlashcards.find((c) => c.id === existingId);
  await saveFlashcard({
    ...(existing || {}),
    id: existingId || undefined,
    questionId: document.getElementById('fc-question-id').value,
    sourceResult: document.getElementById('fc-source-result').value,
    cardType: document.getElementById('fc-card-type').value,
    discipline: document.getElementById('fc-discipline').value.trim(),
    subject: document.getElementById('fc-subject').value.trim(),
    front: document.getElementById('fc-front').value.trim(),
    back: document.getElementById('fc-back').value.trim()
  });
  document.getElementById('flashcard-modal').classList.remove('open');
  await refreshAll();
  showToast('Flashcard salvo!');
});

document.getElementById('btn-start-fc-study').addEventListener('click', () => {
  const pool = getFilteredFlashcards();
  if (pool.length === 0) { alert('Nenhum flashcard disponível para estudar com os filtros atuais.'); return; }
  const now = Date.now();
  const due = pool.filter((c) => !c.nextReviewDate || new Date(c.nextReviewDate).getTime() <= now);
  studyQueue = due.length > 0 ? due : [...pool];
  studyIndex = 0;
  renderStudyCard();
});

document.querySelectorAll('#fc-confidence-group .conf-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    if (fcStudyFlipped) return;
    fcStudyConfidence = btn.dataset.fcconf;
    document.querySelectorAll('#fc-confidence-group .conf-btn').forEach((b) => b.classList.remove('selected'));
    btn.classList.add('selected');
    document.getElementById('fc-study-msg').textContent = '';
  });
});

document.getElementById('fc-study-difficulty').addEventListener('change', updateFlashcardSRSPreviews);

document.getElementById('btn-fc-flip').addEventListener('click', () => {
  const card = studyQueue[studyIndex];
  if (!card) return;
  const attempt = document.getElementById('fc-study-attempt').value.trim();
  const msgEl = document.getElementById('fc-study-msg');
  if (!attempt) {
    msgEl.textContent = 'Registre sua tentativa de resposta antes de virar o cartão.';
    return;
  }
  if (!fcStudyConfidence) {
    msgEl.textContent = 'Selecione seu nível de confiança (Baixa, Média ou Alta) antes de virar o cartão.';
    return;
  }

  msgEl.textContent = '';
  fcStudyAttempt = attempt;
  fcStudyFlipped = true;
  document.querySelectorAll('#fc-confidence-group .conf-btn').forEach((b) => { b.disabled = true; });

  document.getElementById('fc-face-label').textContent = 'VERSO • RESPOSTA OFICIAL';
  document.getElementById('fc-study-content').textContent = card.back;
  document.getElementById('fc-attempt-compare').innerHTML =
    `<strong>Sua tentativa registrada:</strong> ${escapeHtml(fcStudyAttempt)} • <strong>Confiança declarada:</strong> ${CONFIDENCE_LABELS[fcStudyConfidence]}`;

  updateFlashcardSRSPreviews();
  document.getElementById('fc-pre-flip-box').style.display = 'none';
  document.getElementById('fc-post-flip-box').style.display = 'flex';
});

document.getElementById('btn-fc-exit').addEventListener('click', () => { document.getElementById('fc-study-area').style.display = 'none'; });
document.querySelectorAll('#fc-rating-btns button').forEach((btn) => {
  btn.addEventListener('click', async () => {
    const card = studyQueue[studyIndex];
    if (!card || !fcStudyFlipped || !fcStudyConfidence) return;
    const rating = btn.dataset.fcrating;
    const intervals = getConfiguredIntervals();
    const perceivedDifficulty = document.getElementById('fc-study-difficulty').value || 'media';
    const next = computeNextFlashcardState(card, rating, {
      intervals,
      confidence: fcStudyConfidence,
      perceivedDifficulty
    });
    const history = Array.isArray(card.reviewHistory) ? [...card.reviewHistory] : [];
    history.unshift({
      reviewedAt: new Date().toISOString(),
      attempt: fcStudyAttempt,
      confidence: fcStudyConfidence,
      difficulty: perceivedDifficulty,
      rating,
      intervalLabel: next.intervalLabel
    });
    await saveFlashcard({ ...card, ...next, reviewHistory: history });
    studyIndex += 1;
    renderStudyCard();
  });
});


// --- EVENTOS: NUVEM & PWA (v2.1.0) ---
const sidebarCloudBadge = document.getElementById('sidebar-cloud-badge');
if (sidebarCloudBadge) {
  sidebarCloudBadge.addEventListener('click', () => {
    const cloudNav = document.querySelector('.nav-btn[data-view="cloud"]');
    if (cloudNav) cloudNav.click();
  });
}

const cloudAutoCb = document.getElementById('cloud-auto-sync');
if (cloudAutoCb) {
  cloudAutoCb.addEventListener('change', async (e) => {
    await saveCloudConfig({ autoSync: Boolean(e.target.checked) });
    showToast('Preferência de sincronização automática salva.');
  });
}

document.getElementById('btn-cloud-signup').addEventListener('click', async () => {
  try {
    const res = await signUpSupabaseAccount({
      supabaseUrl: document.getElementById('cloud-supabase-url').value,
      supabaseAnonKey: document.getElementById('cloud-supabase-key').value,
      email: document.getElementById('cloud-email').value,
      password: document.getElementById('cloud-password').value
    });
    await renderCloudStatus();
    if (res.needsEmailConfirmation) {
      alert('Cadastro iniciado! Verifique sua caixa de e-mail para confirmar o link e depois clique em "Entrar e Conectar".');
    } else {
      showToast('Conta criada! Sincronizando dados...');
      await runCloudSyncAndRefresh(false);
    }
  } catch (err) {
    alert(err.message);
  }
});

document.getElementById('btn-cloud-signin').addEventListener('click', async () => {
  try {
    await signInSupabaseAccount({
      supabaseUrl: document.getElementById('cloud-supabase-url').value,
      supabaseAnonKey: document.getElementById('cloud-supabase-key').value,
      email: document.getElementById('cloud-email').value,
      password: document.getElementById('cloud-password').value
    });
    await renderCloudStatus();
    showToast('Conectado! Sincronizando seus dados...');
    await runCloudSyncAndRefresh(false);
  } catch (err) {
    alert(err.message);
  }
});

document.getElementById('btn-cloud-disconnect').addEventListener('click', async () => {
  if (!confirm('Desconectar a conta da nuvem neste dispositivo? Seus dados locais no navegador serão mantidos.')) return;
  await disconnectCloudAccount();
  await renderCloudStatus();
  showToast('Conta desconectada.');
});

document.getElementById('btn-cloud-sync-now').addEventListener('click', async () => {
  await runCloudSyncAndRefresh(false);
});

const hmFilter = document.getElementById('heatmap-discipline-filter');
if (hmFilter) hmFilter.addEventListener('change', renderHeatmapOnly);
const archCb = document.getElementById('filter-show-archived');
if (archCb) archCb.addEventListener('change', refreshAll);
(async () => {
  await refreshAll();
  const cfg = await getCloudConfig();
  if (cfg && cfg.enabled && cfg.autoSync) {
    await runCloudSyncAndRefresh(true);
  }
})();
