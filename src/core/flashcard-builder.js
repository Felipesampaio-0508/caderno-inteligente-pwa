// src/core/flashcard-builder.js — v2.0.0-fase5
// Construtor inteligente de flashcards curtos e objetivos orientados à recuperação ativa.

export const FLASHCARD_TYPES = [
  {
    value: 'frente_verso',
    label: 'Frente e Verso (Conceito / Definição)',
    frontHint: 'Conceito-chave, instituto ou situação objetiva (curta)',
    backHint: 'Definição precisa, requisitos e consequência jurídica'
  },
  {
    value: 'pergunta_aberta',
    label: 'Pergunta Aberta (Evocação Ativa)',
    frontHint: 'Pergunta direta e objetiva que exija evocação sem pistas',
    backHint: 'Resposta objetiva e explicação fundamentada'
  },
  {
    value: 'contraste',
    label: 'Pergunta de Contraste (Distinção entre Institutos)',
    frontHint: 'Ex.: Qual a diferença entre [Instituto A] e [Instituto B]?',
    backHint: 'Critério distintivo claro + consequência de cada instituto'
  },
  {
    value: 'fundamento_legal',
    label: 'Fundamento Legal (Dispositivo / Súmula)',
    frontHint: 'Ex.: Qual o fundamento legal/jurisprudencial para [regra/hipótese]?',
    backHint: 'Artigo de lei, súmula ou precedente + comando normativo'
  },
  {
    value: 'regra_bolso',
    label: 'Regra de Bolso (Síntese de Memorização)',
    frontHint: 'Ex.: Qual a regra de bolso aplicável a [tema/exceção]?',
    backHint: 'Síntese curta e direta para não errar em prova'
  }
];

export const FLASHCARD_TYPE_MAP = Object.fromEntries(FLASHCARD_TYPES.map((t) => [t.value, t.label]));

export const MAX_RECOMMENDED_FRONT_LENGTH = 220;

function condenseText(text, maxLen = 160) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  if (clean.length <= maxLen) return clean;
  return clean.slice(0, maxLen - 1).trimEnd() + '…';
}

/**
 * Gera um rascunho curto e objetivo de flashcard a partir de uma questão/erro,
 * evitando copiar enunciados extensos automaticamente.
 */
export function buildSmartFlashcardDraft(question, preferredType = '') {
  if (!question) {
    return {
      cardType: preferredType || 'pergunta_aberta',
      discipline: '',
      subject: '',
      front: '',
      back: '',
      sourceResult: ''
    };
  }

  const rec = question.reconstruction || {};
  const topic = question.subject || question.discipline || 'este tema';
  const gabaritoLine = question.officialAnswer ? `Gabarito de referência: ${question.officialAnswer}` : '';

  // Escolhe o tipo mais pedagógico disponível caso não tenha sido forçado
  let cardType = preferredType;
  if (!cardType) {
    if (rec.confusedInstitute || rec.distinction) cardType = 'contraste';
    else if (rec.legalBasis || rec.jurisprudence) cardType = 'fundamento_legal';
    else if (rec.ruleOfThumb) cardType = 'regra_bolso';
    else cardType = 'pergunta_aberta';
  }

  let front = '';
  let backParts = [];

  if (cardType === 'contraste') {
    const pair = rec.confusedInstitute || topic;
    front = `Qual a distinção jurídica fundamental em: ${pair}?`;
    if (rec.distinction) backParts.push(`Distinção: ${rec.distinction}`);
    if (rec.correctRule) backParts.push(`Regra correta: ${rec.correctRule}`);
    if (rec.legalBasis) backParts.push(`Fundamento: ${rec.legalBasis}`);
  } else if (cardType === 'fundamento_legal') {
    const target = rec.correctRule ? condenseText(rec.correctRule, 130) : topic;
    front = `Qual é o fundamento legal ou jurisprudencial aplicável a: ${target}?`;
    if (rec.legalBasis) backParts.push(`Fundamento legal: ${rec.legalBasis}`);
    if (rec.jurisprudence) backParts.push(`Jurisprudência: ${rec.jurisprudence}`);
    if (rec.correctRule) backParts.push(`Regra: ${rec.correctRule}`);
  } else if (cardType === 'regra_bolso') {
    front = `Qual é a regra de bolso que você deve lembrar sobre ${topic}?`;
    if (rec.ruleOfThumb) backParts.push(`Regra de bolso: ${rec.ruleOfThumb}`);
    if (rec.correctRule) backParts.push(`Regra correta: ${rec.correctRule}`);
    if (rec.legalBasis) backParts.push(`Fundamento: ${rec.legalBasis}`);
  } else {
    // pergunta_aberta ou frente_verso: nunca joga enunciado extenso bruto
    if (rec.correctRule) {
      front = `Sobre ${topic}: qual é a regra correta e quando se aplica?`;
      backParts.push(rec.correctRule);
    } else {
      const shortPrompt = condenseText(question.enunciation, 150);
      front = question.subject
        ? `[${question.subject}] ${shortPrompt}`
        : shortPrompt;
    }
    if (rec.legalBasis) backParts.push(`Fundamento: ${rec.legalBasis}`);
    if (rec.ruleOfThumb) backParts.push(`Regra de bolso: ${rec.ruleOfThumb}`);
    if (rec.whyMissed || question.justification) {
      backParts.push(`Ponto de atenção: ${rec.whyMissed || question.justification}`);
    }
  }

  if (backParts.length === 0) {
    if (gabaritoLine) backParts.push(gabaritoLine);
    if (question.notes) backParts.push(question.notes);
  } else if (gabaritoLine && !backParts.some((p) => p.includes(question.officialAnswer))) {
    backParts.push(gabaritoLine);
  }

  return {
    cardType,
    questionId: question.id || '',
    discipline: question.discipline || '',
    subject: question.subject || '',
    front: front.trim(),
    back: backParts.join('\n').trim(),
    sourceResult: question.result || ''
  };
}
