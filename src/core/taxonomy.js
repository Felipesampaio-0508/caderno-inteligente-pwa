// src/core/taxonomy.js — v2.0.0-fase2.1
export const CAPTURE_STATES = {
  UNANSWERED: 'unanswered',
  AWAITING_CORRECTION: 'awaiting_correction',
  CORRECT: 'correct',
  INCORRECT: 'incorrect',
  UNKNOWN: 'unknown',
  MANUAL_UNCONFIRMED: 'manual_unconfirmed'
};

export const CAPTURE_STATE_LABELS = {
  unanswered: 'Não respondida',
  awaiting_correction: 'Respondida, aguardando correção',
  correct: 'Correta',
  incorrect: 'Incorreta',
  unknown: 'Resultado desconhecido',
  manual_unconfirmed: 'Capturada manualmente sem confirmação'
};

export const RESULT_LABELS_MAP = {
  errou: 'Errou',
  acertou_duvida: 'Acertou com dúvida',
  acertou_seguranca: 'Acertou com segurança',
  nao_confirmado: 'Não confirmado'
};

export const COGNITIVE_ERROR_TYPES = [
  { value: 'falta_conhecimento', label: 'Falta de conhecimento' },
  { value: 'confusao_conceitual', label: 'Confusão conceitual' },
  { value: 'erro_interpretacao', label: 'Erro de interpretação' },
  { value: 'desatencao', label: 'Desatenção' },
  { value: 'chute_inseguranca', label: 'Chute ou insegurança' }
];

export const LEGAL_ERROR_TYPES = [
  { value: 'falta_conhecimento_legislativo', label: 'Falta de conhecimento legislativo' },
  { value: 'erro_literalidade', label: 'Erro de literalidade' },
  { value: 'desconhecimento_jurisprudencial', label: 'Desconhecimento jurisprudencial' },
  { value: 'confusao_stf_stj', label: 'Confusão entre STF e STJ' },
  { value: 'confusao_regra_excecao', label: 'Confusão entre regra e exceção' },
  { value: 'erro_doutrinario', label: 'Erro doutrinário' },
  { value: 'erro_aplicacao_caso_concreto', label: 'Erro de aplicação ao caso concreto' }
];

export const ALL_ERROR_TYPES = [...COGNITIVE_ERROR_TYPES, ...LEGAL_ERROR_TYPES];
export const ERROR_TYPE_MAP = Object.fromEntries(ALL_ERROR_TYPES.map((t) => [t.value, t.label]));
