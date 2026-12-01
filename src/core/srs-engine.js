// src/core/srs-engine.js — v2.0.0-fase4
// Algoritmo Adaptativo de Repetição Espaçada baseado em evidências (Retrieval Practice + Spacing + Confidence Calibration).

export const DEFAULT_SRS_INTERVALS = [1, 3, 7, 14, 30, 60, 90];
export const SRS_INTERVALS_DAYS = DEFAULT_SRS_INTERVALS;
export const DEFAULT_CONSOLIDATION_STREAK = 3;
export const MIN_CONSOLIDATION_STAGE = 4; // Exige atingir pelo menos D+30 (índice 4) antes de consolidar

export const RATING_LABELS = {
  novamente: 'Novamente',
  dificil: 'Difícil',
  bom: 'Bom',
  facil: 'Fácil'
};

export function addDaysISO(days, fromDate = new Date()) {
  const d = new Date(fromDate.getTime());
  d.setDate(d.getDate() + Math.max(1, Math.round(days)));
  return d.toISOString();
}

export function normalizeIntervals(customIntervals) {
  if (!Array.isArray(customIntervals) || customIntervals.length < 5) {
    return [...DEFAULT_SRS_INTERVALS];
  }
  const parsed = customIntervals
    .map((n) => Math.max(1, Math.round(Number(n) || 0)))
    .filter((n) => n > 0);
  if (parsed.length < 5) return [...DEFAULT_SRS_INTERVALS];
  // Garante pelo menos 7 estágios preenchendo os finais se necessário
  while (parsed.length < 7) {
    parsed.push(parsed[parsed.length - 1] * 2);
  }
  return parsed.slice(0, 7);
}

/**
 * Converte avaliações legadas (errou, acertou_duvida, acertou_seguranca) ou novas
 * (novamente, dificil, bom, facil) para o padrão unificado de 4 níveis.
 */
export function normalizeRating(ratingOrOutcome) {
  switch (ratingOrOutcome) {
    case 'novamente':
    case 'errou':
      return 'novamente';
    case 'dificil':
    case 'acertou_duvida':
      return 'dificil';
    case 'facil':
      return 'facil';
    case 'bom':
    case 'acertou_seguranca':
    default:
      return 'bom';
  }
}

export function mapRatingToOutcome(rating) {
  if (rating === 'novamente') return 'errou';
  if (rating === 'dificil') return 'acertou_duvida';
  return 'acertou_seguranca';
}

function getDaysSinceLastReview(question, now = new Date()) {
  const ref = question.lastReviewedAt || question.createdAt;
  if (!ref) return 0;
  const t = new Date(ref).getTime();
  if (Number.isNaN(t)) return 0;
  return Math.max(0, (now.getTime() - t) / (24 * 60 * 60 * 1000));
}

/**
 * Calcula o próximo estado adaptativo de revisão de uma questão.
 * Considera:
 * - Avaliação (novamente | dificil | bom | facil)
 * - Confiança declarada (baixa | media | alta)
 * - Dificuldade percebida (facil | media | dificil)
 * - Histórico de revisões, acertos consecutivos e erros recorrentes (lapseCount)
 * - Tempo decorrido desde a última revisão
 * - Desempenho anterior (easeFactor)
 */
