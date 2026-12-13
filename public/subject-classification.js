'use strict';
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.AttendigoSubjectClassification = api;
})(globalThis, function () {
  const SUBJECT_CATEGORIES = Object.freeze({
    ACADEMIC_SUBJECT: 'ACADEMIC_SUBJECT',
    LEARNING_INTERVENTION: 'LEARNING_INTERVENTION',
    GUIDANCE_PROGRAM: 'GUIDANCE_PROGRAM'
  });

  const CATEGORY_LIST = Object.freeze([
    SUBJECT_CATEGORIES.ACADEMIC_SUBJECT,
    SUBJECT_CATEGORIES.LEARNING_INTERVENTION,
    SUBJECT_CATEGORIES.GUIDANCE_PROGRAM
  ]);

  const CATEGORY_LABELS = Object.freeze({
    ACADEMIC_SUBJECT: 'Academic Subject',
    LEARNING_INTERVENTION: 'Learning Intervention',
    GUIDANCE_PROGRAM: 'Guidance Program'
  });

  const CATEGORY_DESCRIPTIONS = Object.freeze({
    ACADEMIC_SUBJECT: 'Requires academic grades according to approved curriculum and grading policies.',
    LEARNING_INTERVENTION: 'Requires intervention attendance, diagnostic/progress assessments, and monitoring rather than regular academic grades (RA 12028 / DepEd Order No. 018, s. 2025).',
    GUIDANCE_PROGRAM: 'Developmental guidance program evaluated using non-numerical descriptive ratings attached separately to SF9 (DM-OUCI-2021-346 / DepEd Advisory Nov. 18, 2021 / DO 012, s. 2024).'
  });

  const INTERVENTION_STATUSES = Object.freeze({
    CONTINUE_INTERVENTION: 'CONTINUE_INTERVENTION',
    EXTENDED_INTERVENTION: 'EXTENDED_INTERVENTION',
    ELIGIBLE_FOR_EXIT: 'ELIGIBLE_FOR_EXIT',
    EXITED: 'EXITED'
  });

  const INTERVENTION_STATUS_LABELS = Object.freeze({
    CONTINUE_INTERVENTION: 'Continue intervention',
    EXTENDED_INTERVENTION: 'Extended intervention / additional support',
    ELIGIBLE_FOR_EXIT: 'Eligible for program exit',
    EXITED: 'Completed / exited program'
  });

  const INTERVENTION_STAGES = Object.freeze([
    Object.freeze({ code: 'BASELINE', label: 'Baseline / BOSY' }),
    Object.freeze({ code: 'PERIODIC', label: 'Periodic check-in' }),
    Object.freeze({ code: 'MIDLINE', label: 'Midline / MOSY' }),
    Object.freeze({ code: 'EOSY', label: 'End-of-year / EOSY' })
  ]);

  const INTERVENTION_STAGE_CODES = Object.freeze(INTERVENTION_STAGES.map(s => s.code));

  const GUIDANCE_RATINGS = Object.freeze([
    Object.freeze({ code: 'NO', label: 'No Chance to Observe' }),
    Object.freeze({ code: 'NI', label: 'Needs Improvement' }),
    Object.freeze({ code: 'D', label: 'Developing' }),
    Object.freeze({ code: 'SD', label: 'Sufficiently Developed' }),
    Object.freeze({ code: 'DC', label: 'Developed and Commendable' })
  ]);

  const GUIDANCE_RATING_CODES = Object.freeze(GUIDANCE_RATINGS.map(r => r.code));
  const GUIDANCE_RATING_LABELS = Object.freeze(
    Object.fromEntries(GUIDANCE_RATINGS.map(r => [r.code, r.label]))
  );

  const GUIDANCE_DOMAINS = Object.freeze([
    Object.freeze({ key: 'personalSocial', label: 'Personal-Social Development' }),
    Object.freeze({ key: 'academic', label: 'Academic Development' }),
    Object.freeze({ key: 'career', label: 'Career Development' })
  ]);

  function normalizeText(value) {
    return String(value ?? '').trim().replace(/\s+/g, ' ');
  }

  function isValidCategory(value) {
    return typeof value === 'string' && CATEGORY_LIST.includes(value.trim().toUpperCase());
  }

  function normalizeCategory(value, fallback = SUBJECT_CATEGORIES.ACADEMIC_SUBJECT) {
    if (typeof value === 'string') {
      const upper = value.trim().toUpperCase();
      if (CATEGORY_LIST.includes(upper)) return upper;
    }
    return fallback;
  }

  function isAcademicSubject(category) {
    return normalizeCategory(category) === SUBJECT_CATEGORIES.ACADEMIC_SUBJECT;
  }

  function isLearningIntervention(category) {
    return normalizeCategory(category) === SUBJECT_CATEGORIES.LEARNING_INTERVENTION;
  }

  function isGuidanceProgram(category) {
    return normalizeCategory(category) === SUBJECT_CATEGORIES.GUIDANCE_PROGRAM;
  }

  function requiresAcademicGrades(category) {
    return isAcademicSubject(category);
  }

  function categoryLabel(category) {
    return CATEGORY_LABELS[normalizeCategory(category)] || CATEGORY_LABELS.ACADEMIC_SUBJECT;
  }

  // Policy candidate detector used ONLY for initial migration, reconciliation review,
  // default suggestions when creating new subjects, or unlinked legacy periods.
  // Never overrides an authoritative catalog subject_category.
  function detectPolicyClassification(subjectName) {
    const raw = normalizeText(subjectName);
    const lower = raw.toLowerCase();
    if (!lower) {
      return {
        category: SUBJECT_CATEGORIES.ACADEMIC_SUBJECT,
        confidence: 'STANDARD',
        reviewRequired: false,
        policyReference: null,
        reason: null
      };
    }

    // Explicitly guard Araling Panlipunan (including common DepEd abbreviations
    // "Aral. Pan." / "Aral Pan") so it is NEVER mistaken for ARAL.
    if (/\baraling\s+panlipunan\b|\baral\.?\s*[-/]?\s*pan\.?(?:$|[^a-z])/i.test(lower)) {
      return {
        category: SUBJECT_CATEGORIES.ACADEMIC_SUBJECT,
        confidence: 'STANDARD',
        reviewRequired: false,
        policyReference: 'DepEd Order No. 015, s. 2026',
        reason: 'Standard academic learning area (Araling Panlipunan).'
      };
    }

    // Verified ARAL (Academic Recovery and Accessible Learning) patterns.
    if (/(?:^|[^a-z])aral(?:$|[^a-z])/i.test(lower) || /\bacademic\s+recovery\b/i.test(lower)) {
      return {
        category: SUBJECT_CATEGORIES.LEARNING_INTERVENTION,
        confidence: 'VERIFIED',
        reviewRequired: false,
        policyReference: 'Republic Act No. 12028 / DepEd Order No. 018, s. 2025',
        reason: 'ARAL Program is a national learning intervention, not a regular graded academic subject.'
      };
    }

    // Verified Homeroom Guidance Program (HGP / Home Guidance) patterns.
    if (/(?:^|[^a-z])home(?:room)?\s+guidance(?:$|[^a-z])/i.test(lower) || /(?:^|[^a-z])hgp(?:$|[^a-z])/i.test(lower)) {
      return {
        category: SUBJECT_CATEGORIES.GUIDANCE_PROGRAM,
        confidence: 'VERIFIED',
        reviewRequired: false,
        policyReference: 'DM-OUCI-2021-346 / DepEd Advisory Nov. 18, 2021 / DO 012, s. 2024',
        reason: 'Homeroom Guidance is a non-numerical guidance program reported via separate SF9 attachment.'
      };
    }

    // Ambiguous candidates require explicit authorized review rather than silent reclassification.
    if (/\b(?:remedial|remediation|intervention|catch[\s-]?up|reading\s+recovery|numeracy\s+recovery|literacy\s+recovery|homeroom|guidance)\b/i.test(lower)) {
      return {
        category: null,
        confidence: 'AMBIGUOUS',
        reviewRequired: true,
        policyReference: 'Requires School Admin / Department Head verification',
        reason: 'Subject name suggests a possible intervention or guidance program; verify classification before changing.'
      };
    }

    return {
      category: SUBJECT_CATEGORIES.ACADEMIC_SUBJECT,
      confidence: 'STANDARD',
      reviewRequired: false,
      policyReference: null,
      reason: null
    };
  }

  // Authoritative resolution: trust stored school_subjects.subject_category when present;
  // fall back to verified policy detection ONLY for legacy unlinked records or stale caches
  // that predate the classification column.
  function resolveEffectiveCategory({ subjectCategory = null, subjectName = '', hasAuthoritativeCatalog = true } = {}) {
    if (isValidCategory(subjectCategory) && hasAuthoritativeCatalog) {
      return normalizeCategory(subjectCategory);
    }
    if (isValidCategory(subjectCategory) && normalizeCategory(subjectCategory) !== SUBJECT_CATEGORIES.ACADEMIC_SUBJECT) {
      return normalizeCategory(subjectCategory);
    }
    const detected = detectPolicyClassification(subjectName);
    if (detected.confidence === 'VERIFIED' && detected.category) {
      return detected.category;
    }
    return normalizeCategory(subjectCategory, SUBJECT_CATEGORIES.ACADEMIC_SUBJECT);
  }

  function isValidInterventionStatus(value) {
    return typeof value === 'string' && Object.hasOwn(INTERVENTION_STATUSES, value.trim().toUpperCase());
  }

  function interventionStatusLabel(value) {
    const key = String(value || '').trim().toUpperCase();
    return INTERVENTION_STATUS_LABELS[key] || INTERVENTION_STATUS_LABELS.CONTINUE_INTERVENTION;
  }

  function isValidGuidanceRating(value) {
    return typeof value === 'string' && GUIDANCE_RATING_CODES.includes(value.trim().toUpperCase());
  }

  function guidanceRatingLabel(value) {
    const key = String(value || '').trim().toUpperCase();
    return GUIDANCE_RATING_LABELS[key] || 'Not recorded';
  }

  function percentOf(score, maxScore) {
    const s = Number(score), m = Number(maxScore);
    if (!Number.isFinite(s) || !Number.isFinite(m) || m <= 0 || s < 0 || s > m) return null;
    return Math.round((s / m) * 1000) / 10;
  }

  // Computes objective baseline/latest score delta for teacher review.
  // Never determines program exit automatically.
  function computeInterventionSummary(record) {
    const baseline = record?.baselineAssessment && typeof record.baselineAssessment === 'object'
      ? record.baselineAssessment : null;
    const assessments = Array.isArray(record?.assessments) ? record.assessments : [];
    const ordered = assessments.slice().sort((a, b) => {
      const da = String(a?.assessedDate || a?.recordedAt || '');
      const db = String(b?.assessedDate || b?.recordedAt || '');
      return da.localeCompare(db);
    });
    const latest = ordered.length ? ordered[ordered.length - 1] : null;
    const baselinePct = baseline ? percentOf(baseline.score, baseline.maxScore) : null;
    const latestPct = latest ? percentOf(latest.score, latest.maxScore) : null;
    const scoreDelta = baseline && latest &&
      Number.isFinite(Number(baseline.score)) && Number.isFinite(Number(latest.score)) &&
      Number(baseline.maxScore) === Number(latest.maxScore)
      ? Math.round((Number(latest.score) - Number(baseline.score)) * 100) / 100
      : null;
    const percentPointDelta = baselinePct !== null && latestPct !== null
      ? Math.round((latestPct - baselinePct) * 10) / 10
      : null;
    return {
      baselineScore: baseline && Number.isFinite(Number(baseline.score)) ? Number(baseline.score) : null,
      baselineMax: baseline && Number.isFinite(Number(baseline.maxScore)) ? Number(baseline.maxScore) : null,
      baselinePercent: baselinePct,
      baselineLevel: baseline?.proficiencyLevel || null,
      latestAssessment: latest,
      latestScore: latest && Number.isFinite(Number(latest.score)) ? Number(latest.score) : null,
      latestMax: latest && Number.isFinite(Number(latest.maxScore)) ? Number(latest.maxScore) : null,
      latestPercent: latestPct,
      latestLevel: latest?.proficiencyLevel || null,
      periodicCount: ordered.length,
      scoreDelta,
      percentPointDelta
    };
  }

  return Object.freeze({
    SUBJECT_CATEGORIES,
    CATEGORY_LIST,
    CATEGORY_LABELS,
    CATEGORY_DESCRIPTIONS,
    INTERVENTION_STATUSES,
    INTERVENTION_STATUS_LABELS,
    INTERVENTION_STAGES,
    INTERVENTION_STAGE_CODES,
    GUIDANCE_RATINGS,
    GUIDANCE_RATING_CODES,
    GUIDANCE_RATING_LABELS,
    GUIDANCE_DOMAINS,
    isValidCategory,
    normalizeCategory,
    isAcademicSubject,
    isLearningIntervention,
    isGuidanceProgram,
    requiresAcademicGrades,
    categoryLabel,
    detectPolicyClassification,
    resolveEffectiveCategory,
    isValidInterventionStatus,
    interventionStatusLabel,
    isValidGuidanceRating,
    guidanceRatingLabel,
    computeInterventionSummary
  });
});
