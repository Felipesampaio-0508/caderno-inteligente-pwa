// src/core/interleaving.js — v2.0.0-fase5
// Prática Intercalada (Interleaving Practice): alternância pedagógica entre conceitos semelhantes/confundíveis.

import { computeQuestionPriority } from './session-planner.js';

export const LEGAL_INTERLEAVING_TEMPLATES = [
  {
    templateId: 'tpl-erro-tipo-proibicao',
    name: 'Erro de tipo vs. Erro de proibição',
    discipline: 'Direito Penal',
    concepts: ['Erro de tipo', 'Erro de proibição'],
    pedagogicalGoal: 'Distinguir falsa percepção da realidade fática (exclui dolo) da falsa percepção sobre a ilicitude do fato (exclui/atenua culpabilidade).'
  },
  {
    templateId: 'tpl-desistencia-arrependimento',
    name: 'Desistência voluntária vs. Arrependimento eficaz',
    discipline: 'Direito Penal',
    concepts: ['Desistência voluntária', 'Arrependimento eficaz'],
    pedagogicalGoal: 'Diferenciar interrupção voluntária durante os atos executórios (desistência) da atuação impeditiva após esgotados os atos executórios (arrependimento).'
  },
  {
    templateId: 'tpl-concurso-material-formal',
    name: 'Concurso material vs. Concurso formal',
    discipline: 'Direito Penal',
    concepts: ['Concurso material', 'Concurso formal'],
    pedagogicalGoal: 'Distinguir pluralidade de condutas (soma das penas) de unidade de conduta com pluralidade de resultados (exasperação ou cúmulo material benéfico).'
  },
  {
    templateId: 'tpl-prescricao-decadencia',
    name: 'Prescrição vs. Decadência',
    discipline: 'Direito Civil',
    concepts: ['Prescrição', 'Decadência'],
    pedagogicalGoal: 'Separar extinção da pretensão condenatória (direitos subjetivos prestacionais) da extinção do próprio direito potestativo.'
  },
  {
    templateId: 'tpl-competencia-absoluta-relativa',
    name: 'Competência absoluta vs. Competência relativa',
    discipline: 'Direito Processual Civil',
    concepts: ['Competência absoluta', 'Competência relativa'],
    pedagogicalGoal: 'Distinguir matéria/pessoa/função (cognoscível de ofício, improrrogável) de território/valor (arguição em preliminar, prorrogável).'
  }
];

function normalizeTerm(str) {
  return String(str || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
}

/**
 * Verifica se uma questão pertence a um conceito específico do grupo intercalado.
 */
export function questionMatchesConcept(question, concept, groupDiscipline = '') {
  if (!question || question.archived) return false;
  const target = normalizeTerm(concept);
  if (!target) return false;

  if (groupDiscipline) {
    const gDisc = normalizeTerm(groupDiscipline);
    const qDisc = normalizeTerm(question.discipline);
    if (gDisc && qDisc && !qDisc.includes(gDisc) && !gDisc.includes(qDisc)) {
      return false;
    }
  }

  const fields = [
    question.subject,
    ...(Array.isArray(question.subsubjects) ? question.subsubjects : []),
    question.reconstruction && question.reconstruction.confusedInstitute,
    question.reconstruction && question.reconstruction.correctRule,
    question.enunciation
  ];

  // Prioriza correspondência exata ou parcial em assunto/subassunto/instituto
  const primaryText = normalizeTerm(
    [
      question.subject,
      ...(Array.isArray(question.subsubjects) ? question.subsubjects : []),
      question.reconstruction && question.reconstruction.confusedInstitute
    ].join(' | ')
  );
  if (primaryText.includes(target)) return true;

  // Fallback: verifica se o conceito aparece explicitamente no enunciado
  const enuncNorm = normalizeTerm(question.enunciation);
  return enuncNorm.includes(target);
}

/**
 * Monta uma fila intercalada pedagogicamente para um grupo de conceitos semelhantes.
 * Alterna questões entre os conceitos do grupo (C1 -> C2 -> C1 -> C2...) priorizando
 * dentro de cada conceito as questões atrasadas, recorrentes e com erro de alta confiança.
 */
export function buildInterleavedSessionQueue(allQuestions = [], allReviews = [], group, options = {}) {
  if (!group || !Array.isArray(group.concepts) || group.concepts.length < 2) {
    return {
      group,
      queue: [],
      conceptCounts: {},
      activeConcepts: 0,
      hasPedagogicalMix: false
    };
  }

  const limit = Math.max(2, Math.min(100, Number(options.limit || 10)));
  const now = options.now instanceof Date ? options.now : new Date();

  const reviewsByQ = new Map();
  for (const r of allReviews) {
    if (!r || !r.questionId) continue;
    if (!reviewsByQ.has(r.questionId)) reviewsByQ.set(r.questionId, []);
    reviewsByQ.get(r.questionId).push(r);
  }

  const activeQuestions = allQuestions.filter((q) => !q.archived);
  const usedIds = new Set();
  const buckets = [];
  const conceptCounts = {};

  for (const concept of group.concepts) {
    const matched = activeQuestions
      .filter((q) => !usedIds.has(q.id) && questionMatchesConcept(q, concept, group.discipline))
      .map((q) => {
        const { score, reasons } = computeQuestionPriority(q, reviewsByQ.get(q.id) || [], now);
        return {
          question: q,
          concept,
          priorityScore: score,
          priorityReasons: [`Intercalada: ${concept}`, ...reasons]
        };
      })
      .sort((a, b) => b.priorityScore - a.priorityScore);

    matched.forEach((m) => usedIds.add(m.question.id));
    conceptCounts[concept] = matched.length;
    buckets.push({ concept, items: matched });
  }

  const nonEmptyBuckets = buckets.filter((b) => b.items.length > 0);
  const queue = [];

  // Intercalação round-robin entre os conceitos para forçar discriminação cognitiva
  let round = 0;
  while (queue.length < limit) {
    let addedInRound = false;
    for (const bucket of nonEmptyBuckets) {
      if (queue.length >= limit) break;
      if (round < bucket.items.length) {
        queue.push(bucket.items[round]);
        addedInRound = true;
      }
    }
    if (!addedInRound) break;
    round += 1;
  }

  return {
    group,
    queue,
    conceptCounts,
    activeConcepts: nonEmptyBuckets.length,
    hasPedagogicalMix: nonEmptyBuckets.length >= 2
  };
}