export function computeNextReviewState(question, ratingOrOutcome, options = {}) {
  // Suporta assinatura antiga (question, outcome, requiredStreakNumber) e nova (question, rating, optionsObject)
  const opts = typeof options === 'number' ? { requiredStreak: options } : (options || {});
  const intervals = normalizeIntervals(opts.intervals);
  const requiredStreak = Math.max(2, Number(opts.requiredStreak || DEFAULT_CONSOLIDATION_STREAK));
  const now = opts.now instanceof Date ? opts.now : new Date();

  const rating = normalizeRating(ratingOrOutcome);
  const confidence = opts.confidence || '';
  const perceivedDifficulty = opts.perceivedDifficulty || question.difficulty || 'media';
  const reviewHistory = Array.isArray(opts.reviewHistory) ? opts.reviewHistory : [];

  const currentStage = Number.isInteger(question.reviewStage)
    ? Math.max(0, Math.min(question.reviewStage, intervals.length - 1))
    : 0;
  const currentStreak = Number.isInteger(question.consecutiveCorrect) ? question.consecutiveCorrect : 0;
  const reviewCount = Number.isInteger(question.reviewCount) ? question.reviewCount : 0;
  const currentLapses = Number.isInteger(question.lapseCount) ? question.lapseCount : 0;
  let easeFactor = typeof question.easeFactor === 'number' ? question.easeFactor : 2.3;

  const elapsedDays = getDaysSinceLastReview(question, now);
  const scheduledDays = intervals[currentStage] || 1;
  const wasOverdueSuccess = elapsedDays > scheduledDays * 1.4;

  // Histórico recente: verifica se houve erro recente nas últimas 2 revisões
  const recentMisses = reviewHistory.slice(0, 2).filter((r) => r.outcome === 'errou').length;

  // 1. NOVAMENTE (ERRO) -> Reduz intervalo para D+1, penaliza easeFactor e entra na fila de reforço
  if (rating === 'novamente') {
    const highConfPenalty = confidence === 'alta' ? 0.25 : 0.20;
    easeFactor = Number(Math.max(1.30, easeFactor - highConfPenalty).toFixed(2));
    const firstInterval = intervals[0];
    return {
      rating,
      outcome: 'errou',
      reviewStage: 0,
      consecutiveCorrect: 0,
      reviewCount: reviewCount + 1,
      lapseCount: currentLapses + 1,
      easeFactor,
      status: 'reforco',
      intervalDays: firstInterval,
      nextReviewDate: addDaysISO(firstInterval, now),
      intervalLabel: `D+${firstInterval}`
    };
  }

  // 2. DIFÍCIL (DÚVIDA / ESFORÇO ELEVADO) -> Impede progressão acelerada e zera streak de consolidação
  if (rating === 'dificil') {
    easeFactor = Number(Math.max(1.30, easeFactor - 0.10).toFixed(2));
    const cappedStage = Math.min(currentStage, 1); // Teto D+3 enquanto houver dúvida
    const days = intervals[cappedStage];
    return {
      rating,
      outcome: 'acertou_duvida',
      reviewStage: cappedStage,
      consecutiveCorrect: 0,
      reviewCount: reviewCount + 1,
      lapseCount: currentLapses,
      easeFactor,
      status: 'em_revisao',
      intervalDays: days,
      nextReviewDate: addDaysISO(days, now),
      intervalLabel: `D+${days}`
    };
  }

  // 3. BOM ou FÁCIL com CONFIANÇA BAIXA -> Trava aceleração (trata como acerto cauteloso sem consolidar)
  if (confidence === 'baixa') {
    easeFactor = Number(Math.max(1.30, easeFactor - 0.05).toFixed(2));
    const cautiousStage = Math.min(currentStage + 1, 2); // No máximo D+7 com confiança baixa
    const days = intervals[cautiousStage];
    return {
      rating,
      outcome: 'acertou_duvida',
      reviewStage: cautiousStage,
      consecutiveCorrect: 0,
      reviewCount: reviewCount + 1,
      lapseCount: currentLapses,
      easeFactor,
      status: 'em_revisao',
      intervalDays: days,
      nextReviewDate: addDaysISO(days, now),
      intervalLabel: `D+${days}`
    };
  }

  // 4. BOM ou FÁCIL com confiança MÉDIA ou ALTA
  const isEffectiveEasy = rating === 'facil' && confidence === 'alta';

  if (isEffectiveEasy) {
    easeFactor = Number(Math.min(2.80, easeFactor + 0.10).toFixed(2));
  } else {
    let delta = confidence === 'alta' ? 0.03 : 0.0;
    if (perceivedDifficulty === 'dificil') delta -= 0.04;
    if (wasOverdueSuccess && confidence === 'alta') delta += 0.04;
    easeFactor = Number(Math.max(1.30, Math.min(2.80, easeFactor + delta)).toFixed(2));
  }

  const newStreak = currentStreak + 1;

  // Se houver erros recentes no histórico ou múltiplos lapses, exige estabilização antes de pular estágios
  const stageStep = (recentMisses > 0 && currentStage >= 2) ? 0 : 1;
  const nextStage = Math.min(currentStage + stageStep, intervals.length - 1);

  // Critério rigoroso de consolidação:
  // - Deve ter atingido pelo menos o estágio D+30 (índice >= 4)
  // - Deve ter sequência consecutiva >= requiredStreak
  // - Não pode ter tido erro nas últimas 2 revisões
  const reachedD30OrBeyond = currentStage >= MIN_CONSOLIDATION_STAGE || nextStage >= MIN_CONSOLIDATION_STAGE;
  const isConsolidated =
    reachedD30OrBeyond &&
    newStreak >= requiredStreak &&
    recentMisses === 0 &&
    perceivedDifficulty !== 'dificil';

  // Questões consolidadas permanecem na fila em ciclos de manutenção (D+60 -> D+90)
  let maintenanceStage = nextStage;
  if (isConsolidated && maintenanceStage < 5) {
    maintenanceStage = 5; // D+60
  }

  const finalStage = isConsolidated ? maintenanceStage : nextStage;
  const days = intervals[finalStage];

  return {
    rating,
    outcome: 'acertou_seguranca',
    reviewStage: finalStage,
    consecutiveCorrect: newStreak,
    reviewCount: reviewCount + 1,
    lapseCount: currentLapses,
    easeFactor,
    status: isConsolidated ? 'consolidada' : 'revisada',
    intervalDays: days,
    nextReviewDate: addDaysISO(days, now),
    intervalLabel: isConsolidated ? `Manutenção D+${days}` : `D+${days}`
  };
}

