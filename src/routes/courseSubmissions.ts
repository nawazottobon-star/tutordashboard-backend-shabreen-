import express from "express";
import { z } from "zod";
import { prisma } from "../services/prisma.js";
import { asyncHandler } from "../shared/utils/asyncHandler.js";
import { requireAuth, type AuthenticatedRequest } from "../middleware/requireAuth.js";
import { requireTutor } from "../middleware/requireRole.js";

const courseSubmissionsRouter = express.Router();

function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .trim() || "course";
}

async function ensureUniqueSlug(baseSlug: string, tx: any): Promise<string> {
  let slug = baseSlug;
  let counter = 2;
  while (true) {
    const existing = await tx.course.findUnique({ where: { slug } });
    if (!existing) return slug;
    slug = `${baseSlug}-${counter++}`;
  }
}

const fileItemSchema = z.object({
  name: z.string(),
  url: z.string(),
  type: z.string().optional()
});

const submissionSchema = z.object({
  courseName: z.string().min(1, "Course name is required"),
  description: z.string().optional(),
  targetAudience: z.string().optional(),
  durationWeeks: z.number().int().optional(),
  category: z.string().min(1, "Category is required").default("General"),
  moduleCount: z.number().int().min(1, "Module count must be at least 1").default(1),
  priceHigh: z.number().optional(),
  priceLow: z.number().optional(),
  discountPercent: z.number().int().optional(),
  apiKeyEncrypted: z.string().optional(),
  apiKeyHint: z.string().optional(),
  apiKeyProvider: z.string().optional(),
  uploadedDocuments: z.array(fileItemSchema).default([]),
  videoLinks: z.array(z.string()).default([]),
  learnerLevel: z.string().optional(),
  requiresApiKey: z.boolean().default(false),
  courseObjectives: z.string().optional(),
  submissionMode: z.string().default("simple"),
  structuredCurriculum: z.any().optional(),
  status: z.enum(["draft", "pending_review", "accepted", "rejected"]).default("draft"),
  programType: z.enum(["cohort", "ondemand", "workshop"]).default("ondemand"),
  learnerPersona: z.array(z.string()).default([]),
});

courseSubmissionsRouter.post(
  "/",
  requireAuth,
  requireTutor,
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const userId = req.auth?.userId;
    if (!userId) {
      res.status(401).json({ message: "Not authenticated" });
      return;
    }

    const tutor = await prisma.tutor.findUnique({
      where: { userId }
    });

    if (!tutor) {
      res.status(404).json({ message: "Tutor profile not found" });
      return;
    }

    const payloadResult = submissionSchema.safeParse(req.body);

    console.log("----------------------------------------------------------------");
    console.log(`[PHANTOM-TRAP] Received POST /api/course-submissions at ${new Date().toISOString()}`);
    console.log(`[PHANTOM-TRAP] User-Agent: ${req.headers['user-agent']}`);
    console.log(`[PHANTOM-TRAP] Origin: ${req.headers['origin']}`);
    console.log(`[PHANTOM-TRAP] Referer: ${req.headers['referer']}`);
    console.log(`[PHANTOM-TRAP] Auth Header present: ${!!req.headers['authorization']}`);
    console.log(`[PHANTOM-TRAP] Body: ${JSON.stringify(req.body, null, 2)}`);
    console.log("----------------------------------------------------------------");

    if (!payloadResult.success) {
      res.status(400).json({ 
        message: "Invalid submission data", 
        details: payloadResult.error.errors 
      });
      return;
    }
    
    const payload = payloadResult.data;

    // Enforce business logic matching the db check
    if (payload.priceLow !== undefined && payload.priceHigh !== undefined && payload.priceLow > payload.priceHigh) {
      res.status(400).json({ message: "Lowest price cannot be greater than highest price" });
      return;
    }

    const submission = await prisma.$transaction(async (tx) => {
      // 1. Create the submission record
      const sub = await tx.courseSubmission.create({
        data: {
          tutorId: tutor.tutorId,
          courseName: payload.courseName,
          description: payload.description,
          targetAudience: payload.targetAudience,
          durationWeeks: payload.durationWeeks,
          category: payload.category,
          learnerLevel: payload.learnerLevel,
          requiresApiKey: payload.requiresApiKey,
          courseObjectives: payload.courseObjectives,
          submissionMode: payload.submissionMode,
          moduleCount: payload.moduleCount,
          priceHigh: payload.priceHigh,
          priceLow: payload.priceLow,
          discountPercent: payload.discountPercent,
          apiKeyEncrypted: payload.apiKeyEncrypted,
          apiKeyHint: payload.apiKeyHint,
          apiKeyProvider: payload.apiKeyProvider,
          uploadedDocuments: payload.uploadedDocuments,
          videoLinks: payload.videoLinks,
          structuredCurriculum: payload.structuredCurriculum,
          status: payload.status,
          programType: payload.programType,
          learnerPersona: payload.learnerPersona,
        }
      });

      console.log(`[TRACE] Course creation transaction started for submission: ${sub.submissionId}`);
      console.trace("[TRACE-STACK] Course creation origin");

      // 2. Create the live course shell in the courses table
      const baseSlug = slugify(payload.courseName);
      const slug = await ensureUniqueSlug(baseSlug, tx);

      await tx.course.upsert({
        where: { courseId: sub.submissionId },
        update: {
          courseName: payload.courseName,
          description: payload.description ?? "",
          category: payload.category,
          level: payload.learnerLevel || "Beginner",
          updatedAt: new Date(),
        },
        create: {
          courseId: sub.submissionId,
          courseName: payload.courseName,
          description: payload.description ?? "",
          slug,
          category: payload.category,
          level: payload.learnerLevel || "Beginner",
        },
      });

      // 3. Link the tutor as owner of this course
      const existingLink = await tx.courseTutor.findFirst({
        where: { courseId: sub.submissionId, tutorId: tutor.tutorId },
      });

      if (!existingLink) {
        await tx.courseTutor.create({
          data: {
            courseId: sub.submissionId,
            tutorId: tutor.tutorId,
            role: "owner",
            isActive: true,
          },
        });
      }

      return sub;
    });

    res.status(201).json({
      message: "Course submission created successfully",
      submission
    });
  })
);

