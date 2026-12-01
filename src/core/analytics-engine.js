// src/core/analytics-engine.js — v2.0.0-fase6
// Motor analítico metodológico:
// - Retenção real ao longo do tempo e erros recorrentes (Dashboard)
// - Mapa de Calor com amostra mínima, separação entre desempenho recente vs. retenção espaçada e estado "Dados insuficientes"
// - Diagnóstico Jurídico especializado (7 categorias jurídicas, disciplinas e institutos confundidos)

import { LEGAL_ERROR_TYPES, ERROR_TYPE_MAP } from './taxonomy.js';

export const MIN_HEATMAP_OBSERVATIONS = 3;

const LEGAL_TYPE_SET = new Set(LEGAL_ERROR_TYPES.map((t) => t.value));

function getQuestionErrorTags(q) {
  if (Array.isArray(q.errorTags) && q.errorTags.length > 0) {
    return Array.from(new Set(q.errorTags.filter(Boolean)));
  }
  return q.errorType ? [q.errorType] : [];
}

function outcomeToProportion(outcome) {
  if (outcome === 'acertou_seguranca') return 1.0;
  if (outcome === 'acertou_duvida') return 0.5;
  return 0.0; // 'errou'
}

/**
 * Calcula indicadores avançados para o Dashboard:
 * - Erros recorrentes (lapseCount >= 1 ou >= 2 erros no histórico)
 * - Taxa de retenção real (aproveitamento em revisões espaçadas após erro/cadastro inicial)
 * - Curva de retenção por estágio SRS (D+1, D+3, D+7, D+14, D+30+)
 * - Ranking das questões/assuntos com maior reincidência
 */
export function computeDashboardAnalytics(questions = [], reviews = []) {
  const activeQuestions = questions.filter((q) => !q.archived);
  const reviewsByQ = new Map();
  for (const r of reviews) {
    if (!r || !r.questionId) continue;
    if (!reviewsByQ.has(r.questionId)) reviewsByQ.set(r.questionId, []);
    reviewsByQ.get(r.questionId).push(r);
  }

  // Ordenar revisões de cada questão da mais antiga para a mais recente
  for (const list of reviewsByQ.values()) {
    list.sort((a, b) => new Date(a.reviewedAt || 0) - new Date(b.reviewedAt || 0));
  }

  // 1. Erros recorrentes
  const recurrentQuestions = [];
  let highConfErrorCount = 0;

  for (const q of activeQuestions) {
    const qRevs = reviewsByQ.get(q.id) || [];
    const reviewMisses = qRevs.filter((r) => r.outcome === 'errou').length;
    const lapses = Number(q.lapseCount || 0);
    const totalMisses = (q.result === 'errou' ? 1 : 0) + reviewMisses;
    const isRecurrent = lapses >= 1 || reviewMisses >= 1 && q.result === 'errou' || totalMisses >= 2;

    const hasHighConfMiss =
      (q.result === 'errou' && q.confidence === 'alta') ||
      qRevs.some((r) => r.outcome === 'errou' && r.confidence === 'alta');
    if (hasHighConfMiss) highConfErrorCount += 1;

    if (isRecurrent) {
      recurrentQuestions.push({
        id: q.id,
        originalId: q.originalId || 'Manual',
        discipline: q.discipline || 'Sem disciplina',
        subject: q.subject || 'Assunto geral',
        totalMisses,
        lapses: Math.max(lapses, reviewMisses),
        hasHighConfMiss,
        status: q.status
      });
    }
  }

  recurrentQuestions.sort((a, b) => {
    if (b.lapses !== a.lapses) return b.lapses - a.lapses;
    return b.totalMisses - a.totalMisses;
  });

  // 2. Taxa de retenção real (revisões espaçadas efetivas)
  const validReviews = reviews.filter((r) => r && ['errou', 'acertou_duvida', 'acertou_seguranca'].includes(r.outcome));
  const retainedReviews = validReviews.filter((r) => r.outcome === 'acertou_seguranca').length;
  const partialReviews = validReviews.filter((r) => r.outcome === 'acertou_duvida').length;
  const retentionRate = validReviews.length > 0
    ? Math.round(((retainedReviews + partialReviews * 0.5) / validReviews.length) * 100)
    : null;

  // 3. Curva de retenção ao longo dos estágios/intervalos SRS
  const stageBuckets = [
    { key: 'd1', label: 'Curto prazo (D+1)', minDays: 0, maxDays: 2, total: 0, scoreSum: 0 },
    { key: 'd3_7', label: 'Médio-curto (D+3 a D+7)', minDays: 3, maxDays: 10, total: 0, scoreSum: 0 },
    { key: 'd14_21', label: 'Médio prazo (D+14 a D+21)', minDays: 11, maxDays: 25, total: 0, scoreSum: 0 },
    { key: 'd30_plus', label: 'Longo prazo / Manutenção (D+30+)', minDays: 26, maxDays: 9999, total: 0, scoreSum: 0 }
  ];

  for (const r of validReviews) {
    let days = Number(r.intervalDays || 0);
    if (!days && r.nextIntervalLabel) {
      const m = String(r.nextIntervalLabel).match(/D\+(\d+)/i);
      if (m) days = Number(m[1]);
    }
    if (!days) days = 1;

    const bucket = stageBuckets.find((b) => days >= b.minDays && days <= b.maxDays) || stageBuckets[0];
    bucket.total += 1;
    bucket.scoreSum += outcomeToProportion(r.outcome);
  }

  const retentionCurve = stageBuckets.map((b) => {
    const pct = b.total > 0 ? Math.round((b.scoreSum / b.total) * 100) : 0;
    return {
      key: b.key,
      label: b.label,
      count: b.total > 0 ? pct : 0,
      sampleSize: b.total,
      display: b.total > 0 ? `${pct}% retenção (${b.total} rev.)` : 'Sem revisões neste estágio'
    };
  });

  return {
    recurrentCount: recurrentQuestions.length,
    recurrentQuestions: recurrentQuestions.slice(0, 6),
    highConfErrorCount,
    retentionRate,
    totalSpacedReviews: validReviews.length,
    retentionCurve
  };
}

