import express from "express";
import { asyncHandler } from "../shared/utils/asyncHandler.js";
import { prisma } from "../services/prisma.js";
import { Prisma } from "@prisma/client";
import { requireAuth, type AuthenticatedRequest } from "../middleware/requireAuth.js";
import { requireTutor } from "../middleware/requireRole.js";
import { generateTutorCopilotAnswer, improveEmailMessage } from "../rag/openAiClient.js";
import { sendEmail } from "../services/emailService.js";
import { rateLimit } from "express-rate-limit";
import {
  getChatbotSessionStats,
  getQuestionTypeAnalysis,
  getPerLearnerStats,
  getLearnerCustomQuestions,
  getLearnerFullConversation,
  getModuleActivityOverview,
} from "../services/chatbot-stats.service.js";
import {
  loginTutor,
  checkTutorHasCourses,
  getTutorCourses,
  isTutorForCourse,
  getTutorProfile,
  updateTutorProfile,
} from "../services/tutorProfileService.js";
import {
  getCourseCohorts,
  getCourseEnrollments,
  getCourseProgressOverview,
} from "../services/tutorAnalyticsService.js";

export const tutorsRouter = express.Router();

const emailRateLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 5,
  message: { message: "Too many email requests sent from this IP, please try again after a minute" },
  standardHeaders: true,
  legacyHeaders: false,
});

tutorsRouter.post(
  "/login",
  asyncHandler(async (req, res) => {
    const result = await loginTutor(req.body?.email, req.body?.password);
    if (result.status === 200 && result.data) {
      res.status(200).json(result.data);
    } else {
      res.status(result.status).json({ message: result.message });
    }
  }),
);

tutorsRouter.get(
  "/me/has-courses",
  requireAuth,
  requireTutor,
  asyncHandler(async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth;
    if (!auth) {
      res.status(401).json({ message: "Unauthorized" });
      return;
    }
    const hasCourses = await checkTutorHasCourses(auth.userId);
    res.json({ hasCourses });
  }),
);

tutorsRouter.post(
  "/assistant/query",
  requireAuth,
  requireTutor,
  asyncHandler(async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth;
    if (!auth) {
      res.status(401).json({ message: "Unauthorized" });
      return;
    }

    const courseId = typeof req.body?.courseId === "string" ? req.body.courseId.trim() : "";
    const cohortId = typeof req.body?.cohortId === "string" ? req.body.cohortId.trim() : undefined;
    const question = typeof req.body?.question === "string" ? req.body.question.trim() : "";
    const history = Array.isArray(req.body?.history) ? req.body.history : [];

    if (!courseId || !question) {
      res.status(400).json({ message: "courseId and question are required" });
      return;
    }

    const allowed = await isTutorForCourse(auth.userId, courseId);
    if (!allowed) {
      res.status(403).json({ message: "Tutor is not assigned to this course" });
      return;
    }

    try {
      const answer = await generateTutorCopilotAnswer({ question, courseId, cohortId, history });
      res.status(200).json({ answer });
    } catch (error) {
      const message = error instanceof Error && error.message ? error.message : "Tutor assistant is unavailable right now.";
      res.status(500).json({ message });
    }
  }),
);

tutorsRouter.get(
  "/me/courses",
  requireAuth,
  requireTutor,
  asyncHandler(async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth;
    if (!auth) {
      res.status(401).json({ message: "Unauthorized" });
      return;
    }
    const courses = await getTutorCourses(auth.userId);
    res.status(200).json({ courses });
  }),
);

// ---------------------------------------------------------------------------
// GET /me/profile — fetch tutor identity data for the Profile Page
// ---------------------------------------------------------------------------
tutorsRouter.get(
  "/me/profile",
  requireAuth,
  requireTutor,
  asyncHandler(async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth;
    if (!auth) {
      res.status(401).json({ message: "Unauthorized" });
      return;
    }

    const profile = await getTutorProfile(auth.userId);
    if (!profile) {
      res.status(404).json({ message: "User not found" });
      return;
    }

    res.status(200).json({ profile });
  }),
);

