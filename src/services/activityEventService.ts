import { Prisma } from "@prisma/client";
import { prisma } from "./prisma.js";

export type TelemetryEventInput = {
  courseId: string;
  moduleNo?: number | null;
  topicId?: string | null;
  eventType: string;
  payload?: Prisma.JsonValue;
  occurredAt?: Date | null;
};

export type LearnerStatusRow = {
  eventId: string;
  userId: string;
  courseId: string;
  fullName?: string | null;
  email?: string | null;
  moduleNo: number | null;
  moduleName?: string | null;
  topicId: string | null;
  eventType: string;
  derivedStatus: string | null;
  statusReason: string | null;
  createdAt: Date;
  analysis?: StruggleAnalysis | null;
  persona?: {
    key: string;
    summary: string | null;
  } | null;
  aiSummary?: string | null;
  completionRate?: number;
  theme?: string | null;
};

export type StruggleType = 'No Interest' | 'No Time' | 'Not Engaging' | 'No Understanding' | 'None';

export type StruggleAnalysis = {
  dominantStruggle: StruggleType;
  severity: 'Low' | 'Medium' | 'High';
  scores: Record<StruggleType, number>;
  contentFriction: boolean;
  explanation: string;
  signals: string[];
};

const VIDEO_EVENT_PREFIXES = ["video.play", "video.resume", "video.buffer.end", "progress.snapshot", "persona.", "notes.", "lesson.", "cold_call.", "tutor.response"];
const FRICTION_EVENT_PREFIXES = ["quiz.fail", "quiz.retry", "tutor.prompt", "cold_call.star", "cold_call.submit", "tutor.response_received", "content.friction"];
const ATTENTION_EVENT_PREFIXES = ["idle.", "video.pause", "video.buffer.start", "lesson.locked_click"];

export function classifyEvent(eventType: string, payload?: Prisma.JsonValue): { derivedStatus?: string; statusReason?: string } {
  const normalized = eventType.toLowerCase();

  if (ATTENTION_EVENT_PREFIXES.some((prefix) => normalized.startsWith(prefix))) {
    return {
      derivedStatus: "attention_drift",
      statusReason: buildReason(eventType, payload, "Idle or pause pattern detected"),
    };
  }

  if (FRICTION_EVENT_PREFIXES.some((prefix) => normalized.startsWith(prefix))) {
    return {
      derivedStatus: "content_friction",
      statusReason: buildReason(eventType, payload, "Learner signaled friction"),
    };
  }

  if (VIDEO_EVENT_PREFIXES.some((prefix) => normalized.startsWith(prefix))) {
    return {
      derivedStatus: "engaged",
      statusReason: buildReason(eventType, payload, "Learner interacting with content"),
    };
  }

  return {};
}

function buildReason(eventType: string, payload: Prisma.JsonValue | undefined, fallback: string): string {
  if (typeof payload === "object" && payload && "reason" in (payload as Record<string, unknown>)) {
    const possible = (payload as Record<string, unknown>).reason;
    if (typeof possible === "string" && possible.trim()) {
      return possible;
    }
  }
  return `${fallback} (${eventType})`;
}

export async function recordActivityEvents(userId: string, events: TelemetryEventInput[]): Promise<void> {
  if (events.length === 0) {
    return;
  }

  const rows = events.map((event) => {
    const { derivedStatus, statusReason } = classifyEvent(event.eventType, event.payload);
    return {
      userId,
      courseId: event.courseId,
      moduleNo: event.moduleNo ?? null,
      topicId: event.topicId ?? null,
      eventType: event.eventType,
      payload: event.payload ?? Prisma.JsonNull,
      derivedStatus: derivedStatus ?? null,
      statusReason: statusReason ?? null,
      createdAt: event.occurredAt ?? new Date(),
    };
  });

  await prisma.learnerActivityEvent.createMany({
    data: rows,
  });
}

