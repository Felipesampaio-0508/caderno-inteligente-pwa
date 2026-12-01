import { buildInterleavedSessionQueue } from './interleaving.js';

// src/core/session-planner.js — v2.0.0-fase4
// Planejador de Sessões Inteligentes de Estudo e gerador de Resumo Analítico Pós-Sessão.

export const SESSION_MODES = {
  rapida: {
    id: 'rapida',
    label: 'Revisão Rápida (Foco em urgências)',
    defaultLimit: 5
  },
  aprofundada: {
    id: 'aprofundada',
    label: 'Revisão Aprofundada (Recorrentes e Reconstrução)',
    defaultLimit: 10
  },
  disciplina: {
    id: 'disciplina',
    label: 'Revisão por Disciplina',
    defaultLimit: 10
  },
  assunto: {
    id: 'assunto',
    label: 'Revisão por Assunto',
    defaultLimit: 10
  },
  recorrentes: {
    id: 'recorrentes',
    label: 'Erros Recorrentes & Alta Confiança',
    defaultLimit: 10
  },
  mista: {
    id: 'mista',
    label: 'Revisão Mista (Atrasadas + Próximas + Relacionadas)',
    defaultLimit: 12
  },
  intercalada: {
    id: 'intercalada',
    label: 'Prática Intercalada (Discriminação de Institutos Semelhantes)',
    defaultLimit: 10
  }
};

/**
 * Calcula a pontuação de prioridade pedagógica de uma questão (ordem decrescente):
 * 1. Questões atrasadas
 * 2. Erros recorrentes
 * 3. Erros cometidos com alta confiança
 * 4. Questões com baixo desempenho
 * 5. Questões próximas da data de revisão
 * 6. Questões de assuntos relacionados
 */
export function computeQuestionPriority(question, questionReviews = [], now = new Date()) {
  let score = 0;
  const reasons = [];
  const nowMs = now.getTime();

  // 1. Atrasada ou vencendo hoje
  if (question.nextReviewDate) {
    const dueMs = new Date(question.nextReviewDate).getTime();
    if (!Number.isNaN(dueMs)) {
      const diffDays = (nowMs - dueMs) / (24 * 60 * 60 * 1000);
      if (diffDays >= 0) {
        const overdueBonus = Math.min(60, Math.round(diffDays * 6));
        score += 100 + overdueBonus;
        reasons.push(diffDays >= 1 ? `Atrasada (${Math.floor(diffDays)}d)` : 'Para hoje');
      } else if (diffDays >= -2) {
        score += 35;
        reasons.push('Próxima da revisão');
      }
    }
  } else if (question.status !== 'consolidada') {
    score += 90;
    reasons.push('Aguardando 1ª revisão');
  }

  // 2. Erros recorrentes
  const lapses = Number(question.lapseCount || 0);
  const missCount = questionReviews.filter((r) => r.outcome === 'errou').length;
  const recurrence = Math.max(lapses, missCount);
  if (recurrence >= 2) {
    score += 65 + Math.min(45, recurrence * 12);
    reasons.push(`Erro recorrente (${recurrence}x)`);
  } else if (recurrence === 1 || question.status === 'reforco') {
    score += 30;
    reasons.push('Em reforço');
  }

  // 3. Erros cometidos com alta confiança (prioridade pedagógica máxima)
  const highConfMisses = questionReviews.filter((r) => r.outcome === 'errou' && r.confidence === 'alta').length;
  const initialHighConfMiss = question.result === 'errou' && question.confidence === 'alta' ? 1 : 0;
  if (highConfMisses + initialHighConfMiss > 0) {
    score += 80;
    reasons.push('Erro c/ alta confiança');
  }

  // 4. Baixo desempenho histórico / baixo easeFactor
  const ease = typeof question.easeFactor === 'number' ? question.easeFactor : 2.3;
  if (ease < 2.0) {
    score += Math.round((2.3 - ease) * 40);
    reasons.push('Baixa retenção');
  }
  if (questionReviews.length >= 2) {
    const hits = questionReviews.filter((r) => r.outcome !== 'errou').length;
    const rate = hits / questionReviews.length;
    if (rate < 0.5) {
      score += 35;
      if (!reasons.includes('Baixa retenção')) reasons.push('Baixo aproveitamento');
    }
  }

  return { score, reasons };
}

/**
 * Monta a fila priorizada de estudo conforme o modo e filtros escolhidos.
 */