// ---------------------------------------------------------------------------
// PATCH /me/profile — update displayName and/or bio only
// ---------------------------------------------------------------------------
tutorsRouter.patch(
  "/me/profile",
  requireAuth,
  requireTutor,
  asyncHandler(async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth;
    if (!auth) {
      res.status(401).json({ message: "Unauthorized" });
      return;
    }

    const { displayName, bio } = req.body ?? {};
    const updateData: { displayName?: string; bio?: string | null } = {};

    // --- Validate displayName ---
    if (displayName !== undefined) {
      if (typeof displayName !== "string" || displayName.trim() === "") {
        res.status(400).json({ message: "displayName must be a non-empty string" });
        return;
      }
      if (displayName.trim().length < 2) {
        res.status(400).json({ message: "displayName must be at least 2 characters" });
        return;
      }
      if (displayName.trim().length > 50) {
        res.status(400).json({ message: "displayName must be at most 50 characters" });
        return;
      }
      updateData.displayName = displayName.trim();
    }

    // --- Validate bio ---
    if (bio !== undefined) {
      if (bio === null) {
        // Allow explicit null to clear the bio field
        updateData.bio = null;
      } else if (typeof bio !== "string") {
        res.status(400).json({ message: "bio must be a string or null" });
        return;
      } else if (bio.trim() === "") {
        res.status(400).json({ message: "bio cannot be an empty string — send null to clear it" });
        return;
      } else if (bio.length > 500) {
        res.status(400).json({ message: "bio must be at most 500 characters" });
        return;
      } else {
        updateData.bio = bio;
      }
    }

    if (Object.keys(updateData).length === 0) {
      res.status(400).json({ message: "No valid fields to update — provide displayName or bio" });
      return;
    }

    const updated = await updateTutorProfile(auth.userId, updateData);
    if (!updated) {
      res.status(404).json({ message: "Tutor profile record not found" });
      return;
    }

    res.status(200).json({
      message: "Profile updated successfully",
      profile: updated,
    });
  }),
);

tutorsRouter.get(
  "/org-users",
  requireAuth,
  requireTutor,
  asyncHandler(async (req, res) => {
    const users = await getOrgUsers();
    res.status(200).json({ users });
  }),
);

tutorsRouter.get(
  "/:courseId/enrollments",
  requireAuth,
  requireTutor,
  asyncHandler(async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth;
    const { courseId } = req.params;
    if (!auth) {
      res.status(401).json({ message: "Unauthorized" });
      return;
    }

    const allowed = await isTutorForCourse(auth.userId, courseId);
    if (!allowed) {
      res.status(403).json({ message: "Tutor is not assigned to this course" });
      return;
    }

    const cohortId = typeof req.query.cohortId === "string" ? req.query.cohortId : undefined;
    const format = typeof req.query.format === "string" ? req.query.format : undefined;
    const enrollments = await getCourseEnrollments(courseId, cohortId, format);
    res.status(200).json({ enrollments });
  }),
);

tutorsRouter.get(
  "/:courseId/offerings",
  requireAuth,
  requireTutor,
  asyncHandler(async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth;
    const { courseId } = req.params;
    if (!auth) {
      res.status(401).json({ message: "Unauthorized" });
      return;
    }

    const allowed = await isTutorForCourse(auth.userId, courseId);
    if (!allowed) {
      res.status(403).json({ message: "Tutor is not assigned to this course" });
      return;
    }

    const programType = typeof req.query.programType === "string" ? req.query.programType : undefined;
  const offerings = await prisma.courseOffering.findMany({
      where: {
        courseId,
        ...(programType ? { programType } : {}),
      },
      select: {
        offeringId: true,
        title: true,
        programType: true,
        isActive: true,
        assessmentRequired: true,
        createdAt: true,
      },
      orderBy: { createdAt: "desc" },
    });

    res.status(200).json({ offerings });
  }),
);