export async function getLatestStatusesForCourse(courseId: string, cohortId?: string, format?: string): Promise<LearnerStatusRow[]> {
  const windowedEvents = await prisma.$queryRaw<LearnerStatusRow[]>(Prisma.sql`
    SELECT
      r.event_id AS "eventId",
      r.user_id AS "userId",
      r.course_id AS "courseId",
      u.full_name AS "fullName",
      u.email AS "email",
      r.module_no AS "moduleNo",
      r.topic_id AS "topicId",
      r.event_type AS "eventType",
      r.derived_status AS "derivedStatus",
      r.status_reason AS "statusReason",
      r.created_at AS "createdAt",
      p.persona_key AS "personaKey",
      p.analysis_summary AS "personaSummary",
      s.summary AS "aiSummary",
      tp.persona AS "theme"
    FROM (
      SELECT
        event_id,
        user_id,
        course_id,
        module_no,
        topic_id,
        event_type,
        derived_status,
        status_reason,
        created_at,
        ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY created_at DESC) AS rn
      FROM learner_activity_events
      WHERE course_id = ${courseId}::uuid
    ) r
    LEFT JOIN users u ON u.user_id = r.user_id
    LEFT JOIN learner_persona_profiles p ON p.user_id = r.user_id AND p.course_id = r.course_id
    LEFT JOIN cp_rag_chat_sessions s ON s.user_id = r.user_id AND s.course_id = r.course_id
    LEFT JOIN topic_personalization tp ON tp.user_id = r.user_id AND tp.course_id = r.course_id
    WHERE r.rn <= 20
    ${cohortId ? Prisma.sql`AND r.user_id IN (SELECT user_id FROM cohort_members WHERE cohort_id = ${cohortId}::uuid)` : Prisma.sql``}
    ${format === 'ondemand' ? Prisma.sql`AND r.user_id NOT IN (SELECT user_id FROM cohort_members WHERE cohort_id IN (SELECT cohort_id FROM cohorts WHERE course_id = ${courseId}::uuid) AND user_id IS NOT NULL)` : Prisma.sql``}
  `);

  const rawRows = windowedEvents as any[];

  const grouped = new Map<string, any[]>();
  rawRows.forEach((row) => {
    const list = grouped.get(row.userId) ?? [];
    list.push(row);
    grouped.set(row.userId, list);
  });

  const summaries: LearnerStatusRow[] = [];
  grouped.forEach((events) => {
    const first = events[0];
    const summaryRow: LearnerStatusRow = {
      ...deriveStatusFromEvents(events)!,
      persona: first.personaKey ? { key: first.personaKey, summary: first.personaSummary } : null,
      aiSummary: first.aiSummary || null,
      theme: first.theme || null,
    };
      const analysis = analyzeStruggle(events);

      // ── GUARANTEED FALLBACK CLASSIFICATION ──────────────────────────────
      // If analyzeStruggle() couldn't determine a category (dominantStruggle='None')
      // but we already know the learner's status from derivedStatus, force a mapping.
      if (analysis.dominantStruggle === 'None') {
        const ds = summaryRow.derivedStatus;
        if (ds === 'content_friction') {
          analysis.dominantStruggle = 'No Understanding';
          analysis.severity = 'High';
          analysis.explanation = 'Learner is actively trying but failing assessments or seeking excessive help — a clear sign of cognitive friction.';
          if (!analysis.signals.length) analysis.signals = ['Content friction detected in recent activity'];
        } else if (ds === 'attention_drift') {
          analysis.dominantStruggle = 'No Interest';
          analysis.severity = 'Medium';
          analysis.explanation = 'Learner shows low motivation — high idle time or attention drift detected.';
          if (!analysis.signals.length) analysis.signals = ['Attention drift detected in recent activity'];
        }
      }

      summaryRow.analysis = analysis;
      summaries.push(summaryRow);
  });

  return summaries;
}

/**
 * Redesigned Struggle Analysis Logic (Runtime Only)
 * Computes scores for 4 struggle types based on existing telemetry events.
 */