/**
 * Calcula o próximo agendamento de um Flashcard usando a mesma escala adaptativa.
 */
export function computeNextFlashcardState(card, ratingOrLegacy, options = {}) {
  const intervals = normalizeIntervals(options.intervals);
  const now = options.now instanceof Date ? options.now : new Date();
  const rating = normalizeRating(ratingOrLegacy);
  const confidence = options.confidence || '';
  const perceivedDifficulty = options.perceivedDifficulty || card.difficulty || 'media';

  const currentStage = Number.isInteger(card.stage) ? Math.max(0, Math.min(card.stage, intervals.length - 1)) : 0;
  const reviewCount = Number.isInteger(card.reviewCount) ? card.reviewCount : 0;
  const correctCount = Number.isInteger(card.correctCount) ? card.correctCount : 0;
  const consecutiveCorrect = Number.isInteger(card.consecutiveCorrect) ? card.consecutiveCorrect : 0;
  const lapseCount = Number.isInteger(card.lapseCount) ? card.lapseCount : 0;
  let easeFactor = typeof card.easeFactor === 'number' ? card.easeFactor : 2.3;

  if (rating === 'novamente') {
    const penalty = confidence === 'alta' ? 0.25 : 0.20;
    easeFactor = Number(Math.max(1.30, easeFactor - penalty).toFixed(2));
    const days = intervals[0];
    return {
      stage: 0,
      reviewCount: reviewCount + 1,
      correctCount,
      consecutiveCorrect: 0,
      lapseCount: lapseCount + 1,
      easeFactor,
      difficulty: perceivedDifficulty,
      lastConfidence: confidence,
      lastRating: rating,
      intervalDays: days,
      intervalLabel: `D+${days}`,
      nextReviewDate: addDaysISO(days, now),
      lastReviewedAt: now.toISOString()
    };
  }

  if (rating === 'dificil' || confidence === 'baixa') {
    easeFactor = Number(Math.max(1.30, easeFactor - 0.08).toFixed(2));
    const nextStage = rating === 'dificil' ? Math.min(currentStage, 1) : Math.min(currentStage + 1, 2);
    const days = intervals[nextStage];
    return {
      stage: nextStage,
      reviewCount: reviewCount + 1,
      correctCount: correctCount + 1,
      consecutiveCorrect: 0,
      lapseCount,
      easeFactor,
      difficulty: perceivedDifficulty,
      lastConfidence: confidence,
      lastRating: rating,
      intervalDays: days,
      intervalLabel: `D+${days}`,
      nextReviewDate: addDaysISO(days, now),
      lastReviewedAt: now.toISOString()
    };
  }

  const isEasy = rating === 'facil' && confidence === 'alta';
  easeFactor = Number(Math.min(2.80, easeFactor + (isEasy ? 0.10 : 0.02)).toFixed(2));
  const nextStage = Math.min(currentStage + 1, intervals.length - 1);
  const days = intervals[nextStage];
  return {
    stage: nextStage,
    reviewCount: reviewCount + 1,
    correctCount: correctCount + 1,
    consecutiveCorrect: consecutiveCorrect + 1,
    lapseCount,
    easeFactor,
    difficulty: perceivedDifficulty,
    lastConfidence: confidence,
    lastRating: rating,
    intervalDays: days,
    intervalLabel: `D+${days}`,
    nextReviewDate: addDaysISO(days, now),
    lastReviewedAt: now.toISOString()
  };
}