tutorsRouter.get(
  "/:courseId/offerings/:offeringId/assessment-questions",
  requireAuth,
  requireTutor,
  asyncHandler(async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth;
    const { courseId, offeringId } = req.params;
    if (!auth) {
      res.status(401).json({ message: "Unauthorized" });
      return;
    }

    const allowed = await isTutorForCourse(auth.userId, courseId);
    if (!allowed) {
      res.status(403).json({ message: "Tutor is not assigned to this course" });
      return;
    }

    const offering = await prisma.courseOffering.findUnique({
      where: { offeringId },
      select: { offeringId: true, courseId: true },
    });

    if (!offering || offering.courseId !== courseId) {
      res.status(404).json({ message: "Offering not found" });
      return;
    }

    const includeInactive = req.query.includeInactive === "true";
    const questions = await prisma.assessmentQuestion.findMany({
      where: {
        offeringId,
        ...(includeInactive ? {} : { isActive: true }),
      },
      orderBy: { questionNumber: "asc" },
      select: {
        questionId: true,
        questionNumber: true,
        questionText: true,
        questionType: true,
        mcqOptions: true,
        isActive: true,
        createdAt: true,
      },
    });

    res.status(200).json({ questions });
  }),
);

tutorsRouter.post(
  "/:courseId/offerings/:offeringId/assessment-questions",
  requireAuth,
  requireTutor,
  asyncHandler(async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth;
    const { courseId, offeringId } = req.params;
    if (!auth) {
      res.status(401).json({ message: "Unauthorized" });
      return;
    }

    const allowed = await isTutorForCourse(auth.userId, courseId);
    if (!allowed) {
      res.status(403).json({ message: "Tutor is not assigned to this course" });
      return;
    }

    const offering = await prisma.courseOffering.findUnique({
      where: { offeringId },
      select: { offeringId: true, courseId: true, programType: true },
    });

    if (!offering || offering.courseId !== courseId) {
      res.status(404).json({ message: "Offering not found" });
      return;
    }

    const rawQuestions = Array.isArray(req.body?.questions) ? req.body.questions : [];
    if (rawQuestions.length === 0) {
      res.status(400).json({ message: "questions array is required" });
      return;
    }

    const normalized = rawQuestions
      .map((q: any) => {
        const questionText = typeof q?.questionText === "string" ? q.questionText.trim() : "";
        const questionType = typeof q?.questionType === "string" ? q.questionType : "";
        const options = Array.isArray(q?.mcqOptions) ? q.mcqOptions : [];
        return {
          questionText,
          questionType,
          mcqOptions: options,
        };
      })
      .filter((q: any) => q.questionText.length > 0);

    if (normalized.length === 0) {
      res.status(400).json({ message: "At least one non-empty question is required" });
      return;
    }

    for (const q of normalized) {
      if (q.questionType !== "text" && q.questionType !== "mcq") {
        res.status(400).json({ message: "questionType must be 'text' or 'mcq'" });
        return;
      }
      if (q.questionType === "mcq") {
        const cleanedOptions = q.mcqOptions
          .filter((opt: any) => typeof opt === "string")
          .map((opt: string) => opt.trim())
          .filter((opt: string) => opt.length > 0);
        if (cleanedOptions.length === 0) {
          res.status(400).json({ message: "MCQ questions must include at least one option" });
          return;
        }
        q.mcqOptions = cleanedOptions;
      } else {
        q.mcqOptions = null;
      }
    }

    const programType =
      offering.programType === "cohort"
        ? Prisma.AssessmentAudience.cohort
        : offering.programType === "ondemand"
        ? Prisma.AssessmentAudience.ondemand
        : Prisma.AssessmentAudience.workshop;

    const maxExisting = await prisma.assessmentQuestion.aggregate({
      where: { offeringId },
      _max: { questionNumber: true },
    });
    const startNumber = maxExisting._max.questionNumber ?? 0;

    const created: {
      questionId: string;
      questionNumber: number;
      questionText: string;
      questionType: string;
      mcqOptions: unknown;
      isActive: boolean;
      createdAt: Date;
    }[] = [];

    for (let i = 0; i < normalized.length; i += 1) {
      const q = normalized[i];
      const record = await prisma.assessmentQuestion.create({
        data: {
          offeringId,
          programType,
          questionNumber: startNumber + i + 1,
          questionText: q.questionText,
          questionType: q.questionType,
          mcqOptions: q.mcqOptions,
          isActive: true,
        },
        select: {
          questionId: true,
          questionNumber: true,
          questionText: true,
          questionType: true,
          mcqOptions: true,
          isActive: true,
          createdAt: true,
        },
      });
      created.push(record);
    }

    res.status(201).json({ questions: created });
  }),
);

