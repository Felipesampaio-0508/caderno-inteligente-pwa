// src/db/database.js — v2.0.0-fase2.1
// Migração não destrutiva DB_VERSION 2 -> 3, arquivamento lógico, backup integral e merge completo de activity_logs.

const DEFAULT_DB_NAME = 'QConcursosCadernoDB';
export const DB_VERSION = 3;

const UNCONFIRMED_CAPTURE_STATES = new Set([
  'unanswered',
  'awaiting_correction',
  'unknown',
  'manual_unconfirmed'
]);

export function openDB(dbName = DEFAULT_DB_NAME) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(dbName, DB_VERSION);

    request.onupgradeneeded = (event) => {
      const db = event.target.result;
      const tx = event.target.transaction;

      let qStore;
      if (!db.objectStoreNames.contains('questions')) {
        qStore = db.createObjectStore('questions', { keyPath: 'id' });
        qStore.createIndex('externalKey', 'externalKey', { unique: true });
        qStore.createIndex('discipline', 'discipline', { unique: false });
        qStore.createIndex('result', 'result', { unique: false });
        qStore.createIndex('status', 'status', { unique: false });
        qStore.createIndex('createdAt', 'createdAt', { unique: false });
      } else {
        qStore = tx.objectStore('questions');
      }
      if (!qStore.indexNames.contains('archived')) {
        qStore.createIndex('archived', 'archived', { unique: false });
      }

      if (!db.objectStoreNames.contains('settings')) {
        db.createObjectStore('settings', { keyPath: 'key' });
      }

      if (!db.objectStoreNames.contains('activity_logs')) {
        const logStore = db.createObjectStore('activity_logs', { keyPath: 'id', autoIncrement: true });
        logStore.createIndex('timestamp', 'timestamp', { unique: false });
      }

      let rStore;
      if (!db.objectStoreNames.contains('reviews')) {
        rStore = db.createObjectStore('reviews', { keyPath: 'id' });
        rStore.createIndex('questionId', 'questionId', { unique: false });
        rStore.createIndex('reviewedAt', 'reviewedAt', { unique: false });
        rStore.createIndex('outcome', 'outcome', { unique: false });
      } else {
        rStore = tx.objectStore('reviews');
      }
      if (!rStore.indexNames.contains('confidence')) {
        rStore.createIndex('confidence', 'confidence', { unique: false });
      }

      if (!db.objectStoreNames.contains('flashcards')) {
        const fStore = db.createObjectStore('flashcards', { keyPath: 'id' });
        fStore.createIndex('questionId', 'questionId', { unique: false });
        fStore.createIndex('discipline', 'discipline', { unique: false });
        fStore.createIndex('nextReviewDate', 'nextReviewDate', { unique: false });
      }

      if (!db.objectStoreNames.contains('interleaving_groups')) {
        const igStore = db.createObjectStore('interleaving_groups', { keyPath: 'id' });
        igStore.createIndex('name', 'name', { unique: false });
      }
      if (!db.objectStoreNames.contains('study_sessions')) {
        const ssStore = db.createObjectStore('study_sessions', { keyPath: 'id' });
        ssStore.createIndex('completedAt', 'completedAt', { unique: false });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function generateUUID() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return 'qci-' + Date.now() + '-' + Math.random().toString(36).slice(2, 10);
}

function hashText(str) {
  let hash = 5381;
  const clean = (str || '').trim().toLowerCase().replace(/\s+/g, ' ');
  for (let i = 0; i < clean.length; i++) hash = (hash * 33) ^ clean.charCodeAt(i);
  return (hash >>> 0).toString(16);
}

export function buildExternalKey(question) {
  const platform = (question.platform || 'qconcursos').toLowerCase();
  if (question.originalId && String(question.originalId).trim()) {
    return `${platform}:${String(question.originalId).trim().toUpperCase()}`;
  }
  return `${platform}:hash:${hashText(question.enunciation)}`;
}

export function normalizeQuestionRecord(raw) {
  if (!raw || typeof raw !== 'object') return raw;
  const result = raw.result || (UNCONFIRMED_CAPTURE_STATES.has(raw.captureState) ? 'nao_confirmado' : 'errou');
  const baseErrorType = raw.errorType !== undefined ? raw.errorType : (result === 'nao_confirmado' ? '' : 'falta_conhecimento');
  const errorTags = Array.isArray(raw.errorTags)
    ? Array.from(new Set(raw.errorTags.filter(Boolean)))
    : (baseErrorType ? [baseErrorType] : []);

  const rec = raw.reconstruction && typeof raw.reconstruction === 'object' ? raw.reconstruction : {};

  return {
    ...raw,
    result,
    archived: Boolean(raw.archived),
    archivedAt: raw.archivedAt || null,
    captureState: raw.captureState || (result === 'errou' ? 'incorrect' : result === 'nao_confirmado' ? 'manual_unconfirmed' : 'correct'),
    captureMeta: raw.captureMeta && typeof raw.captureMeta === 'object'
      ? raw.captureMeta
      : { capturedFields: [], missingFields: [], verifiedInProduction: false },
    confidence: raw.confidence || '',
    errorType: errorTags[0] || baseErrorType || '',
    errorTags,
    professorComment: raw.professorComment || '',
    reconstruction: {
      thoughtProcess: rec.thoughtProcess || '',
      whyMissed: rec.whyMissed || raw.justification || '',
      correctRule: rec.correctRule || '',
      legalBasis: rec.legalBasis || '',
      jurisprudence: rec.jurisprudence || '',
      confusedInstitute: rec.confusedInstitute || '',
      distinction: rec.distinction || '',
      ruleOfThumb: rec.ruleOfThumb || ''
    },
    easeFactor: typeof raw.easeFactor === 'number' ? raw.easeFactor : 2.3,
    lapseCount: Number.isInteger(raw.lapseCount) ? raw.lapseCount : 0
  };
}

export async function findQuestionByExternalKey(externalKey, dbName = DEFAULT_DB_NAME) {
  const db = await openDB(dbName);
  return new Promise((resolve, reject) => {
    const req = db.transaction('questions', 'readonly').objectStore('questions').index('externalKey').get(externalKey);
    req.onsuccess = () => resolve(req.result ? normalizeQuestionRecord(req.result) : null);
    req.onerror = () => reject(req.error);
  });
}

export async function getQuestionById(id, dbName = DEFAULT_DB_NAME) {
  const db = await openDB(dbName);
  return new Promise((resolve, reject) => {
    const req = db.transaction('questions', 'readonly').objectStore('questions').get(id);
    req.onsuccess = () => resolve(req.result ? normalizeQuestionRecord(req.result) : null);
    req.onerror = () => reject(req.error);
  });
}

export async function getAllQuestions({ includeArchived = false, dbName = DEFAULT_DB_NAME } = {}) {
  const db = await openDB(dbName);
  return new Promise((resolve, reject) => {
    const req = db.transaction('questions', 'readonly').objectStore('questions').getAll();
    req.onsuccess = () => {
      let list = (req.result || []).map(normalizeQuestionRecord);
      if (!includeArchived) list = list.filter((q) => !q.archived);
      list.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
      resolve(list);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function getAllStoreRecords(storeName, dbName = DEFAULT_DB_NAME) {
  const db = await openDB(dbName);
  return new Promise((resolve, reject) => {
    if (!db.objectStoreNames.contains(storeName)) { resolve([]); return; }
    const req = db.transaction(storeName, 'readonly').objectStore(storeName).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}

export async function getRecentActivityLogs(limit = 15, dbName = DEFAULT_DB_NAME) {
  const logs = await getAllStoreRecords('activity_logs', dbName);
  logs.sort((a, b) => new Date(b.timestamp || 0) - new Date(a.timestamp || 0));
  return logs.slice(0, limit);
}

export async function addActivityLog(type, message, metadata = {}, dbName = DEFAULT_DB_NAME) {
  try {
    const db = await openDB(dbName);
    return new Promise((resolve, reject) => {
      const tx = db.transaction('activity_logs', 'readwrite');
      tx.objectStore('activity_logs').add({ type, message, metadata, timestamp: new Date().toISOString() });
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error);
    });
  } catch (err) { console.warn('[QCI] Falha ao gravar log:', err); }
}

export async function saveQuestion(payload, { allowUpdate = false, captureSource = 'manual', dbName = DEFAULT_DB_NAME } = {}) {
  if (!payload || !payload.enunciation || !payload.enunciation.trim()) {
    throw new Error('O enunciado da questão é obrigatório.');
  }

  let existing = payload.id ? await getQuestionById(payload.id, dbName) : null;
  const externalKey = existing ? existing.externalKey : buildExternalKey(payload);
  if (!existing) {
    const byKey = await findQuestionByExternalKey(externalKey, dbName);
    if (byKey && !allowUpdate) return { status: 'duplicate', existing: byKey };
    existing = byKey;
  }

  const now = new Date().toISOString();
  const nextReview = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

  const captureState = payload.captureState || (existing ? existing.captureState : 'manual_unconfirmed');
  const resolvedResult = payload.result
    ? payload.result
    : (existing ? existing.result : (UNCONFIRMED_CAPTURE_STATES.has(captureState) ? 'nao_confirmado' : 'errou'));

  const incomingTags = Array.isArray(payload.errorTags)
    ? Array.from(new Set(payload.errorTags.filter(Boolean)))
    : (payload.errorType ? [payload.errorType] : (existing ? existing.errorTags : (resolvedResult === 'nao_confirmado' ? [] : ['falta_conhecimento'])));

  const existingRec = existing && existing.reconstruction ? existing.reconstruction : {};
  const incomingRec = payload.reconstruction && typeof payload.reconstruction === 'object' ? payload.reconstruction : {};

  const mergedRec = {
    thoughtProcess: incomingRec.thoughtProcess !== undefined ? incomingRec.thoughtProcess : (existingRec.thoughtProcess || ''),
    whyMissed: incomingRec.whyMissed !== undefined ? incomingRec.whyMissed : (payload.justification !== undefined ? payload.justification : (existingRec.whyMissed || '')),
    correctRule: incomingRec.correctRule !== undefined ? incomingRec.correctRule : (existingRec.correctRule || ''),
    legalBasis: incomingRec.legalBasis !== undefined ? incomingRec.legalBasis : (existingRec.legalBasis || ''),
    jurisprudence: incomingRec.jurisprudence !== undefined ? incomingRec.jurisprudence : (existingRec.jurisprudence || ''),
    confusedInstitute: incomingRec.confusedInstitute !== undefined ? incomingRec.confusedInstitute : (existingRec.confusedInstitute || ''),
    distinction: incomingRec.distinction !== undefined ? incomingRec.distinction : (existingRec.distinction || ''),
    ruleOfThumb: incomingRec.ruleOfThumb !== undefined ? incomingRec.ruleOfThumb : (existingRec.ruleOfThumb || '')
  };

  const record = normalizeQuestionRecord({
    id: existing ? existing.id : generateUUID(),
    externalKey,
    originalId: payload.originalId !== undefined ? payload.originalId : (existing ? existing.originalId : ''),
    url: payload.url !== undefined ? payload.url : (existing ? existing.url : ''),
    platform: payload.platform || (existing ? existing.platform : 'manual'),
    questionType: payload.questionType || (existing ? existing.questionType : 'multipla_escolha'),
    captureSource: existing ? existing.captureSource || captureSource : captureSource,
    captureState,
    captureMeta: payload.captureMeta || (existing ? existing.captureMeta : { capturedFields: [], missingFields: [], verifiedInProduction: false }),
    capturedAt: existing ? existing.capturedAt : now,
    updatedAt: now,
    createdAt: existing ? existing.createdAt : now,
    archived: payload.archived !== undefined ? Boolean(payload.archived) : (existing ? Boolean(existing.archived) : false),
    archivedAt: payload.archivedAt !== undefined ? payload.archivedAt : (existing ? existing.archivedAt : null),
    board: payload.board !== undefined ? payload.board : (existing ? existing.board : ''),
    exam: payload.exam !== undefined ? payload.exam : (existing ? existing.exam : ''),
    role: payload.role !== undefined ? payload.role : (existing ? existing.role : ''),
    year: payload.year !== undefined ? payload.year : (existing ? existing.year : ''),
    discipline: (payload.discipline || (existing ? existing.discipline : 'Não informada')).trim(),
    subject: payload.subject !== undefined ? payload.subject.trim() : (existing ? existing.subject : ''),
    subsubjects: Array.isArray(payload.subsubjects) ? payload.subsubjects : (existing && Array.isArray(existing.subsubjects) ? existing.subsubjects : []),
    associatedText: payload.associatedText !== undefined ? payload.associatedText : (existing ? existing.associatedText : ''),
    enunciation: payload.enunciation.trim(),
    imageUrls: Array.isArray(payload.imageUrls) ? payload.imageUrls : (existing && Array.isArray(existing.imageUrls) ? existing.imageUrls : []),
    alternatives: Array.isArray(payload.alternatives) ? payload.alternatives : (existing && Array.isArray(existing.alternatives) ? existing.alternatives : []),
    userAnswer: payload.userAnswer !== undefined ? payload.userAnswer : (existing ? existing.userAnswer : ''),
    officialAnswer: payload.officialAnswer !== undefined ? payload.officialAnswer : (existing ? existing.officialAnswer : ''),
    professorComment: payload.professorComment !== undefined ? payload.professorComment : (existing ? existing.professorComment : ''),
    result: resolvedResult,
    confidence: payload.confidence !== undefined ? payload.confidence : (existing ? existing.confidence : ''),
    errorType: incomingTags[0] || '',
    errorTags: incomingTags,
    justification: mergedRec.whyMissed || (payload.justification !== undefined ? payload.justification : (existing ? existing.justification : '')),
    notes: payload.notes !== undefined ? payload.notes : (existing ? existing.notes : ''),
    reconstruction: mergedRec,
    difficulty: payload.difficulty || (existing ? existing.difficulty : 'media'),
    status: payload.status || (existing ? existing.status : 'pendente'),
    nextReviewDate: payload.nextReviewDate !== undefined ? payload.nextReviewDate : (existing ? existing.nextReviewDate : nextReview),
    reviewStage: payload.reviewStage !== undefined ? payload.reviewStage : (existing && Number.isInteger(existing.reviewStage) ? existing.reviewStage : 0),
    consecutiveCorrect: payload.consecutiveCorrect !== undefined ? payload.consecutiveCorrect : (existing && Number.isInteger(existing.consecutiveCorrect) ? existing.consecutiveCorrect : 0),
    reviewCount: payload.reviewCount !== undefined ? payload.reviewCount : (existing && Number.isInteger(existing.reviewCount) ? existing.reviewCount : 0),
    easeFactor: payload.easeFactor !== undefined ? payload.easeFactor : (existing ? existing.easeFactor : 2.3),
    lapseCount: payload.lapseCount !== undefined ? payload.lapseCount : (existing ? existing.lapseCount : 0)
  });

  const db = await openDB(dbName);
  await new Promise((resolve, reject) => {
    const tx = db.transaction('questions', 'readwrite');
    tx.objectStore('questions').put(record);
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(tx.error);
  });

  await addActivityLog(
    existing ? 'QUESTION_UPDATED' : 'QUESTION_SAVED',
    `${existing ? 'Questão atualizada' : 'Questão salva'} (${captureSource}): ${record.originalId || record.discipline}`,
    { id: record.id, result: record.result },
    dbName
  );
  return { status: existing ? 'updated' : 'saved', question: record };
}

export async function archiveQuestion(id, dbName = DEFAULT_DB_NAME) {
  const existing = await getQuestionById(id, dbName);
  if (!existing) return false;
  const now = new Date().toISOString();
  const updated = { ...existing, archived: true, archivedAt: now, updatedAt: now };
  const db = await openDB(dbName);
  await new Promise((resolve, reject) => {
    const tx = db.transaction('questions', 'readwrite');
    tx.objectStore('questions').put(updated);
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(tx.error);
  });
  await addActivityLog('QUESTION_ARCHIVED', `Questão arquivada (histórico preservado): ${existing.originalId || existing.discipline}`, { id }, dbName);
  return true;
}

export async function archiveQuestionsBulk(ids = [], dbName = DEFAULT_DB_NAME) {
  if (!Array.isArray(ids) || ids.length === 0) return 0;
  const db = await openDB(dbName);
  const now = new Date().toISOString();
  let count = 0;
  await new Promise((resolve, reject) => {
    const tx = db.transaction('questions', 'readwrite');
    const store = tx.objectStore('questions');
    ids.forEach((id) => {
      const req = store.get(id);
      req.onsuccess = () => {
        if (!req.result) return;
        const q = normalizeQuestionRecord(req.result);
        q.archived = true; q.archivedAt = now; q.updatedAt = now;
        store.put(q); count += 1;
      };
    });
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(tx.error);
  });
  await addActivityLog('QUESTION_BULK_ARCHIVED', `${count} questão(ões) arquivada(s) em lote.`, {}, dbName);
  return count;
}

export async function restoreArchivedQuestion(id, dbName = DEFAULT_DB_NAME) {
  const existing = await getQuestionById(id, dbName);
  if (!existing) return false;
  const now = new Date().toISOString();
  const updated = { ...existing, archived: false, archivedAt: null, updatedAt: now };
  const db = await openDB(dbName);
  await new Promise((resolve, reject) => {
    const tx = db.transaction('questions', 'readwrite');
    tx.objectStore('questions').put(updated);
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(tx.error);
  });
  await addActivityLog('QUESTION_RESTORED', `Questão restaurada do arquivo: ${existing.originalId || existing.discipline}`, { id }, dbName);
  return true;
}

export const deleteQuestion = archiveQuestion;
export const deleteQuestionsBulk = archiveQuestionsBulk;

export async function recordQuestionReview({ question, outcome, rating = '', perceivedDifficulty = '', chosenAnswer = '', confidence = '', notes = '', srsUpdate, dbName = DEFAULT_DB_NAME }) {
  const db = await openDB(dbName);
  const now = new Date().toISOString();
  const finalOutcome = outcome || srsUpdate.outcome || 'acertou_seguranca';
  const reviewRecord = {
    id: generateUUID(), questionId: question.id, originalId: question.originalId || '',
    discipline: question.discipline || '', subject: question.subject || '',
    outcome: finalOutcome, rating: rating || srsUpdate.rating || '',
    perceivedDifficulty: perceivedDifficulty || '',
    chosenAnswer, confidence: confidence || '', notes,
    intervalDays: srsUpdate.intervalDays || null,
    nextIntervalLabel: srsUpdate.intervalLabel, reviewedAt: now
  };
  const updatedQuestion = normalizeQuestionRecord({
    ...question,
    status: srsUpdate.status,
    reviewStage: srsUpdate.reviewStage,
    consecutiveCorrect: srsUpdate.consecutiveCorrect,
    reviewCount: srsUpdate.reviewCount,
    lapseCount: srsUpdate.lapseCount !== undefined ? srsUpdate.lapseCount : (question.lapseCount || 0),
    easeFactor: srsUpdate.easeFactor !== undefined ? srsUpdate.easeFactor : (question.easeFactor || 2.3),
    difficulty: perceivedDifficulty || question.difficulty || 'media',
    nextReviewDate: srsUpdate.nextReviewDate,
    lastReviewedAt: now,
    updatedAt: now
  });
  await new Promise((resolve, reject) => {
    const tx = db.transaction(['questions', 'reviews'], 'readwrite');
    tx.objectStore('questions').put(updatedQuestion);
    tx.objectStore('reviews').put(reviewRecord);
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(tx.error);
  });
  await addActivityLog('REVIEW_RECORDED', `Revisão registrada (${rating || finalOutcome}): ${question.originalId || question.discipline} → ${srsUpdate.intervalLabel}`, {}, dbName);
  return { question: updatedQuestion, review: reviewRecord };
}

export async function saveStudySession(sessionSummary, dbName = DEFAULT_DB_NAME) {
  const db = await openDB(dbName);
  const record = {
    ...sessionSummary,
    id: sessionSummary.id || generateUUID(),
    completedAt: sessionSummary.completedAt || new Date().toISOString()
  };
  await new Promise((resolve, reject) => {
    const tx = db.transaction('study_sessions', 'readwrite');
    tx.objectStore('study_sessions').put(record);
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(tx.error);
  });
  await addActivityLog(
    'STUDY_SESSION_COMPLETED',
    `Sessão concluída (${record.modeLabel}): ${record.answeredCount} questão(ões), ${record.hits} acerto(s), ${record.misses} erro(s).`,
    { sessionId: record.id },
    dbName
  );
  return record;
}

export async function getAllStudySessions(dbName = DEFAULT_DB_NAME) {
  const list = await getAllStoreRecords('study_sessions', dbName);
  list.sort((a, b) => new Date(b.completedAt || 0) - new Date(a.completedAt || 0));
  return list;
}

export async function getAllReviews(dbName = DEFAULT_DB_NAME) {
  const list = await getAllStoreRecords('reviews', dbName);
  list.sort((a, b) => new Date(b.reviewedAt || 0) - new Date(a.reviewedAt || 0));
  return list;
}

export async function getAllFlashcards(dbName = DEFAULT_DB_NAME) {
  const list = await getAllStoreRecords('flashcards', dbName);
  list.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
  return list;
}

export async function saveFlashcard(payload, dbName = DEFAULT_DB_NAME) {
  if (!payload || !payload.front || !payload.front.trim() || !payload.back || !payload.back.trim()) {
    throw new Error('Frente e verso do flashcard são obrigatórios.');
  }
  const db = await openDB(dbName);
  const now = new Date().toISOString();
  const history = Array.isArray(payload.reviewHistory) ? payload.reviewHistory : [];
  const record = {
    id: payload.id || generateUUID(),
    questionId: payload.questionId || '',
    sourceResult: payload.sourceResult || '',
    cardType: payload.cardType || 'frente_verso',
    front: payload.front.trim(),
    back: payload.back.trim(),
    discipline: (payload.discipline || 'Geral').trim(),
    subject: (payload.subject || '').trim(),
    difficulty: payload.difficulty || 'media',
    createdAt: payload.createdAt || now,
    updatedAt: now,
    lastReviewedAt: payload.lastReviewedAt || null,
    stage: Number.isInteger(payload.stage) ? payload.stage : 0,
    reviewCount: Number.isInteger(payload.reviewCount) ? payload.reviewCount : 0,
    correctCount: Number.isInteger(payload.correctCount) ? payload.correctCount : 0,
    consecutiveCorrect: Number.isInteger(payload.consecutiveCorrect) ? payload.consecutiveCorrect : 0,
    lapseCount: Number.isInteger(payload.lapseCount) ? payload.lapseCount : 0,
    easeFactor: typeof payload.easeFactor === 'number' ? payload.easeFactor : 2.3,
    nextReviewDate: payload.nextReviewDate || now,
    lastRating: payload.lastRating || '',
    lastConfidence: payload.lastConfidence || '',
    reviewHistory: history
  };
  await new Promise((resolve, reject) => {
    const tx = db.transaction('flashcards', 'readwrite');
    tx.objectStore('flashcards').put(record);
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(tx.error);
  });
  await addActivityLog('FLASHCARD_SAVED', `Flashcard salvo (${record.cardType}): ${record.discipline}`, {}, dbName);
  return record;
}

export async function deleteFlashcard(id, dbName = DEFAULT_DB_NAME) {
  const db = await openDB(dbName);
  await new Promise((resolve, reject) => {
    const tx = db.transaction('flashcards', 'readwrite');
    tx.objectStore('flashcards').delete(id);
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(tx.error);
  });
  return true;
}

// --- GRUPOS DE PRÁTICA INTERCALADA (FASE 5) ---
export async function getAllInterleavingGroups(dbName = DEFAULT_DB_NAME) {
  const list = await getAllStoreRecords('interleaving_groups', dbName);
  list.sort((a, b) => new Date(b.updatedAt || b.createdAt || 0) - new Date(a.updatedAt || a.createdAt || 0));
  return list;
}

export async function saveInterleavingGroup(payload, dbName = DEFAULT_DB_NAME) {
  if (!payload || !payload.name || !payload.name.trim()) {
    throw new Error('O nome do grupo de prática intercalada é obrigatório.');
  }
  const concepts = Array.isArray(payload.concepts)
    ? Array.from(new Set(payload.concepts.map((c) => String(c || '').trim()).filter(Boolean)))
    : [];
  if (concepts.length < 2) {
    throw new Error('Informe ao menos 2 conceitos ou assuntos semelhantes para alternar na prática intercalada.');
  }

  const db = await openDB(dbName);
  const now = new Date().toISOString();
  const record = {
    id: payload.id || generateUUID(),
    templateId: payload.templateId || '',
    name: payload.name.trim(),
    discipline: (payload.discipline || '').trim(),
    concepts,
    pedagogicalGoal: (payload.pedagogicalGoal || '').trim(),
    enabled: payload.enabled !== undefined ? Boolean(payload.enabled) : true,
    createdAt: payload.createdAt || now,
    updatedAt: now
  };

  await new Promise((resolve, reject) => {
    const tx = db.transaction('interleaving_groups', 'readwrite');
    tx.objectStore('interleaving_groups').put(record);
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(tx.error);
  });

  await addActivityLog('INTERLEAVING_GROUP_SAVED', `Grupo intercalado salvo: ${record.name} (${concepts.join(' vs. ')})`, { id: record.id }, dbName);
  return record;
}

export async function deleteInterleavingGroup(id, dbName = DEFAULT_DB_NAME) {
  const db = await openDB(dbName);
  await new Promise((resolve, reject) => {
    const tx = db.transaction('interleaving_groups', 'readwrite');
    tx.objectStore('interleaving_groups').delete(id);
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(tx.error);
  });
  await addActivityLog('INTERLEAVING_GROUP_DELETED', `Grupo intercalado removido: ${id}`, { id }, dbName);
  return true;
}

async function readChromePreferences() {
  try {
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
      const stored = await chrome.storage.local.get('qciSettings');
      return stored.qciSettings || null;
    }
  } catch (_) {}
  return null;
}

async function writeChromePreferences(prefs) {
  try {
    if (prefs && typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
      await chrome.storage.local.set({ qciSettings: prefs });
      return true;
    }
  } catch (_) {}
  return false;
}

function buildLogFingerprint(log) {
  return `${log.timestamp || ''}|${log.type || ''}|${log.message || ''}`;
}

export async function exportFullBackupData(dbName = DEFAULT_DB_NAME) {
  const [questions, reviews, flashcards, settings, activityLogs, interleavingGroups, studySessions, preferences] =
    await Promise.all([
      getAllQuestions({ includeArchived: true, dbName }),
      getAllReviews(dbName),
      getAllFlashcards(dbName),
      getAllStoreRecords('settings', dbName),
      getAllStoreRecords('activity_logs', dbName),
      getAllStoreRecords('interleaving_groups', dbName),
      getAllStoreRecords('study_sessions', dbName),
      readChromePreferences()
    ]);

  const backup = {
    app: 'QConcursos Caderno Inteligente',
    version: '2.0.0-fase7',
    schemaVersion: DB_VERSION,
    backupType: 'integral',
    exportedAt: new Date().toISOString(),
    counts: {
      questions: questions.length,
      activeQuestions: questions.filter((q) => !q.archived).length,
      archivedQuestions: questions.filter((q) => q.archived).length,
      reviews: reviews.length,
      flashcards: flashcards.length,
      settings: settings.length,
      activityLogs: activityLogs.length,
      interleavingGroups: interleavingGroups.length,
      studySessions: studySessions.length,
      hasPreferences: Boolean(preferences)
    },
    data: {
      questions, reviews, flashcards, settings,
      activity_logs: activityLogs,
      interleaving_groups: interleavingGroups,
      study_sessions: studySessions,
      preferences
    }
  };

  await addActivityLog('BACKUP_EXPORTED', `Backup integral exportado (${questions.length} questões, ${reviews.length} revisões, ${flashcards.length} flashcards, ${activityLogs.length} logs).`, { schemaVersion: DB_VERSION }, dbName);
  return backup;
}

export function validateBackupObject(obj) {
  if (!obj || typeof obj !== 'object') return { valid: false, error: 'Arquivo JSON inválido.' };
  const data = obj.data || obj;
  if (!Array.isArray(data.questions)) return { valid: false, error: 'Estrutura incompatível: lista de "questions" não encontrada.' };
  for (const q of data.questions) {
    if (!q || typeof q !== 'object' || !q.enunciation) return { valid: false, error: 'Há registros corrompidos ou sem enunciado no arquivo de backup.' };
  }
  return {
    valid: true,
    summary: {
      schemaVersion: obj.schemaVersion || 1,
      backupType: obj.backupType || 'legacy',
      questions: data.questions.length,
      archivedQuestions: data.questions.filter((q) => Boolean(q.archived)).length,
      reviews: Array.isArray(data.reviews) ? data.reviews.length : 0,
      flashcards: Array.isArray(data.flashcards) ? data.flashcards.length : 0,
      interleavingGroups: Array.isArray(data.interleaving_groups) ? data.interleaving_groups.length : 0,
      studySessions: Array.isArray(data.study_sessions) ? data.study_sessions.length : 0,
      settings: Array.isArray(data.settings) ? data.settings.length : 0,
      activityLogs: Array.isArray(data.activity_logs) ? data.activity_logs.length : 0,
      hasPreferences: Boolean(data.preferences),
      exportedAt: obj.exportedAt || null
    }
  };
}

export async function importFullBackupData(obj, mode = 'merge', dbName = DEFAULT_DB_NAME) {
  const validation = validateBackupObject(obj);
  if (!validation.valid) throw new Error(validation.error);

  const data = obj.data || obj;
  const incomingQuestions = (data.questions || []).map((q) =>
    normalizeQuestionRecord({ ...q, id: q.id || generateUUID(), externalKey: q.externalKey || buildExternalKey(q) })
  );
  const incomingReviews = Array.isArray(data.reviews) ? data.reviews : [];
  const incomingFlashcards = Array.isArray(data.flashcards) ? data.flashcards : [];
  const incomingSettings = Array.isArray(data.settings) ? data.settings : [];
  const incomingLogs = Array.isArray(data.activity_logs) ? data.activity_logs : [];
  const incomingGroups = Array.isArray(data.interleaving_groups) ? data.interleaving_groups : [];
  const incomingSessions = Array.isArray(data.study_sessions) ? data.study_sessions : [];

  const db = await openDB(dbName);
  const stores = ['questions', 'reviews', 'flashcards', 'settings', 'activity_logs', 'interleaving_groups', 'study_sessions'];
  let addedQuestions = 0;
  let skippedDuplicates = 0;
  let addedLogs = 0;
  let skippedDuplicateLogs = 0;

  if (mode === 'replace') {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(stores, 'readwrite');
      stores.forEach((s) => tx.objectStore(s).clear());
      incomingQuestions.forEach((q) => { tx.objectStore('questions').put(q); addedQuestions += 1; });
      incomingReviews.forEach((r) => { if (r && r.id) tx.objectStore('reviews').put(r); });
      incomingFlashcards.forEach((f) => { if (f && f.id) tx.objectStore('flashcards').put(f); });
      incomingSettings.forEach((s) => { if (s && s.key) tx.objectStore('settings').put(s); });
      incomingLogs.forEach((l) => {
        if (l && l.message) {
          const { id, ...rest } = l;
          tx.objectStore('activity_logs').add(rest);
          addedLogs += 1;
        }
      });
      incomingGroups.forEach((g) => { if (g && g.id) tx.objectStore('interleaving_groups').put(g); });
      incomingSessions.forEach((s) => { if (s && s.id) tx.objectStore('study_sessions').put(s); });
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error);
    });
  } else {
    const [existingQuestions, existingLogs] = await Promise.all([
      getAllQuestions({ includeArchived: true, dbName }),
      getAllStoreRecords('activity_logs', dbName)
    ]);
    const existingKeys = new Set(existingQuestions.map((q) => q.externalKey));
    const existingLogFingerprints = new Set(existingLogs.map(buildLogFingerprint));

    await new Promise((resolve, reject) => {
      const tx = db.transaction(stores, 'readwrite');
      const qStore = tx.objectStore('questions');
      const logStore = tx.objectStore('activity_logs');

      incomingQuestions.forEach((q) => {
        if (existingKeys.has(q.externalKey)) {
          skippedDuplicates += 1;
          return;
        }
        existingKeys.add(q.externalKey);
        qStore.put(q);
        addedQuestions += 1;
      });
      incomingReviews.forEach((r) => { if (r && r.id) tx.objectStore('reviews').put(r); });
      incomingFlashcards.forEach((f) => { if (f && f.id) tx.objectStore('flashcards').put(f); });
      incomingSettings.forEach((s) => { if (s && s.key) tx.objectStore('settings').put(s); });
      incomingLogs.forEach((l) => {
        if (!l || !l.message) return;
        const fp = buildLogFingerprint(l);
        if (existingLogFingerprints.has(fp)) {
          skippedDuplicateLogs += 1;
          return;
        }
        existingLogFingerprints.add(fp);
        const { id, ...rest } = l;
        logStore.add(rest);
        addedLogs += 1;
      });
      incomingGroups.forEach((g) => { if (g && g.id) tx.objectStore('interleaving_groups').put(g); });
      incomingSessions.forEach((s) => { if (s && s.id) tx.objectStore('study_sessions').put(s); });

      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error);
    });
  }

  let preferencesRestored = false;
  if (data.preferences) preferencesRestored = await writeChromePreferences(data.preferences);

  await addActivityLog(
    mode === 'replace' ? 'BACKUP_RESTORED' : 'BACKUP_MERGED',
    `Importação (${mode}): ${addedQuestions} questão(ões) adicionada(s), ${skippedDuplicates} duplicada(s), ${addedLogs} log(s) importado(s).`,
    { addedQuestions, skippedDuplicates, addedLogs, skippedDuplicateLogs, preferencesRestored },
    dbName
  );

  return {
    mode,
    addedQuestions,
    skippedDuplicates,
    reviews: incomingReviews.length,
    flashcards: incomingFlashcards.length,
    settings: incomingSettings.length,
    addedLogs,
    skippedDuplicateLogs,
    preferencesRestored
  };
}

export async function getPopupStats(dbName = DEFAULT_DB_NAME) {
  const all = await getAllQuestions({ includeArchived: false, dbName });
  all.sort((a, b) => new Date(b.updatedAt || b.createdAt) - new Date(a.updatedAt || a.createdAt));
  return {
    totalQuestions: all.length,
    totalErrors: all.filter((q) => q.result === 'errou').length,
    totalDoubts: all.filter((q) => q.result === 'acertou_duvida').length,
    recent: all.slice(0, 5).map((q) => ({
      id: q.id,
      originalId: q.originalId || 'Manual',
      discipline: q.discipline || 'Sem disciplina',
      subject: q.subject || '',
      result: q.result,
      captureSource: q.captureSource || 'manual',
      updatedAt: q.updatedAt || q.createdAt
    }))
  };
}