export function buildStudySessionPlan(allQuestions = [], allReviews = [], options = {}) {
  const mode = SESSION_MODES[options.mode] ? options.mode : 'rapida';
  const limit = Math.max(1, Math.min(100, Number(options.limit || SESSION_MODES[mode].defaultLimit)));
  const discipline = (options.discipline || '').trim();
  const subject = (options.subject || '').trim();
  const now = options.now instanceof Date ? options.now : new Date();

  if (mode === 'intercalada') {
    const group = options.interleavingGroup || null;
    if (!group) {
      return {
        mode,
        modeLabel: SESSION_MODES[mode].label,
        limit,
        totalCandidates: 0,
        queue: [],
        interleavingMeta: null
      };
    }
    const interleaved = buildInterleavedSessionQueue(allQuestions, allReviews, group, { limit, now });
    return {
      mode,
      modeLabel: `Prática Intercalada: ${group.name}`,
      limit,
      totalCandidates: interleaved.queue.length,
      queue: interleaved.queue,
      interleavingMeta: interleaved
    };
  }

  const reviewsByQ = new Map();
  for (const r of allReviews) {
    if (!r || !r.questionId) continue;
    if (!reviewsByQ.has(r.questionId)) reviewsByQ.set(r.questionId, []);
    reviewsByQ.get(r.questionId).push(r);
  }

  // Ignora arquivadas
  let candidates = allQuestions.filter((q) => !q.archived);

  if (mode === 'disciplina' && discipline) {
    candidates = candidates.filter((q) => q.discipline === discipline);
  } else if (mode === 'assunto' && subject) {
    candidates = candidates.filter((q) => q.subject === subject);
  } else if (mode === 'recorrentes') {
    candidates = candidates.filter((q) => {
      const qRevs = reviewsByQ.get(q.id) || [];
      const lapses = Math.max(Number(q.lapseCount || 0), qRevs.filter((r) => r.outcome === 'errou').length);
      const hasHighConfMiss =
        (q.result === 'errou' && q.confidence === 'alta') ||
        qRevs.some((r) => r.outcome === 'errou' && r.confidence === 'alta');
      return lapses >= 1 || hasHighConfMiss || q.status === 'reforco';
    });
  } else if (mode === 'aprofundada') {
    // Prioriza questões que exigem elaboração ou têm reincidência/alta confiança
    candidates = candidates.filter((q) => q.status !== 'consolidada' || (q.nextReviewDate && new Date(q.nextReviewDate) <= now));
  }

  // Pontua cada candidato
  let scored = candidates.map((q) => {
    const qRevs = reviewsByQ.get(q.id) || [];
    const { score, reasons } = computeQuestionPriority(q, qRevs, now);
    let modeBonus = 0;
    if (mode === 'aprofundada') {
      const rec = q.reconstruction || {};
      if (rec.whyMissed || rec.correctRule || rec.confusedInstitute) modeBonus += 15;
      if (q.difficulty === 'dificil') modeBonus += 15;
    }
    return {
      question: q,
      priorityScore: score + modeBonus,
      priorityReasons: reasons
    };
  });

  scored.sort((a, b) => b.priorityScore - a.priorityScore);

  // 6. Assuntos relacionados: no modo 'mista', se houver espaço na fila, impulsiona questões do mesmo assunto/disciplina dos top itens
  if (mode === 'mista' && scored.length > 2) {
    const topSubjects = new Set(scored.slice(0, 2).map((s) => s.question.subject).filter(Boolean));
    const topDisciplines = new Set(scored.slice(0, 2).map((s) => s.question.discipline).filter(Boolean));
    scored = scored.map((item, idx) => {
      if (idx < 2) return item;
      let relatedBonus = 0;
      if (item.question.subject && topSubjects.has(item.question.subject)) {
        relatedBonus = 25;
        if (!item.priorityReasons.includes('Assunto relacionado')) item.priorityReasons.push('Assunto relacionado');
      } else if (item.question.discipline && topDisciplines.has(item.question.discipline)) {
        relatedBonus = 12;
        if (!item.priorityReasons.includes('Disciplina relacionada')) item.priorityReasons.push('Disciplina relacionada');
      }
      return { ...item, priorityScore: item.priorityScore + relatedBonus };
    });
    scored.sort((a, b) => b.priorityScore - a.priorityScore);
  }

  const queue = scored.slice(0, limit);

  return {
    mode,
    modeLabel: SESSION_MODES[mode].label,
    limit,
    totalCandidates: scored.length,
    queue
  };
}

/**
 * Gera o resumo completo ao final da sessão de estudo.
 */
export function buildSessionSummary(results = [], meta = {}) {
  const confWeights = { baixa: 1, media: 2, alta: 3 };
  let hits = 0;
  let misses = 0;
  let doubts = 0;
  let confSum = 0;
  let confCount = 0;

  const weakSubjectMap = new Map();
  const nextReviews = [];

  for (const item of results) {
    if (item.rating === 'novamente') misses += 1;
    else if (item.rating === 'dificil') doubts += 1;
    else hits += 1;

    if (item.confidence && confWeights[item.confidence]) {
      confSum += confWeights[item.confidence];
      confCount += 1;
    }

    const needsReinforcement =
      item.rating === 'novamente' ||
      item.rating === 'dificil' ||
      item.confidence === 'baixa';

    if (needsReinforcement) {
      const subjLabel = `${item.discipline || 'Sem disciplina'}${item.subject ? ' • ' + item.subject : ''}`;
      weakSubjectMap.set(subjLabel, (weakSubjectMap.get(subjLabel) || 0) + 1);
    }

    nextReviews.push({
      questionId: item.questionId,
      originalId: item.originalId || 'Manual',
      discipline: item.discipline || 'Sem disciplina',
      subject: item.subject || '',
      rating: item.rating,
      confidence: item.confidence,
      intervalLabel: item.intervalLabel,
      nextReviewDate: item.nextReviewDate
    });
  }

  const avgConfidence = confCount > 0 ? Number((confSum / confCount).toFixed(2)) : 0;
  const avgConfidenceLabel = avgConfidence >= 2.5 ? 'Alta' : avgConfidence >= 1.7 ? 'Média' : avgConfidence > 0 ? 'Baixa' : '—';

  const weakSubjects = Array.from(weakSubjectMap.entries())
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count);

  return {
    id: `sess-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    mode: meta.mode || 'rapida',
    modeLabel: meta.modeLabel || SESSION_MODES[meta.mode]?.label || 'Sessão de Estudo',
    completedAt: new Date().toISOString(),
    answeredCount: results.length,
    hits,
    misses,
    doubts,
    avgConfidence,
    avgConfidenceLabel,
    weakSubjects,
    nextReviews
  };
}