tutorsRouter.patch(
  "/:courseId/offerings/:offeringId/assessment-questions/:questionId",
  requireAuth,
  requireTutor,
  asyncHandler(async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth;
    const { courseId, offeringId, questionId } = req.params;
    if (!auth) {
      res.status(401).json({ message: "Unauthorized" });
      return;
    }

    const allowed = await isTutorForCourse(auth.userId, courseId);
    if (!allowed) {
      res.status(403).json({ message: "Tutor is not assigned to this course" });
      return;
    }

    const offering = await prisma.courseOffering.findUnique({
      where: { offeringId },
      select: { offeringId: true, courseId: true },
    });

    if (!offering || offering.courseId !== courseId) {
      res.status(404).json({ message: "Offering not found" });
      return;
    }

    const existing = await prisma.assessmentQuestion.findUnique({
      where: { questionId },
      select: { questionId: true, offeringId: true, isActive: true },
    });

    if (!existing || existing.offeringId !== offeringId) {
      res.status(404).json({ message: "Question not found" });
      return;
    }

    if (!existing.isActive) {
      res.status(200).json({ question: existing });
      return;
    }

    const updated = await prisma.assessmentQuestion.update({
      where: { questionId },
      data: { isActive: false },
      select: {
        questionId: true,
        questionNumber: true,
        questionText: true,
        questionType: true,
        mcqOptions: true,
        isActive: true,
        createdAt: true,
      },
    });

    res.status(200).json({ question: updated });
  }),
);

tutorsRouter.patch(
  "/:courseId/offerings/:offeringId/assessment-questions/:questionId/restore",
  requireAuth,
  requireTutor,
  asyncHandler(async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth;
    const { courseId, offeringId, questionId } = req.params;
    if (!auth) {
      res.status(401).json({ message: "Unauthorized" });
      return;
    }

    const allowed = await isTutorForCourse(auth.userId, courseId);
    if (!allowed) {
      res.status(403).json({ message: "Tutor is not assigned to this course" });
      return;
    }

    const offering = await prisma.courseOffering.findUnique({
      where: { offeringId },
      select: { offeringId: true, courseId: true },
    });

    if (!offering || offering.courseId !== courseId) {
      res.status(404).json({ message: "Offering not found" });
      return;
    }

    const existing = await prisma.assessmentQuestion.findUnique({
      where: { questionId },
      select: { questionId: true, offeringId: true, isActive: true },
    });

    if (!existing || existing.offeringId !== offeringId) {
      res.status(404).json({ message: "Question not found" });
      return;
    }

    if (existing.isActive) {
      res.status(200).json({ question: existing });
      return;
    }

    const updated = await prisma.assessmentQuestion.update({
      where: { questionId },
      data: { isActive: true },
      select: {
        questionId: true,
        questionNumber: true,
        questionText: true,
        questionType: true,
        mcqOptions: true,
        isActive: true,
        createdAt: true,
      },
    });

    res.status(200).json({ question: updated });
  }),
);

tutorsRouter.get(
  "/:courseId/registrations",
  requireAuth,
  requireTutor,
  asyncHandler(async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth;
    const { courseId } = req.params;
    if (!auth) {
      res.status(401).json({ message: "Unauthorized" });
      return;
    }

    const allowed = await isTutorForCourse(auth.userId, courseId);
    if (!allowed) {
      res.status(403).json({ message: "Tutor is not assigned to this course" });
      return;
    }

    const programType = typeof req.query.programType === "string" ? req.query.programType : "cohort";
    const offeringId = typeof req.query.offeringId === "string" ? req.query.offeringId : undefined;

    const offerings = await prisma.courseOffering.findMany({
      where: {
        courseId,
        programType,
      },
      select: {
        offeringId: true,
        title: true,
        programType: true,
        isActive: true,
      },
      orderBy: { createdAt: "desc" },
    });

    if (offerings.length === 0) {
      res.status(200).json({ offerings: [], registrations: [] });
      return;
    }

    if (offeringId && !offerings.some((offering) => offering.offeringId === offeringId)) {
      res.status(404).json({ message: "Offering not found" });
      return;
    }

    const offeringIds = offeringId ? [offeringId] : offerings.map((offering) => offering.offeringId);
    const registrations = await prisma.registration.findMany({
      where: {
        offeringId: { in: offeringIds },
      },
      orderBy: { createdAt: "desc" },
    });

    res.status(200).json({ offerings, registrations });
  }),
);