export function analyzeStruggle(events: LearnerStatusRow[]): StruggleAnalysis {
  const scores: Record<StruggleType, number> = {
    'No Interest': 0,
    'No Time': 0,
    'Not Engaging': 0,
    'No Understanding': 0,
    'None': 0,
  };

  if (events.length === 0) {
    return {
      dominantStruggle: 'None',
      severity: 'Low',
      scores,
      contentFriction: false,
      explanation: 'No activity recorded yet.',
      signals: [],
    };
  }

  const sortedEvents = [...events].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  const now = new Date();
  const signals: string[] = [];

  // ── 1. SIGNAL DERIVATION (all 22 event types) ──────────────────────────

  // Quiz signals
  const quizFailures = events.filter(e => e.eventType === 'quiz.fail').length;
  const quizRetries = events.filter(e => e.eventType === 'quiz.retry').length;
  const quizStarts = events.filter(e => e.eventType === 'quiz.start').length;
  const quizSubmits = events.filter(e => e.eventType === 'quiz.submit').length;
  const quizPasses = events.filter(e => e.eventType === 'quiz.pass').length;

  // quiz_select without a matching quiz.start → looked but walked away
  const quizSelects = events.filter(e => e.eventType === 'lesson.quiz_select').length;
  const quizSelectDropOff = Math.max(0, quizSelects - quizStarts);

  if (quizFailures > 2) signals.push(`Multiple quiz failures (${quizFailures})`);
  if (quizRetries > 3) signals.push(`Frequent quiz retries (${quizRetries})`);
  if (quizSelectDropOff > 2) signals.push('Opened quiz but did not attempt it');

  // Tutor / help-seeking signals
  const tutorPromptTyped = events.filter(e => e.eventType === 'tutor.prompt_typed').length;
  const tutorPromptSuggestion = events.filter(e => e.eventType === 'tutor.prompt_suggestion').length;
  const tutorResponseReceived = events.filter(e => e.eventType === 'tutor.response_received').length;
  const totalTutorHelp = tutorPromptTyped + tutorPromptSuggestion + tutorResponseReceived;
  if (totalTutorHelp > 5) signals.push('High help-seeking intensity');

  // Cold-call signals
  const coldCallLoaded = events.filter(e => e.eventType === 'cold_call.loaded').length;
  const coldCallSubmits = events.filter(e => e.eventType === 'cold_call.submit').length;
  const coldCallStars = events.filter(e => e.eventType === 'cold_call.star').length;
  const coldCallReplies = events.filter(e => e.eventType === 'cold_call.reply').length;
  // Loaded prompt but never submitted → disengaged from cold-calls
  const coldCallDropOff = Math.max(0, coldCallLoaded - coldCallSubmits);
  if (coldCallDropOff > 3) signals.push('Cold-call prompts ignored frequently');

  // Idle / attention signals
  const idleStarts = events.filter(e => e.eventType === 'idle.start');
  const tabHiddenCount = idleStarts.filter(e => {
    const p = e.statusReason ?? '';
    return p.includes('tab_hidden');
  }).length;
  const idleRatio = idleStarts.length / Math.max(1, events.length);
  if (idleRatio > 0.4) signals.push('High idle ratio detected');
  if (tabHiddenCount > 3) signals.push('Frequently switching away from the tab');

  // Lesson navigation signals
  const lessonViews = events.filter(e => e.eventType === 'lesson.view').length;
  const lessonNavigates = events.filter(e => e.eventType === 'lesson.navigate').length;
  const lockedClicks = events.filter(e => e.eventType === 'lesson.locked_click').length;

  // Detect repeated navigation on the same topic
  const topicNavigateCounts = new Map<string, number>();
  events.filter(e => e.eventType === 'lesson.navigate' && e.topicId).forEach(e => {
    topicNavigateCounts.set(e.topicId!, (topicNavigateCounts.get(e.topicId!) ?? 0) + 1);
  });
  const repeatedTopics = [...topicNavigateCounts.values()].filter(c => c >= 3).length;
  if (repeatedTopics > 0) signals.push(`Revisiting same content repeatedly (${repeatedTopics} topics)`);
  if (lockedClicks > 2) signals.push('Clicking locked lessons (frustrated or bored)');

  // Persona signals
  const personaRestarts = events.filter(e => e.eventType === 'persona.survey_restart').length;
  if (personaRestarts > 0) signals.push('Restarted learning-style survey');

  // Progress signals
  const progressSnapshots = events.filter(e => e.eventType === 'progress.snapshot');
  const avgProgress = progressSnapshots.length > 0
    ? progressSnapshots.reduce((sum, e) => {
      const pct = typeof e.statusReason === 'string' ? 0 : 0; // payload not in row, use 0
      return sum + pct;
    }, 0) / progressSnapshots.length
    : 0;

  // Video signals (legacy support)
  const videoPlays = events.filter(e => e.eventType === 'video.play').length;
  const videoEnds = events.filter(e => e.eventType === 'video.end').length;
  const videoPauses = events.filter(e => e.eventType === 'video.pause').length;
  if (videoPlays > 0 && videoEnds === 0) signals.push('Videos started but not finished');

  // ── 1.2 PATTERN DETECTION (Contextual Intelligence) ─────────────────
  
  // A. FRUSTRATION CHAIN: Quiz Fail -> immediate AI help
  const frustChains = sortedEvents.some((e, idx) => {
    if (e.eventType === 'quiz.fail' && idx > 0) {
      const next = sortedEvents[idx - 1]; // sorted DESC, so idx-1 is the LATER event
      const timeDiff = Math.abs(next.createdAt.getTime() - e.createdAt.getTime()) / 1000;
      return (next.eventType.startsWith('tutor.') && timeDiff < 300); // within 5 mins
    }
    return false;
  });
  if (frustChains) signals.push('Frustration chain: Failed quiz then asked AI help');

  // B. SKIMMING DETECTION: Video Play -> Navigate within 15s
  const isSkimming = sortedEvents.some((e, idx) => {
    if (e.eventType === 'video.play' && idx > 0) {
      const next = sortedEvents[idx - 1];
      const timeDiff = Math.abs(next.createdAt.getTime() - e.createdAt.getTime()) / 1000;
      return (next.eventType === 'lesson.navigate' && timeDiff < 15);
    }
    return false;
  });
  if (isSkimming) signals.push('Skimming behavior: Skipping content quickly');

  // C. CONSECUTIVE FAILURES (Same Topic)
  const topicFails = new Map<string, number>();
  events.filter(e => e.eventType === 'quiz.fail' && e.topicId).forEach(e => {
    topicFails.set(e.topicId!, (topicFails.get(e.topicId!) ?? 0) + 1);
  });
  const stuckTopics = [...topicFails.values()].some(count => count >= 2);
  if (stuckTopics) signals.push('Stalling on specific quiz topics');

  // D. CURIOSITY CHECK: High AI use but NO fails
  const isCurious = totalTutorHelp > 3 && quizFailures === 0;
  if (isCurious) signals.push('Active learner: High curiosity detected');

  // Session fragmentation
  const sessionStarts = events.filter(e => e.eventType === 'session.start').length;
  if (sessionStarts > 3) signals.push('Fragmented session pattern');

  // ── 1.1 ADVANCED INTELLIGENCE: Recovery & Streaks ────────────────────
  
  // Recovery Wipe: If last 3 events are strictly "engaged", suppress friction
  const lastThreeEngaged = sortedEvents.slice(0, 3).every(e => e.derivedStatus === 'engaged');
  const recoveryActive = lastThreeEngaged && events.length >= 3;

  // Streak Multiplier: Sustained focus (engaged events in last 30 mins)
  const thirtyMinsAgo = new Date(Date.now() - 30 * 60 * 1000);
  const recentEngagedCount = events.filter(e => e.derivedStatus === 'engaged' && e.createdAt > thirtyMinsAgo).length;
  const streakBonus = Math.min(25, recentEngagedCount * 3);  // ❓ NO UNDERSTANDING — actively trying but failing / seeking help
  scores['No Understanding'] += quizFailures * 30; // Increased weight for fails
  scores['No Understanding'] += quizRetries * 12;
  
  // Smarter AI weighting: ONLY penalize understanding if it's Frustration-based
  if (quizFailures > 0 || frustChains) {
    scores['No Understanding'] += totalTutorHelp * 6;
  } else {
    // If no failures, AI help is "Insight Seeking" (+0 points to struggle)
    scores['No Understanding'] += totalTutorHelp * 1; 
  }

  if (stuckTopics) scores['No Understanding'] += 25; // Massive boost for repetitive failure

  scores['No Understanding'] = Math.min(100, scores['No Understanding']);

  // 😴 NO INTEREST — low motivation, not trying, giving up
  scores['No Interest'] += idleRatio * 60;
  if (isSkimming) scores['No Interest'] += 35; // EXACT MATCH: Frustrated Skimming (+35)
  scores['No Interest'] = Math.min(100, scores['No Interest']);

  // 🧠 NO UNDERSTANDING — actively trying but failing
  scores['No Understanding'] += quizFailures * 30; 
  if (stuckTopics) scores['No Understanding'] += 25; // Combined (30+25) = 55 (Repetitive Fail)
  if (frustChains) scores['No Understanding'] += 15; // EXACT MATCH: Frustration Chain (+15)
  scores['No Understanding'] = Math.min(100, scores['No Understanding']);

  // 😒 NOT ENGAGING
  scores['Not Engaging'] += coldCallDropOff * 15;
  scores['Not Engaging'] = Math.min(100, scores['Not Engaging']);

  // ⏰ NO TIME
  scores['No Time'] += tabHiddenCount * 20;
  scores['No Time'] = Math.min(100, scores['No Time']);

  // ── 3.1 APPLY RECOVERY WIPE ──────────────────────────────────────────
  if (recoveryActive) {
    scores['No Understanding'] = Math.max(0, scores['No Understanding'] - 40); // EXACT MATCH: Offset (-40)
    scores['No Interest'] = Math.max(0, scores['No Interest'] - 40);
    signals.push('Curiosity Offset detected (-40 points)');
  }

  // Re-cap at 100
  (Object.keys(scores) as StruggleType[]).forEach(k => {
    if (k !== 'None') scores[k] = Math.min(100, Math.max(0, scores[k]));
  });

  // ── 4. DOMINANT STRUGGLE & SEVERITY ───────────────────────────────────
  let maxScore = 0;
  let dominant: StruggleType = 'None';

  (Object.keys(scores) as StruggleType[]).forEach(key => {
    if (key === 'None') return;
    if (scores[key] > maxScore) {
      maxScore = scores[key];
      dominant = key;
    }
  });

  // EARLY WARNING TRIGGER: System starts tracking at 10 Friction Points
  if (maxScore < 10) dominant = 'None';

  let severity: 'Low' | 'Medium' | 'High' = 'Low';
  if (maxScore >= 100) severity = 'High';      // CRITICAL: Radar Trigger
  else if (maxScore > 40) severity = 'Medium'; // WARNING: Developing Friction
  else if (maxScore >= 10) severity = 'Low';    // SIGNAL: Early Friction

  // ── 5. CONTENT FRICTION FLAG ──────────────────────────────────────────
  const contentFriction = (dominant as string) === 'No Understanding' || (dominant as string) === 'Not Engaging';

  // ── 6. EXPLANATION (Brutally Honest / Instructional) ───────────────────
  const explanations: Record<StruggleType, string> = {
    'No Understanding': stuckTopics 
      ? 'CRITICAL: Learner is repeatedly failing the same topic. Direct intervention required.' 
      : 'Cognitive Block: Learner is putting in the effort but failing quizzes or relying heavily on AI to proceed.',
    'Not Engaging': isSkimming 
      ? 'CHECK-BOX LEARNING: Student is clicking through videos and topics too fast to be absorbing anything.'
      : 'Passive Activity: Student is clicking around but skipping cold-calls and abandoning videos halfway.',
    'No Interest': 'Low Intent: Sustained idle time and frequent tab-switching suggest the learner is not focused on study right now.',
    'No Time': 'Time Crunch: Multiple short bursts of activity suggest external interruptions or a busy schedule.',
    'None': 'Healthy Engagement: Learner is progressing at a steady pace without significant behavioral blockers.',
  };

  return {
    dominantStruggle: dominant,
    severity,
    scores,
    contentFriction,
    explanation: explanations[dominant],
    signals,
  };
}

