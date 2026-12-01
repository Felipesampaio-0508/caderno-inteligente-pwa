// src/core/supabase-sync.js — v2.1.0-cloud
// Motor de Sincronização Bidirecional em Tempo Real com Supabase (PostgreSQL + Auth REST).
// Funciona tanto na Extensão Chrome (MV3 Service Worker / Dashboard) quanto na Versão Web/PWA.

import {
  openDB,
  getAllQuestions,
  getAllReviews,
  getAllFlashcards,
  getAllInterleavingGroups,
  getAllStudySessions,
  normalizeQuestionRecord,
  buildExternalKey,
  addActivityLog
} from '../db/database.js';

const CLOUD_STORAGE_KEY = 'qciCloudConfig';
let syncInProgress = false;

export const DEFAULT_CLOUD_CONFIG = {
  enabled: false,
  autoSync: true,
  supabaseUrl: '',
  supabaseAnonKey: '',
  userEmail: '',
  userId: '',
  accessToken: '',
  refreshToken: '',
  expiresAt: 0,
  lastSyncAt: null,
  lastSyncStatus: 'not_configured',
  lastSyncMessage: 'Sincronização em nuvem não configurada.'
};

export function validateSupabaseUrl(rawUrl) {
  const trimmed = String(rawUrl || '').trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return '';
    return parsed.origin;
  } catch (_) {
    return '';
  }
}

export async function getCloudConfig() {
  try {
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
      const res = await chrome.storage.local.get(CLOUD_STORAGE_KEY);
      return { ...DEFAULT_CLOUD_CONFIG, ...(res[CLOUD_STORAGE_KEY] || {}) };
    }
  } catch (_) {}
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(CLOUD_STORAGE_KEY);
      if (raw) return { ...DEFAULT_CLOUD_CONFIG, ...JSON.parse(raw) };
    }
  } catch (_) {}
  return { ...DEFAULT_CLOUD_CONFIG };
}

export async function saveCloudConfig(partial) {
  const current = await getCloudConfig();
  const updated = { ...current, ...partial };
  try {
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
      await chrome.storage.local.set({ [CLOUD_STORAGE_KEY]: updated });
    }
  } catch (_) {}
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(CLOUD_STORAGE_KEY, JSON.stringify(updated));
    }
  } catch (_) {}
  return updated;
}

export async function disconnectCloudAccount() {
  return saveCloudConfig({
    enabled: false,
    userId: '',
    accessToken: '',
    refreshToken: '',
    expiresAt: 0,
    lastSyncStatus: 'disconnected',
    lastSyncMessage: 'Conta desconectada deste dispositivo (seus dados locais permanecem salvos).'
  });
}

// --- AUTENTICAÇÃO SUPABASE (EMAIL + SENHA) ---
export async function signUpSupabaseAccount({ supabaseUrl, supabaseAnonKey, email, password }) {
  const cleanUrl = validateSupabaseUrl(supabaseUrl);
  if (!cleanUrl) throw new Error('Informe uma URL válida do projeto Supabase (ex.: https://xyz.supabase.co).');
  const anonKey = String(supabaseAnonKey || '').trim();
  if (!anonKey) throw new Error('Informe a chave pública (anon/publishable key) do Supabase.');
  if (!email || !password || password.length < 6) {
    throw new Error('Informe um e-mail válido e uma senha com pelo menos 6 caracteres.');
  }

  const resp = await fetch(`${cleanUrl}/auth/v1/signup`, {
    method: 'POST',
    headers: {
      apikey: anonKey,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ email: email.trim(), password })
  });

  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error(data.msg || data.error_description || data.message || `Erro ao criar conta (${resp.status}).`);
  }

  if (data.access_token && data.user && data.user.id) {
    const expiresAt = Date.now() + Number(data.expires_in || 3600) * 1000;
    const cfg = await saveCloudConfig({
      enabled: true,
      autoSync: true,
      supabaseUrl: cleanUrl,
      supabaseAnonKey: anonKey,
      userEmail: data.user.email || email.trim(),
      userId: data.user.id,
      accessToken: data.access_token,
      refreshToken: data.refresh_token || '',
      expiresAt,
      lastSyncStatus: 'authenticated',
      lastSyncMessage: 'Conta criada e conectada com sucesso!'
    });
    return { ok: true, needsEmailConfirmation: false, config: cfg };
  }

  await saveCloudConfig({
    supabaseUrl: cleanUrl,
    supabaseAnonKey: anonKey,
    userEmail: email.trim(),
    lastSyncStatus: 'pending_confirmation',
    lastSyncMessage: 'Verifique seu e-mail para confirmar o cadastro e depois clique em Entrar.'
  });
  return { ok: true, needsEmailConfirmation: true };
}