tutorsRouter.patch(
  "/:courseId/registrations/:regId",
  requireAuth,
  requireTutor,
  asyncHandler(async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth;
    const { courseId, regId } = req.params;
    const { status } = req.body;
    if (!auth) {
      res.status(401).json({ message: "Unauthorized" });
      return;
    }

    const allowed = await isTutorForCourse(auth.userId, courseId);
    if (!allowed) {
      res.status(403).json({ message: "Tutor is not assigned to this course" });
      return;
    }

    if (status !== "approved" && status !== "rejected") {
      res.status(400).json({ message: "Invalid status" });
      return;
    }

    const registration = await prisma.registration.findUnique({
      where: { registrationId: regId },
      include: { offering: true },
    });

    if (!registration || registration.offering.courseId !== courseId) {
      res.status(404).json({ message: "Registration not found" });
      return;
    }

    const updated = await prisma.registration.update({
      where: { registrationId: regId },
      data: { status },
    });

    res.status(200).json({ registration: updated });
  }),
);

tutorsRouter.get(
  "/:courseId/cohorts",
  requireAuth,
  requireTutor,
  asyncHandler(async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth;
    const { courseId } = req.params;
    if (!auth) {
      res.status(401).json({ message: "Unauthorized" });
      return;
    }

    const allowed = await isTutorForCourse(auth.userId, courseId);
    if (!allowed) {
      res.status(403).json({ message: "Tutor is not assigned to this course" });
      return;
    }

    const cohorts = await getCourseCohorts(courseId);
    res.status(200).json({ cohorts });
  }),
);

tutorsRouter.get(
  "/:courseId/cohorts/:cohortId/members",
  requireAuth,
  requireTutor,
  asyncHandler(async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth;
    const { courseId, cohortId } = req.params;
    if (!auth) {
      res.status(401).json({ message: "Unauthorized" });
      return;
    }

    const allowed = await isTutorForCourse(auth.userId, courseId);
    if (!allowed) {
      res.status(403).json({ message: "Tutor is not assigned to this course" });
      return;
    }

    const cohort = await prisma.cohort.findUnique({
      where: { cohortId },
      select: { cohortId: true, courseId: true },
    });

    if (!cohort || cohort.courseId !== courseId) {
      res.status(404).json({ message: "Cohort not found" });
      return;
    }

    const batchNo = typeof req.query.batchNo === "string" ? Number(req.query.batchNo) : undefined;
    const members = await prisma.cohortMember.findMany({
      where: {
        cohortId,
        ...(Number.isFinite(batchNo) ? { batchNo } : {}),
      },
      select: {
        memberId: true,
        userId: true,
        email: true,
        status: true,
        batchNo: true,
        addedAt: true,
      },
      orderBy: [{ batchNo: "asc" }, { addedAt: "desc" }],
    });

    res.status(200).json({ members });
  }),
);

tutorsRouter.get(
  "/:courseId/cohorts/:cohortId/batch-projects",
  requireAuth,
  requireTutor,
  asyncHandler(async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth;
    const { courseId, cohortId } = req.params;
    if (!auth) {
      res.status(401).json({ message: "Unauthorized" });
      return;
    }

    const allowed = await isTutorForCourse(auth.userId, courseId);
    if (!allowed) {
      res.status(403).json({ message: "Tutor is not assigned to this course" });
      return;
    }

    const cohort = await prisma.cohort.findUnique({
      where: { cohortId },
      select: { cohortId: true, courseId: true },
    });

    if (!cohort || cohort.courseId !== courseId) {
      res.status(404).json({ message: "Cohort not found" });
      return;
    }

    const batchNo = typeof req.query.batchNo === "string" ? Number(req.query.batchNo) : undefined;
    const projects = await prisma.cohortBatchProject.findMany({
      where: {
        cohortId,
        ...(Number.isFinite(batchNo) ? { batchNo } : {}),
      },
      select: {
        projectId: true,
        batchNo: true,
        payload: true,
        createdAt: true,
        updatedAt: true,
      },
      orderBy: [{ batchNo: "asc" }, { updatedAt: "desc" }],
    });

    res.status(200).json({ projects });
  }),
);

