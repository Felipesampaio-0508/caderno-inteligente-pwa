// src/core/calibration.js — v2.0.0-fase3
// Módulo de Calibração da Confiança (Metacognição): compara confiança declarada vs. resultado real.

export const CONFIDENCE_LABELS = {
  baixa: 'Baixa',
  media: 'Média',
  alta: 'Alta'
};

export const CALIBRATION_CATEGORIES = {
  HIT_HIGH: 'acerto_alta_confianca',
  HIT_LOW: 'acerto_baixa_confianca',
  MISS_HIGH: 'erro_alta_confianca',
  MISS_LOW: 'erro_baixa_confianca',
  HIT_MEDIUM: 'acerto_media_confianca',
  MISS_MEDIUM: 'erro_media_confianca'
};

/**
 * Classifica uma revisão individual na matriz de calibração.
 * outcome: 'errou' | 'acertou_duvida' | 'acertou_seguranca'
 * confidence: 'baixa' | 'media' | 'alta'
 */
export function classifyReviewCalibration(outcome, confidence) {
  if (!confidence || !['baixa', 'media', 'alta'].includes(confidence)) {
    return null;
  }
  const isHit = outcome === 'acertou_seguranca' || outcome === 'acertou_duvida';
  if (isHit) {
    if (confidence === 'alta') return CALIBRATION_CATEGORIES.HIT_HIGH;
    if (confidence === 'baixa') return CALIBRATION_CATEGORIES.HIT_LOW;
    return CALIBRATION_CATEGORIES.HIT_MEDIUM;
  }
  if (confidence === 'alta') return CALIBRATION_CATEGORIES.MISS_HIGH;
  if (confidence === 'baixa') return CALIBRATION_CATEGORIES.MISS_LOW;
  return CALIBRATION_CATEGORIES.MISS_MEDIUM;
}

/**
 * Calcula estatísticas completas de calibração a partir do histórico de revisões.
 * Nunca confunde confiança subjetiva com domínio comprovado.
 */
export function computeCalibrationMetrics(reviews = []) {
  const calibrated = reviews.filter((r) => r && ['baixa', 'media', 'alta'].includes(r.confidence));
  const counts = {
    hitHigh: 0,
    hitLow: 0,
    hitMedium: 0,
    missHigh: 0,
    missLow: 0,
    missMedium: 0
  };

  const bySubject = new Map();

  for (const r of calibrated) {
    const cat = classifyReviewCalibration(r.outcome, r.confidence);
    if (cat === CALIBRATION_CATEGORIES.HIT_HIGH) counts.hitHigh += 1;
    else if (cat === CALIBRATION_CATEGORIES.HIT_LOW) counts.hitLow += 1;
    else if (cat === CALIBRATION_CATEGORIES.HIT_MEDIUM) counts.hitMedium += 1;
    else if (cat === CALIBRATION_CATEGORIES.MISS_HIGH) counts.missHigh += 1;
    else if (cat === CALIBRATION_CATEGORIES.MISS_LOW) counts.missLow += 1;
    else if (cat === CALIBRATION_CATEGORIES.MISS_MEDIUM) counts.missMedium += 1;

    const subjectKey = `${r.discipline || 'Sem disciplina'} • ${r.subject || 'Assunto geral'}`;
    if (!bySubject.has(subjectKey)) {
      bySubject.set(subjectKey, {
        label: subjectKey,
        total: 0,
        missHigh: 0,
        hitLow: 0,
        hitHigh: 0,
        missLow: 0
      });
    }
    const entry = bySubject.get(subjectKey);
    entry.total += 1;
    if (cat === CALIBRATION_CATEGORIES.MISS_HIGH) entry.missHigh += 1;
    if (cat === CALIBRATION_CATEGORIES.HIT_LOW) entry.hitLow += 1;
    if (cat === CALIBRATION_CATEGORIES.HIT_HIGH) entry.hitHigh += 1;
    if (cat === CALIBRATION_CATEGORIES.MISS_LOW) entry.missLow += 1;
  }

  const totalCalibrated = calibrated.length;
  const totalHits = counts.hitHigh + counts.hitLow + counts.hitMedium;
  const totalHighConf = counts.hitHigh + counts.missHigh;
  const totalLowConf = counts.hitLow + counts.missLow;

  const pctHitHigh = totalHits > 0 ? Math.round((counts.hitHigh / totalHits) * 100) : 0;
  const pctHitLow = totalHits > 0 ? Math.round((counts.hitLow / totalHits) * 100) : 0;
  const highConfAccuracy = totalHighConf > 0 ? Math.round((counts.hitHigh / totalHighConf) * 100) : null;
  const lowConfAccuracy = totalLowConf > 0 ? Math.round((counts.hitLow / totalLowConf) * 100) : null;

  // Assuntos com excesso de confiança (erros com alta confiança) — prioridade pedagógica máxima
  const overconfidentSubjects = Array.from(bySubject.values())
    .filter((s) => s.missHigh > 0)
    .sort((a, b) => b.missHigh - a.missHigh)
    .slice(0, 6);

  // Assuntos com insegurança excessiva (acertos com baixa confiança)
  const underconfidentSubjects = Array.from(bySubject.values())
    .filter((s) => s.hitLow > 0)
    .sort((a, b) => b.hitLow - a.hitLow)
    .slice(0, 6);

  // Evolução da confiança nas últimas 4 semanas
  const now = Date.now();
  const weeklyConfidence = [];
  const confScore = { baixa: 1, media: 2, alta: 3 };
  for (let w = 3; w >= 0; w--) {
    const start = now - (w + 1) * 7 * 24 * 60 * 60 * 1000;
    const end = now - w * 7 * 24 * 60 * 60 * 1000;
    const inWeek = calibrated.filter((r) => {
      const t = new Date(r.reviewedAt).getTime();
      return t >= start && t < end;
    });
    const avg = inWeek.length > 0
      ? (inWeek.reduce((acc, r) => acc + (confScore[r.confidence] || 2), 0) / inWeek.length)
      : 0;
    const missHighWeek = inWeek.filter((r) => r.outcome === 'errou' && r.confidence === 'alta').length;
    weeklyConfidence.push({
      label: w === 0 ? 'Esta semana' : `Há ${w} semana(s)`,
      count: inWeek.length,
      avgScore: Number(avg.toFixed(2)),
      missHigh: missHighWeek,
      display: inWeek.length > 0
        ? `${inWeek.length} rev. • conf. ${avg.toFixed(1)}/3 (${missHighWeek} erro(s) c/ alta conf.)`
        : '0 rev.'
    });
  }

  return {
    totalCalibrated,
    counts,
    pctHitHigh,
    pctHitLow,
    highConfAccuracy,
    lowConfAccuracy,
    overconfidentSubjects,
    underconfidentSubjects,
    weeklyConfidence
  };
}