export async function signInSupabaseAccount({ supabaseUrl, supabaseAnonKey, email, password }) {
  const cleanUrl = validateSupabaseUrl(supabaseUrl);
  if (!cleanUrl) throw new Error('Informe uma URL válida do projeto Supabase (ex.: https://xyz.supabase.co).');
  const anonKey = String(supabaseAnonKey || '').trim();
  if (!anonKey) throw new Error('Informe a chave pública (anon/publishable key) do Supabase.');
  if (!email || !password) throw new Error('Informe e-mail e senha.');

  const resp = await fetch(`${cleanUrl}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: {
      apikey: anonKey,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ email: email.trim(), password })
  });

  const data = await resp.json().catch(() => ({}));
  if (!resp.ok || !data.access_token || !data.user) {
    throw new Error(data.error_description || data.msg || data.message || `Falha no login (${resp.status}).`);
  }

  const expiresAt = Date.now() + Number(data.expires_in || 3600) * 1000;
  const cfg = await saveCloudConfig({
    enabled: true,
    autoSync: true,
    supabaseUrl: cleanUrl,
    supabaseAnonKey: anonKey,
    userEmail: data.user.email || email.trim(),
    userId: data.user.id,
    accessToken: data.access_token,
    refreshToken: data.refresh_token || '',
    expiresAt,
    lastSyncStatus: 'authenticated',
    lastSyncMessage: 'Conectado ao Supabase!'
  });

  return { ok: true, config: cfg };
}

async function ensureValidSession(config) {
  if (!config || !config.enabled || !config.supabaseUrl || !config.supabaseAnonKey || !config.userId) {
    return null;
  }
  const now = Date.now();
  if (config.accessToken && config.expiresAt && now < config.expiresAt - 60000) {
    return config;
  }
  if (!config.refreshToken) {
    return config.accessToken ? config : null;
  }

  const resp = await fetch(`${config.supabaseUrl}/auth/v1/token?grant_type=refresh_token`, {
    method: 'POST',
    headers: {
      apikey: config.supabaseAnonKey,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ refresh_token: config.refreshToken })
  });

  if (!resp.ok) {
    await saveCloudConfig({
      lastSyncStatus: 'auth_expired',
      lastSyncMessage: 'Sessão expirada. Faça login novamente na aba Nuvem & PWA.'
    });
    throw new Error('Sessão expirada no Supabase. Faça login novamente.');
  }

  const data = await resp.json();
  const expiresAt = Date.now() + Number(data.expires_in || 3600) * 1000;
  return saveCloudConfig({
    accessToken: data.access_token,
    refreshToken: data.refresh_token || config.refreshToken,
    expiresAt
  });
}

// --- MAPEAMENTO LOCAL <-> POSTGRESQL (SNAKE_CASE) ---
export function toCloudQuestion(q, userId) {
  return {
    user_id: userId,
    id: q.id,
    external_key: q.externalKey || buildExternalKey(q),
    original_id: q.originalId || '',
    url: q.url || '',
    platform: q.platform || 'qconcursos',
    question_type: q.questionType || 'multipla_escolha',
    capture_source: q.captureSource || 'manual',
    capture_state: q.captureState || 'manual_unconfirmed',
    capture_meta: q.captureMeta || {},
    captured_at: q.capturedAt || q.createdAt || new Date().toISOString(),
    created_at: q.createdAt || new Date().toISOString(),
    updated_at: q.updatedAt || q.createdAt || new Date().toISOString(),
    archived: Boolean(q.archived),
    archived_at: q.archivedAt || null,
    board: q.board || '',
    exam: q.exam || '',
    role: q.role || '',
    year: q.year || '',
    discipline: q.discipline || 'Não informada',
    subject: q.subject || '',
    subsubjects: Array.isArray(q.subsubjects) ? q.subsubjects : [],
    associated_text: q.associatedText || '',
    enunciation: q.enunciation || '',
    image_urls: Array.isArray(q.imageUrls) ? q.imageUrls : [],
    alternatives: Array.isArray(q.alternatives) ? q.alternatives : [],
    user_answer: q.userAnswer || '',
    official_answer: q.officialAnswer || '',
    professor_comment: q.professorComment || '',
    result: q.result || 'nao_confirmado',
    confidence: q.confidence || '',
    error_type: q.errorType || '',
    error_tags: Array.isArray(q.errorTags) ? q.errorTags : [],
    justification: q.justification || '',
    notes: q.notes || '',
    reconstruction: q.reconstruction || {},
    difficulty: q.difficulty || 'media',
    status: q.status || 'pendente',
    next_review_date: q.nextReviewDate || null,
    review_stage: Number.isInteger(q.reviewStage) ? q.reviewStage : 0,
    consecutive_correct: Number.isInteger(q.consecutiveCorrect) ? q.consecutiveCorrect : 0,
    review_count: Number.isInteger(q.reviewCount) ? q.reviewCount : 0,
    ease_factor: typeof q.easeFactor === 'number' ? q.easeFactor : 2.3,
    lapse_count: Number.isInteger(q.lapseCount) ? q.lapseCount : 0
  };
}

export function fromCloudQuestion(row, overrideLocalId = null) {
  return normalizeQuestionRecord({
    id: overrideLocalId || row.id,
    externalKey: row.external_key,
    originalId: row.original_id || '',
    url: row.url || '',
    platform: row.platform || 'qconcursos',
    questionType: row.question_type || 'multipla_escolha',
    captureSource: row.capture_source || 'manual',
    captureState: row.capture_state || 'manual_unconfirmed',
    captureMeta: row.capture_meta || { capturedFields: [], missingFields: [], verifiedInProduction: false },
    capturedAt: row.captured_at || row.created_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at || row.created_at,
    archived: Boolean(row.archived),
    archivedAt: row.archived_at || null,
    board: row.board || '',
    exam: row.exam || '',
    role: row.role || '',
    year: row.year || '',
    discipline: row.discipline || 'Não informada',
    subject: row.subject || '',
    subsubjects: Array.isArray(row.subsubjects) ? row.subsubjects : [],
    associatedText: row.associated_text || '',
    enunciation: row.enunciation || '',
    imageUrls: Array.isArray(row.image_urls) ? row.image_urls : [],
    alternatives: Array.isArray(row.alternatives) ? row.alternatives : [],
    userAnswer: row.user_answer || '',
    officialAnswer: row.official_answer || '',
    professorComment: row.professor_comment || '',
    result: row.result || 'nao_confirmado',
    confidence: row.confidence || '',
    errorType: row.error_type || '',
    errorTags: Array.isArray(row.error_tags) ? row.error_tags : [],
    justification: row.justification || '',
    notes: row.notes || '',
    reconstruction: row.reconstruction || {},
    difficulty: row.difficulty || 'media',
    status: row.status || 'pendente',
    nextReviewDate: row.next_review_date || null,
    reviewStage: Number(row.review_stage || 0),
    consecutiveCorrect: Number(row.consecutive_correct || 0),
    reviewCount: Number(row.review_count || 0),
    easeFactor: Number(row.ease_factor || 2.3),
    lapseCount: Number(row.lapse_count || 0)
  });
}

export function toCloudReview(r, userId) {
  return {
    user_id: userId,
    id: r.id,
    question_id: r.questionId,
    original_id: r.originalId || '',
    discipline: r.discipline || '',
    subject: r.subject || '',
    outcome: r.outcome,
    rating: r.rating || '',
    perceived_difficulty: r.perceivedDifficulty || '',
    chosen_answer: r.chosenAnswer || '',
    confidence: r.confidence || '',
    notes: r.notes || '',
    interval_days: r.intervalDays ?? null,
    next_interval_label: r.nextIntervalLabel || '',
    reviewed_at: r.reviewedAt || new Date().toISOString()
  };
}

export function fromCloudReview(row) {
  return {
    id: row.id,
    questionId: row.question_id,
    originalId: row.original_id || '',
    discipline: row.discipline || '',
    subject: row.subject || '',
    outcome: row.outcome,
    rating: row.rating || '',
    perceivedDifficulty: row.perceived_difficulty || '',
    chosenAnswer: row.chosen_answer || '',
    confidence: row.confidence || '',
    notes: row.notes || '',
    intervalDays: row.interval_days ?? null,
    nextIntervalLabel: row.next_interval_label || '',
    reviewedAt: row.reviewed_at
  };
}

export function toCloudFlashcard(fc, userId) {
  return {
    user_id: userId,
    id: fc.id,
    question_id: fc.questionId || '',
    source_result: fc.sourceResult || '',
    card_type: fc.cardType || 'frente_verso',
    front: fc.front,
    back: fc.back,
    discipline: fc.discipline || 'Geral',
    subject: fc.subject || '',
    difficulty: fc.difficulty || 'media',
    created_at: fc.createdAt || new Date().toISOString(),
    updated_at: fc.updatedAt || fc.createdAt || new Date().toISOString(),
    last_reviewed_at: fc.lastReviewedAt || null,
    stage: Number(fc.stage || 0),
    review_count: Number(fc.reviewCount || 0),
    correct_count: Number(fc.correctCount || 0),
    consecutive_correct: Number(fc.consecutiveCorrect || 0),
    lapse_count: Number(fc.lapseCount || 0),
    ease_factor: Number(fc.easeFactor || 2.3),
    next_review_date: fc.nextReviewDate || null,
    last_rating: fc.lastRating || '',
    last_confidence: fc.lastConfidence || '',
    review_history: Array.isArray(fc.reviewHistory) ? fc.reviewHistory : []
  };
}

export function fromCloudFlashcard(row) {
  return {
    id: row.id,
    questionId: row.question_id || '',
    sourceResult: row.source_result || '',
    cardType: row.card_type || 'frente_verso',
    front: row.front,
    back: row.back,
    discipline: row.discipline || 'Geral',
    subject: row.subject || '',
    difficulty: row.difficulty || 'media',
    createdAt: row.created_at,
    updatedAt: row.updated_at || row.created_at,
    lastReviewedAt: row.last_reviewed_at || null,
    stage: Number(row.stage || 0),
    reviewCount: Number(row.review_count || 0),
    correctCount: Number(row.correct_count || 0),
    consecutiveCorrect: Number(row.consecutive_correct || 0),
    lapseCount: Number(row.lapse_count || 0),
    easeFactor: Number(row.ease_factor || 2.3),
    nextReviewDate: row.next_review_date || null,
    lastRating: row.last_rating || '',
    lastConfidence: row.last_confidence || '',
    reviewHistory: Array.isArray(row.review_history) ? row.review_history : []
  };
}

export function toCloudInterleavingGroup(g, userId) {
  return {
    user_id: userId,
    id: g.id,
    template_id: g.templateId || '',
    name: g.name,
    discipline: g.discipline || '',
    concepts: Array.isArray(g.concepts) ? g.concepts : [],
    pedagogical_goal: g.pedagogicalGoal || '',
    enabled: g.enabled !== false,
    created_at: g.createdAt || new Date().toISOString(),
    updated_at: g.updatedAt || g.createdAt || new Date().toISOString()
  };
}

export function fromCloudInterleavingGroup(row) {
  return {
    id: row.id,
    templateId: row.template_id || '',
    name: row.name,
    discipline: row.discipline || '',
    concepts: Array.isArray(row.concepts) ? row.concepts : [],
    pedagogicalGoal: row.pedagogical_goal || '',
    enabled: row.enabled !== false,
    createdAt: row.created_at,
    updatedAt: row.updated_at || row.created_at
  };
}

export function toCloudStudySession(s, userId) {
  return {
    user_id: userId,
    id: s.id,
    mode: s.mode || 'rapida',
    mode_label: s.modeLabel || '',
    completed_at: s.completedAt || new Date().toISOString(),
    answered_count: Number(s.answeredCount || 0),
    hits: Number(s.hits || 0),
    misses: Number(s.misses || 0),
    doubts: Number(s.doubts || 0),
    avg_confidence: Number(s.avgConfidence || 0),
    avg_confidence_label: s.avgConfidenceLabel || '',
    weak_subjects: Array.isArray(s.weakSubjects) ? s.weakSubjects : [],
    next_reviews: Array.isArray(s.nextReviews) ? s.nextReviews : []
  };
}

export function fromCloudStudySession(row) {
  return {
    id: row.id,
    mode: row.mode || 'rapida',
    modeLabel: row.mode_label || '',
    completedAt: row.completed_at,
    answeredCount: Number(row.answered_count || 0),
    hits: Number(row.hits || 0),
    misses: Number(row.misses || 0),
    doubts: Number(row.doubts || 0),
    avgConfidence: Number(row.avg_confidence || 0),
    avgConfidenceLabel: row.avg_confidence_label || '',
    weakSubjects: Array.isArray(row.weak_subjects) ? row.weak_subjects : [],
    nextReviews: Array.isArray(row.next_reviews) ? row.next_reviews : []
  };
}

async function fetchCloudTable(config, table) {
  const resp = await fetch(`${config.supabaseUrl}/rest/v1/${table}?select=*&user_id=eq.${encodeURIComponent(config.userId)}`, {
    method: 'GET',
    headers: {
      apikey: config.supabaseAnonKey,
      Authorization: `Bearer ${config.accessToken}`
    }
  });
  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    throw new Error(`Falha ao ler ${table} (${resp.status}): ${errText.slice(0, 140)}`);
  }
  return resp.json();
}

async function upsertCloudTable(config, table, rows, onConflict = 'user_id,id') {
  if (!Array.isArray(rows) || rows.length === 0) return;
  const resp = await fetch(`${config.supabaseUrl}/rest/v1/${table}?on_conflict=${encodeURIComponent(onConflict)}`, {
    method: 'POST',
    headers: {
      apikey: config.supabaseAnonKey,
      Authorization: `Bearer ${config.accessToken}`,
      'Content-Type': 'application/json',
      Prefer: 'resolution=merge-duplicates,return=minimal'
    },
    body: JSON.stringify(rows)
  });
  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    throw new Error(`Falha ao gravar ${table} (${resp.status}): ${errText.slice(0, 140)}`);
  }
}

/**
 * Executa sincronização bidirecional não destrutiva entre IndexedDB local e Supabase.
 */
export async function syncWithSupabase({ dbName, silent = false } = {}) {
  if (syncInProgress) {
    return { ok: false, skipped: true, reason: 'Sincronização já em andamento.' };
  }

  let config = await getCloudConfig();
  if (!config.enabled || !config.supabaseUrl || !config.supabaseAnonKey || !config.userId) {
    return { ok: false, skipped: true, reason: 'Sincronização em nuvem não configurada.' };
  }

  syncInProgress = true;
  try {
    config = await ensureValidSession(config);
    const userId = config.userId;

    const [
      localQuestions,
      localReviews,
      localFlashcards,
      localGroups,
      localSessions,
      remoteQuestions,
      remoteReviews,
      remoteFlashcards,
      remoteGroups,
      remoteSessions
    ] = await Promise.all([
      getAllQuestions({ includeArchived: true, dbName }),
      getAllReviews(dbName),
      getAllFlashcards(dbName),
      getAllInterleavingGroups(dbName),
      getAllStudySessions(dbName),
      fetchCloudTable(config, 'qci_questions'),
      fetchCloudTable(config, 'qci_reviews'),
      fetchCloudTable(config, 'qci_flashcards'),
      fetchCloudTable(config, 'qci_interleaving_groups'),
      fetchCloudTable(config, 'qci_study_sessions')
    ]);

    const stats = { pushed: 0, pulled: 0 };

    // 1. Merge Questions (por externalKey)
    const localQByKey = new Map(localQuestions.map((q) => [q.externalKey || buildExternalKey(q), q]));
    const remoteQByKey = new Map(remoteQuestions.map((r) => [r.external_key, r]));

    const questionsToPush = [];
    const questionsToPull = [];

    for (const [key, lq] of localQByKey.entries()) {
      const rq = remoteQByKey.get(key);
      if (!rq) {
        questionsToPush.push(toCloudQuestion(lq, userId));
      } else {
        const lTime = new Date(lq.updatedAt || lq.createdAt || 0).getTime();
        const rTime = new Date(rq.updated_at || rq.created_at || 0).getTime();
        if (lTime > rTime + 1000) {
          questionsToPush.push(toCloudQuestion({ ...lq, id: rq.id }, userId));
        } else if (rTime > lTime + 1000) {
          questionsToPull.push(fromCloudQuestion(rq, lq.id));
        }
      }
    }

    for (const [key, rq] of remoteQByKey.entries()) {
      if (!localQByKey.has(key)) {
        questionsToPull.push(fromCloudQuestion(rq));
      }
    }

    // 2. Merge Reviews (união imutável por id)
    const localRevIds = new Set(localReviews.map((r) => r.id));
    const remoteRevIds = new Set(remoteReviews.map((r) => r.id));
    const reviewsToPush = localReviews.filter((r) => !remoteRevIds.has(r.id)).map((r) => toCloudReview(r, userId));
    const reviewsToPull = remoteReviews.filter((r) => !localRevIds.has(r.id)).map(fromCloudReview);

    // 3. Merge Flashcards (por id, mais recente vence)
    const localFcMap = new Map(localFlashcards.map((f) => [f.id, f]));
    const remoteFcMap = new Map(remoteFlashcards.map((f) => [f.id, f]));
    const flashcardsToPush = [];
    const flashcardsToPull = [];

    for (const [id, lfc] of localFcMap.entries()) {
      const rfc = remoteFcMap.get(id);
      if (!rfc) flashcardsToPush.push(toCloudFlashcard(lfc, userId));
      else {
        const lTime = new Date(lfc.updatedAt || lfc.createdAt || 0).getTime();
        const rTime = new Date(rfc.updated_at || rfc.created_at || 0).getTime();
        if (lTime > rTime + 1000) flashcardsToPush.push(toCloudFlashcard(lfc, userId));
        else if (rTime > lTime + 1000) flashcardsToPull.push(fromCloudFlashcard(rfc));
      }
    }
    for (const [id, rfc] of remoteFcMap.entries()) {
      if (!localFcMap.has(id)) flashcardsToPull.push(fromCloudFlashcard(rfc));
    }

    // 4. Merge Interleaving Groups (por id, mais recente vence)
    const localIgMap = new Map(localGroups.map((g) => [g.id, g]));
    const remoteIgMap = new Map(remoteGroups.map((g) => [g.id, g]));
    const groupsToPush = [];
    const groupsToPull = [];

    for (const [id, lig] of localIgMap.entries()) {
      const rig = remoteIgMap.get(id);
      if (!rig) groupsToPush.push(toCloudInterleavingGroup(lig, userId));
      else {
        const lTime = new Date(lig.updatedAt || lig.createdAt || 0).getTime();
        const rTime = new Date(rig.updated_at || rig.created_at || 0).getTime();
        if (lTime > rTime + 1000) groupsToPush.push(toCloudInterleavingGroup(lig, userId));
        else if (rTime > lTime + 1000) groupsToPull.push(fromCloudInterleavingGroup(rig));
      }
    }
    for (const [id, rig] of remoteIgMap.entries()) {
      if (!localIgMap.has(id)) groupsToPull.push(fromCloudInterleavingGroup(rig));
    }

    // 5. Merge Study Sessions (união por id)
    const localSessIds = new Set(localSessions.map((s) => s.id));
    const remoteSessIds = new Set(remoteSessions.map((s) => s.id));
    const sessionsToPush = localSessions.filter((s) => !remoteSessIds.has(s.id)).map((s) => toCloudStudySession(s, userId));
    const sessionsToPull = remoteSessions.filter((s) => !localSessIds.has(s.id)).map(fromCloudStudySession);

    // Aplicar pulls no IndexedDB local em uma única transação limpa
    const totalPull = questionsToPull.length + reviewsToPull.length + flashcardsToPull.length + groupsToPull.length + sessionsToPull.length;
    if (totalPull > 0) {
      const db = await openDB(dbName);
      await new Promise((resolve, reject) => {
        const tx = db.transaction(['questions', 'reviews', 'flashcards', 'interleaving_groups', 'study_sessions'], 'readwrite');
        questionsToPull.forEach((q) => tx.objectStore('questions').put(q));
        reviewsToPull.forEach((r) => tx.objectStore('reviews').put(r));
        flashcardsToPull.forEach((f) => tx.objectStore('flashcards').put(f));
        groupsToPull.forEach((g) => tx.objectStore('interleaving_groups').put(g));
        sessionsToPull.forEach((s) => tx.objectStore('study_sessions').put(s));
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => reject(tx.error);
      });
    }

    // Enviar pushes para o Supabase
    await Promise.all([
      upsertCloudTable(config, 'qci_questions', questionsToPush, 'user_id,external_key'),
      upsertCloudTable(config, 'qci_reviews', reviewsToPush, 'user_id,id'),
      upsertCloudTable(config, 'qci_flashcards', flashcardsToPush, 'user_id,id'),
      upsertCloudTable(config, 'qci_interleaving_groups', groupsToPush, 'user_id,id'),
      upsertCloudTable(config, 'qci_study_sessions', sessionsToPush, 'user_id,id')
    ]);

    stats.pushed = questionsToPush.length + reviewsToPush.length + flashcardsToPush.length + groupsToPush.length + sessionsToPush.length;
    stats.pulled = totalPull;

    const nowIso = new Date().toISOString();
    const summaryMsg = stats.pushed === 0 && stats.pulled === 0
      ? 'Tudo sincronizado com a nuvem.'
      : `Sincronizado: ${stats.pushed} enviado(s), ${stats.pulled} recebido(s).`;

    await saveCloudConfig({
      lastSyncAt: nowIso,
      lastSyncStatus: 'synced',
      lastSyncMessage: summaryMsg
    });

    if (!silent && (stats.pushed > 0 || stats.pulled > 0)) {
      await addActivityLog('CLOUD_SYNC_COMPLETED', summaryMsg, stats, dbName);
    }

    return { ok: true, ...stats, lastSyncAt: nowIso, message: summaryMsg };
  } catch (err) {
    const errMsg = (err && err.message) || 'Erro na sincronização em nuvem.';
    await saveCloudConfig({
      lastSyncStatus: 'error',
      lastSyncMessage: errMsg
    });
    return { ok: false, error: errMsg };
  } finally {
    syncInProgress = false;
  }
}