tutorsRouter.get(
  "/:courseId/progress",
  requireAuth,
  requireTutor,
  asyncHandler(async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth;
    const { courseId } = req.params;
    if (!auth) {
      res.status(401).json({ message: "Unauthorized" });
      return;
    }

    const allowed = await isTutorForCourse(auth.userId, courseId);
    if (!allowed) {
      res.status(403).json({ message: "Tutor is not assigned to this course" });
      return;
    }

    const cohortId = typeof req.query.cohortId === "string" ? req.query.cohortId : undefined;
    const format = typeof req.query.format === "string" ? req.query.format : undefined;
    const stats = await getCourseProgressOverview(courseId, cohortId, format);
    res.status(200).json(stats);
  }),
);

tutorsRouter.post(
  "/email/improve",
  requireAuth,
  requireTutor,
  asyncHandler(async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth;
    if (!auth) {
      res.status(401).json({ message: "Unauthorized" });
      return;
    }

    const { message, learnerName, courseName } = req.body;
    if (!message || typeof message !== "string" || message.trim().length === 0) {
      res.status(400).json({ message: "message is required and must be non-empty" });
      return;
    }

    const tutor = await prisma.user.findUnique({
      where: { userId: auth.userId },
      select: { fullName: true },
    });

    try {
      const improvedMessage = await improveEmailMessage({
        originalMessage: message.trim(),
        tutorName: tutor?.fullName || "Your Tutor",
        learnerName: learnerName || "the learner",
        courseName: courseName || "the course",
      });
      res.status(200).json({ improvedMessage });
    } catch {
      res.status(500).json({ message: "AI improvement service is temporarily unavailable. Please try again." });
    }
  }),
);

tutorsRouter.post(
  "/email",
  requireAuth,
  requireTutor,
  emailRateLimiter,
  asyncHandler(async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth;
    if (!auth) {
      res.status(401).json({ message: "Unauthorized" });
      return;
    }

    const { to, subject, message } = req.body;
    if (!to || !subject || !message) {
      res.status(400).json({ message: "to, subject, and message are required" });
      return;
    }

    const tutor = await prisma.user.findUnique({
      where: { userId: auth.userId },
      select: { email: true, fullName: true },
    });

    if (!tutor) {
      res.status(404).json({ message: "Tutor not found" });
      return;
    }

    try {
      await sendEmail({
        to,
        subject,
        text: message,
        replyTo: tutor.email,
        fromName: tutor.fullName || "Tutor",
      });
      res.status(200).json({ message: "Email sent successfully" });
    } catch (error: any) {
      res.status(500).json({
        message: "Failed to send email. Please check your email credentials or try again later.",
        details: error instanceof Error ? error.message : "Internal server error",
      });
    }
  }),
);

tutorsRouter.get(
  "/:courseId/chatbot-stats",
  requireAuth,
  requireTutor,
  asyncHandler(async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth;
    const { courseId } = req.params;
    if (!auth) {
      res.status(401).json({ message: "Unauthorized" });
      return;
    }

    const allowed = await isTutorForCourse(auth.userId, courseId);
    if (!allowed) {
      res.status(403).json({ message: "Tutor is not assigned to this course" });
      return;
    }

    const cohortId = typeof req.query.cohortId === "string" ? req.query.cohortId : undefined;
    const learnerId = typeof req.query.learnerId === "string" ? req.query.learnerId : undefined;

    try {
      const stats = await getChatbotSessionStats(courseId, cohortId, learnerId);
      res.status(200).json({ stats });
    } catch {
      res.status(500).json({ message: "Failed to fetch chatbot statistics" });
    }
  }),
);