export async function getLearnerHistory(params: {
  userId: string;
  courseId: string;
  limit: number;
  before?: Date | null;
}): Promise<LearnerStatusRow[]> {
  const { userId, courseId, limit, before } = params;
  const beforeFilter = before ? Prisma.sql`AND created_at < ${before}` : Prisma.sql``;

  const rows = await prisma.$queryRaw<LearnerStatusRow[]>(Prisma.sql`
    SELECT
      event_id AS "eventId",
      user_id AS "userId",
      course_id AS "courseId",
      module_no AS "moduleNo",
      (SELECT module_name FROM topics t WHERE t.course_id = learner_activity_events.course_id AND t.module_no = learner_activity_events.module_no LIMIT 1) AS "moduleName",
      topic_id AS "topicId",
      event_type AS "eventType",
      derived_status AS "derivedStatus",
      status_reason AS "statusReason",
      created_at AS "createdAt"
    FROM learner_activity_events
    WHERE user_id = ${userId}::uuid
      AND course_id = ${courseId}::uuid
      ${beforeFilter}
    ORDER BY created_at DESC
    LIMIT ${limit}
  `);

  return rows;
}

export async function ensureTutorOrAdminAccess(userId: string, courseId: string, role?: string | null): Promise<void> {
  if (role === "admin") {
    return;
  }

  const assignment = await prisma.courseTutor.findFirst({
    where: {
      courseId,
      isActive: true,
      tutor: { userId },
    },
    select: { courseTutorId: true },
  });

  if (!assignment) {
    throw Object.assign(new Error("Tutor is not assigned to this course"), { status: 403 });
  }
}

function deriveStatusFromEvents(events: LearnerStatusRow[]): LearnerStatusRow | null {
  if (events.length === 0) {
    return null;
  }
  const sorted = [...events].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  const frictionEvent = sorted.find((event) => event.derivedStatus === "content_friction");
  const attentionEvent = sorted.find((event) => event.derivedStatus === "attention_drift");
  const engagedEvent = sorted.find((event) => event.derivedStatus === "engaged");
  const fallback = sorted[0];

  if (frictionEvent) {
    return { ...frictionEvent, derivedStatus: "content_friction" };
  }
  if (attentionEvent) {
    return { ...attentionEvent, derivedStatus: "attention_drift" };
  }
  if (engagedEvent) {
    return { ...engagedEvent, derivedStatus: "engaged" };
  }
  return fallback;
}