/**
 * Constrói o Mapa de Calor Metodológico por Assunto:
 * - Elimina pontuações arbitrárias (100/70/50/15)
 * - Exige mínimo de MIN_HEATMAP_OBSERVATIONS (3) observações para classificar; abaixo disso retorna 'insuficiente' ("Dados insuficientes")
 * - Separa Desempenho Recente (últimas interações) vs. Retenção Espaçada (revisões após intervalo)
 * - Não classifica como 'dominado' se não houver revisões espaçadas comprovadas ou se houver erro com alta confiança
 */
export function buildMethodologicalHeatmap(questions = [], reviews = [], options = {}) {
  const minObs = Math.max(2, Number(options.minObservations || MIN_HEATMAP_OBSERVATIONS));
  const filterDiscipline = (options.discipline || '').trim();

  const activeQuestions = questions.filter((q) => {
    if (q.archived) return false;
    if (filterDiscipline && q.discipline !== filterDiscipline) return false;
    return true;
  });

  const reviewsByQ = new Map();
  for (const r of reviews) {
    if (!r || !r.questionId) continue;
    if (!reviewsByQ.has(r.questionId)) reviewsByQ.set(r.questionId, []);
    reviewsByQ.get(r.questionId).push(r);
  }

  const subjectMap = new Map();

  for (const q of activeQuestions) {
    const disc = (q.discipline || 'Sem disciplina').trim();
    const subj = (q.subject || 'Assunto geral').trim();
    const key = `${disc} :: ${subj}`;

    if (!subjectMap.has(key)) {
      subjectMap.set(key, {
        key,
        discipline: disc,
        subject: subj,
        questionCount: 0,
        observations: [], // { timestamp, score, isSpacedReview, confidence, outcome }
        spacedReviews: [],
        lapses: 0,
        highConfMisses: 0
      });
    }

    const bucket = subjectMap.get(key);
    bucket.questionCount += 1;
    bucket.lapses += Number(q.lapseCount || 0);

    // Observação inicial (se a questão tem resultado confirmado)
    if (['errou', 'acertou_duvida', 'acertou_seguranca'].includes(q.result)) {
      bucket.observations.push({
        timestamp: new Date(q.createdAt || 0).getTime(),
        score: outcomeToProportion(q.result),
        isSpacedReview: false,
        confidence: q.confidence || '',
        outcome: q.result
      });
      if (q.result === 'errou' && q.confidence === 'alta') {
        bucket.highConfMisses += 1;
      }
    }

    // Observações de revisões espaçadas
    const qRevs = reviewsByQ.get(q.id) || [];
    for (const r of qRevs) {
      if (!['errou', 'acertou_duvida', 'acertou_seguranca'].includes(r.outcome)) continue;
      const obs = {
        timestamp: new Date(r.reviewedAt || 0).getTime(),
        score: outcomeToProportion(r.outcome),
        isSpacedReview: true,
        confidence: r.confidence || '',
        outcome: r.outcome
      };
      bucket.observations.push(obs);
      bucket.spacedReviews.push(obs);
      if (r.outcome === 'errou' && r.confidence === 'alta') {
        bucket.highConfMisses += 1;
      }
    }
  }

  const cells = [];

  for (const bucket of subjectMap.values()) {
    bucket.observations.sort((a, b) => b.timestamp - a.timestamp);
    const obsCount = bucket.observations.length;
    const spacedCount = bucket.spacedReviews.length;

    // 1. Desempenho Recente: média empírica das últimas até 5 observações
    const recentSlice = bucket.observations.slice(0, 5);
    const recentAccuracy = recentSlice.length > 0
      ? Math.round((recentSlice.reduce((acc, o) => acc + o.score, 0) / recentSlice.length) * 100)
      : null;

    // 2. Retenção Espaçada: média empírica exclusiva das revisões espaçadas
    const spacedRetention = spacedCount > 0
      ? Math.round((bucket.spacedReviews.reduce((acc, o) => acc + o.score, 0) / spacedCount) * 100)
      : null;

    // 3. Classificação metodológica com amostra mínima
    let level = 'insuficiente';
    let levelLabel = 'Dados insuficientes';
    let diagnosticNote = `Amostra atual: ${obsCount}/${minObs} observações. Continue praticando e revisando.`;

    if (obsCount >= minObs) {
      const effectiveRetention = spacedRetention !== null ? spacedRetention : recentAccuracy;

      if (recentAccuracy < 50 || (spacedRetention !== null && spacedRetention < 50)) {
        level = 'critico';
        levelLabel = 'Crítico';
        diagnosticNote = bucket.highConfMisses > 0
          ? `Atenção: ${bucket.highConfMisses} erro(s) com alta confiança neste assunto.`
          : 'Baixa precisão recente ou falha na retenção após intervalo.';
      } else if (spacedRetention === null) {
        level = 'atencao';
        levelLabel = 'Sem revisão espaçada';
        diagnosticNote = `Desempenho inicial de ${recentAccuracy}%, mas ainda sem revisões espaçadas para comprovar retenção.`;
      } else if (recentAccuracy >= 80 && spacedRetention >= 80 && bucket.highConfMisses === 0) {
        level = 'dominado';
        levelLabel = 'Retenção comprovada';
        diagnosticNote = `Desempenho recente (${recentAccuracy}%) e retenção espaçada (${spacedRetention}%) consistentes.`;
      } else {
        level = 'atencao';
        levelLabel = 'Em consolidação';
        diagnosticNote = bucket.highConfMisses > 0
          ? `Possui ${bucket.highConfMisses} erro(s) com alta confiança — exige revisão de contraste.`
          : `Retenção espaçada em ${spacedRetention}% (${spacedCount} revisão(ões)).`;
      }
    }

    cells.push({
      key: bucket.key,
      discipline: bucket.discipline,
      subject: bucket.subject,
      questionCount: bucket.questionCount,
      observationCount: obsCount,
      spacedReviewCount: spacedCount,
      recentAccuracy,
      spacedRetention,
      lapses: bucket.lapses,
      highConfMisses: bucket.highConfMisses,
      level,
      levelLabel,
      diagnosticNote
    });
  }

  // Ordenação pedagógica: Crítico -> Em consolidação / Sem revisão -> Insuficiente -> Retenção comprovada
  const priorityOrder = { critico: 0, atencao: 1, insuficiente: 2, dominado: 3 };
  cells.sort((a, b) => {
    if (priorityOrder[a.level] !== priorityOrder[b.level]) {
      return priorityOrder[a.level] - priorityOrder[b.level];
    }
    const aScore = a.spacedRetention ?? a.recentAccuracy ?? 999;
    const bScore = b.spacedRetention ?? b.recentAccuracy ?? 999;
    return aScore - bScore;
  });

  return {
    minObservations: minObs,
    cells,
    summary: {
      totalSubjects: cells.length,
      critico: cells.filter((c) => c.level === 'critico').length,
      atencao: cells.filter((c) => c.level === 'atencao').length,
      dominado: cells.filter((c) => c.level === 'dominado').length,
      insuficiente: cells.filter((c) => c.level === 'insuficiente').length
    }
  };
}