tutorsRouter.get(
  "/:courseId/question-analysis",
  requireAuth,
  requireTutor,
  asyncHandler(async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth;
    const { courseId } = req.params;
    if (!auth) {
      res.status(401).json({ message: "Unauthorized" });
      return;
    }

    const allowed = await isTutorForCourse(auth.userId, courseId);
    if (!allowed) {
      res.status(403).json({ message: "Tutor is not assigned to this course" });
      return;
    }

    const cohortId = typeof req.query.cohortId === "string" ? req.query.cohortId : undefined;
    const learnerId = typeof req.query.learnerId === "string" ? req.query.learnerId : undefined;
    const topicId = typeof req.query.topicId === "string" ? req.query.topicId : undefined;

    try {
      const analysis = await getQuestionTypeAnalysis(courseId, cohortId, learnerId, topicId);
      res.status(200).json({ analysis });
    } catch {
      res.status(500).json({ message: "Failed to fetch question analysis" });
    }
  }),
);

tutorsRouter.get(
  "/:courseId/chatbot-stats/learners",
  requireAuth,
  requireTutor,
  asyncHandler(async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth;
    const { courseId } = req.params;
    if (!auth) {
      res.status(401).json({ message: "Unauthorized" });
      return;
    }

    const allowed = await isTutorForCourse(auth.userId, courseId);
    if (!allowed) {
      res.status(403).json({ message: "Tutor is not assigned to this course" });
      return;
    }

    const cohortId = typeof req.query.cohortId === "string" ? req.query.cohortId : undefined;

    try {
      const learners = await getPerLearnerStats(courseId, cohortId);
      res.status(200).json({ learners });
    } catch {
      res.status(500).json({ message: "Failed to fetch per-learner statistics" });
    }
  }),
);

tutorsRouter.get(
  "/:courseId/chatbot-stats/learners/:learnerId/custom-questions",
  requireAuth,
  requireTutor,
  asyncHandler(async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth;
    const { courseId, learnerId } = req.params;
    if (!auth) {
      res.status(401).json({ message: "Unauthorized" });
      return;
    }

    const allowed = await isTutorForCourse(auth.userId, courseId);
    if (!allowed) {
      res.status(403).json({ message: "Tutor is not assigned to this course" });
      return;
    }

    const cohortId = typeof req.query.cohortId === "string" ? req.query.cohortId : undefined;

    try {
      const questions = await getLearnerCustomQuestions(courseId, learnerId, cohortId);
      res.status(200).json({ questions });
    } catch {
      res.status(500).json({ message: "Failed to fetch custom questions" });
    }
  }),
);

tutorsRouter.get(
  "/:courseId/chatbot-stats/learners/:learnerId/full-conversation",
  requireAuth,
  requireTutor,
  asyncHandler(async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth;
    const { courseId, learnerId } = req.params;
    if (!auth) {
      res.status(401).json({ message: "Unauthorized" });
      return;
    }

    const allowed = await isTutorForCourse(auth.userId, courseId);
    if (!allowed) {
      res.status(403).json({ message: "Tutor is not assigned to this course" });
      return;
    }

    const cohortId = typeof req.query.cohortId === "string" ? req.query.cohortId : undefined;

    try {
      const questions = await getLearnerFullConversation(courseId, learnerId, cohortId);
      res.status(200).json({ questions });
    } catch {
      res.status(500).json({ message: "Failed to fetch full conversation" });
    }
  }),
);

tutorsRouter.get(
  "/:courseId/chatbot-stats/modules",
  requireAuth,
  requireTutor,
  asyncHandler(async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth;
    const { courseId } = req.params;
    if (!auth) {
      res.status(401).json({ message: "Unauthorized" });
      return;
    }

    const allowed = await isTutorForCourse(auth.userId, courseId);
    if (!allowed) {
      res.status(403).json({ message: "Tutor is not assigned to this course" });
      return;
    }

    const cohortId = typeof req.query.cohortId === "string" ? req.query.cohortId : undefined;

    try {
      const modules = await getModuleActivityOverview(courseId, cohortId);
      res.status(200).json({ modules });
    } catch {
      res.status(500).json({ message: "Failed to fetch module overview" });
    }
  }),
);