courseSubmissionsRouter.get(
  "/me",
  requireAuth,
  requireTutor,
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const userId = req.auth?.userId;
    if (!userId) {
      res.status(401).json({ message: "Not authenticated" });
      return;
    }

    const tutor = await prisma.tutor.findUnique({
      where: { userId }
    });

    if (!tutor) {
      res.status(404).json({ message: "Tutor profile not found" });
      return;
    }

    const submissions = await prisma.courseSubmission.findMany({
      where: { tutorId: tutor.tutorId },
      orderBy: { createdAt: "desc" }
    });

    res.json({ submissions });
  })
);

const isUuid = (value: string) =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);

courseSubmissionsRouter.get(
  "/:submissionId/review-data",
  requireAuth,
  requireTutor,
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const userId = req.auth?.userId;
    const { submissionId } = req.params;

    if (!isUuid(submissionId)) {
      res.status(400).json({ message: "Invalid submissionId" });
      return;
    }

    const tutor = await prisma.tutor.findUnique({ where: { userId } });
    if (!tutor) {
      res.status(404).json({ message: "Tutor profile not found" });
      return;
    }

    const submission = await prisma.courseSubmission.findUnique({
      where: { submissionId },
      select: { tutorId: true, courseName: true }
    });

    if (!submission) {
      res.status(404).json({ message: "Submission not found" });
      return;
    }

    // Ownership check
    if (submission.tutorId !== tutor.tutorId) {
      res.status(403).json({ message: "Forbidden: You do not own this submission" });
      return;
    }

    try {
      const topics = await prisma.draftTopics.findMany({
        where: { courseId: submissionId },
        orderBy: [{ moduleNo: "asc" }, { topicNumber: "asc" }],
      });

      const assets = await prisma.draftTopicContentAsset.findMany({
        where: { courseId: submissionId },
        include: { topic: { select: { moduleNo: true, topicNumber: true } } }
      });

      res.status(200).json({
        courseName: submission.courseName,
        topics,
        assets: assets.map((asset) => ({
          topicId: asset.topicId,
          moduleNo: asset.topic?.moduleNo ?? 1,
          topicNumber: asset.topic?.topicNumber ?? 1,
          contentKey: asset.contentKey,
          contentType: asset.contentType,
          personaKey: asset.personaKey,
          payload: asset.payload,
        })),
      });
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch review data", error });
    }
  })
);

courseSubmissionsRouter.post(
  "/:submissionId/approve",
  requireAuth,
  requireTutor,
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const userId = req.auth?.userId;
    const { submissionId } = req.params;

    if (!isUuid(submissionId)) {
      res.status(400).json({ message: "Invalid submissionId" });
      return;
    }

    const tutor = await prisma.tutor.findUnique({ where: { userId } });
    if (!tutor) {
      res.status(404).json({ message: "Tutor profile not found" });
      return;
    }

    const submission = await prisma.courseSubmission.findUnique({
      where: { submissionId },
      select: { tutorId: true }
    });

    if (!submission) {
      res.status(404).json({ message: "Submission not found" });
      return;
    }

    if (submission.tutorId !== tutor.tutorId) {
      res.status(403).json({ message: "Forbidden: You do not own this submission" });
      return;
    }

    await prisma.courseSubmission.update({
      where: { submissionId },
      data: { status: "approved" } // Use 'approved' to match Hub visibility logic
    });

    res.status(200).json({ message: "Submission approved successfully" });
  })
);

export { courseSubmissionsRouter };