/**
 * Constrói o Diagnóstico Jurídico Especializado:
 * - Incidência das 7 falhas jurídicas (suporta múltiplas tags por questão)
 * - Predominância de falha jurídica por disciplina
 * - Institutos frequentemente confundidos (reconstruction.confusedInstitute)
 * - Erros jurídicos sem fundamento legal/jurisprudencial preenchido na ficha
 */
export function buildLegalDiagnosisReport(questions = []) {
  const activeQuestions = questions.filter((q) => !q.archived && q.result === 'errou');

  const legalCounts = new Map();
  LEGAL_ERROR_TYPES.forEach((t) => legalCounts.set(t.value, 0));

  const byDiscipline = new Map();
  const confusedMap = new Map();
  let missingLegalBasisCount = 0;

  for (const q of activeQuestions) {
    const tags = getQuestionErrorTags(q);
    const legalTags = tags.filter((t) => LEGAL_TYPE_SET.has(t));
    const disc = (q.discipline || 'Sem disciplina').trim();
    const rec = q.reconstruction || {};

    if (!rec.legalBasis && !rec.jurisprudence) {
      missingLegalBasisCount += 1;
    }

    if (rec.confusedInstitute && rec.confusedInstitute.trim()) {
      const inst = rec.confusedInstitute.trim();
      confusedMap.set(inst, (confusedMap.get(inst) || 0) + 1);
    }

    for (const lt of legalTags) {
      legalCounts.set(lt, (legalCounts.get(lt) || 0) + 1);

      if (!byDiscipline.has(disc)) {
        byDiscipline.set(disc, new Map());
      }
      const dMap = byDiscipline.get(disc);
      dMap.set(lt, (dMap.get(lt) || 0) + 1);
    }
  }

  const legalBreakdown = LEGAL_ERROR_TYPES.map((t) => ({
    code: t.value,
    label: t.label,
    count: legalCounts.get(t.value) || 0
  }))
    .filter((item) => item.count > 0)
    .sort((a, b) => b.count - a.count);

  const disciplinePatterns = [];
  for (const [discipline, tagMap] of byDiscipline.entries()) {
    const sorted = Array.from(tagMap.entries()).sort((a, b) => b[1] - a[1]);
    if (sorted.length > 0) {
      const [topCode, topCount] = sorted[0];
      const totalLegalInDisc = sorted.reduce((acc, [, c]) => acc + c, 0);
      disciplinePatterns.push({
        label: `${discipline} → ${ERROR_TYPE_MAP[topCode] || topCode}`,
        count: topCount,
        display: `${topCount}/${totalLegalInDisc} erro(s) jurídicos`
      });
    }
  }
  disciplinePatterns.sort((a, b) => b.count - a.count);

  const confusedInstitutes = Array.from(confusedMap.entries())
    .map(([label, count]) => ({ label, count, display: `${count} ocorrência(s)` }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 8);

  return {
    totalErrorQuestions: activeQuestions.length,
    totalLegalClassifications: legalBreakdown.reduce((acc, i) => acc + i.count, 0),
    legalBreakdown,
    disciplinePatterns: disciplinePatterns.slice(0, 6),
    confusedInstitutes,
    missingLegalBasisCount
  };
}
