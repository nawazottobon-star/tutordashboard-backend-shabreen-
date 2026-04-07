import express from "express";
import { asyncHandler } from "../shared/utils/asyncHandler.js";
import { requireAuth } from "../middleware/requireAuth.js";
import { requireAdmin } from "../middleware/requireRole.js";
import { prisma } from "../services/prisma.js";
import { 
  getTutorApplications, 
  approveTutorApplication, 
  rejectTutorApplication,
  getCourseSubmissions,
  getCourseSubmissionById
} from "../services/adminService.js";

const adminRouter = express.Router();

const isUuid = (value: string) =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);

const slugify = (value: string) =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .trim() || "course";

const ensureUniqueSlug = async (baseSlug: string) => {
  let slug = baseSlug;
  let counter = 2;
  while (true) {
    const existing = await prisma.course.findUnique({ where: { slug } });
    if (!existing) return slug;
    slug = `${baseSlug}-${counter}`;
    counter += 1;
  }
};

adminRouter.get(
  "/course-submissions",
  requireAuth,
  requireAdmin,
  asyncHandler(async (_req, res) => {
    const submissions = await getCourseSubmissions();
    res.status(200).json({ submissions });
  }),
);

adminRouter.get(
  "/course-submissions/:submissionId",
  requireAuth,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { submissionId } = req.params;
    if (!isUuid(submissionId)) {
      res.status(400).json({ message: "Invalid submissionId" });
      return;
    }
    const submission = await getCourseSubmissionById(submissionId);
    if (!submission) {
      res.status(404).json({ message: "Submission not found" });
      return;
    }
    res.status(200).json({ submission });
  }),
);

adminRouter.get(
  "/course-submissions/:submissionId/draft-topics",
  requireAuth,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { submissionId } = req.params;
    if (!isUuid(submissionId)) {
      res.status(400).json({ message: "Invalid submissionId" });
      return;
    }
    const submission = await getCourseSubmissionById(submissionId);
    if (!submission) {
      res.status(404).json({ message: "Submission not found" });
      return;
    }

    try {
      const topics = await prisma.draftTopics.findMany({
        where: { courseId: submissionId },
        orderBy: [{ moduleNo: "asc" }, { topicNumber: "asc" }],
      });

      res.status(200).json({ topics });
    } catch (error) {
      const detail = error instanceof Error ? error.message : "Unknown error";
      res.status(500).json({ message: "Draft topics query failed", detail });
    }
  }),
);

adminRouter.put(
  "/course-submissions/:submissionId/draft-topics",
  requireAuth,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { submissionId } = req.params;
    if (!isUuid(submissionId)) {
      res.status(400).json({ message: "Invalid submissionId" });
      return;
    }
    const submission = await getCourseSubmissionById(submissionId);
    if (!submission) {
      res.status(404).json({ message: "Submission not found" });
      return;
    }

    const topics = Array.isArray(req.body?.topics) ? req.body.topics : null;
    if (!topics) {
      res.status(400).json({ message: "topics array is required" });
      return;
    }

    try {
      const baseSlug = slugify(submission.courseName ?? "");
      const slug = await ensureUniqueSlug(baseSlug);

      await prisma.$transaction(async (tx) => {
        const existingCourse = await tx.course.findUnique({ where: { courseId: submissionId } });
        if (!existingCourse) {
          await tx.course.create({
            data: {
              courseId: submissionId,
              courseName: submission.courseName ?? "Untitled Course",
              description: submission.description ?? "",
              slug,
            },
          });
        }

        await tx.draftTopics.deleteMany({ where: { courseId: submissionId } });
        if (topics.length > 0) {
          await tx.draftTopics.createMany({
            data: topics.map((topic: any) => ({
              courseId: submissionId,
              moduleNo: Number(topic.moduleNo ?? 0),
              moduleName: String(topic.moduleName ?? ""),
              topicNumber: Number(topic.topicNumber ?? 0),
              topicName: String(topic.topicName ?? ""),
              contentType: String(topic.contentType ?? "reading"),
              videoUrl: topic.videoUrl ?? null,
              pptUrl: topic.pptUrl ?? null,
              textContent: topic.textContent ?? null,
              textContentSports: topic.textContentSports ?? null,
              textContentCooking: topic.textContentCooking ?? null,
              textContentAdventure: topic.textContentAdventure ?? null,
              isPreview: Boolean(topic.isPreview ?? false),
            })),
          });
        }
      });

      res.status(200).json({ message: "Draft topics saved" });
    } catch (error) {
      const detail = error instanceof Error ? error.message : "Unknown error";
      res.status(500).json({ message: "Draft topics save failed", detail });
    }
  }),
);

adminRouter.post(
  "/course-submissions/:submissionId/publish-topics",
  requireAuth,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { submissionId } = req.params;
    if (!isUuid(submissionId)) {
      res.status(400).json({ message: "Invalid submissionId" });
      return;
    }
    const submission = await getCourseSubmissionById(submissionId);
    if (!submission) {
      res.status(404).json({ message: "Submission not found" });
      return;
    }

    try {
      const draftTopics = await prisma.draftTopics.findMany({
        where: { courseId: submissionId },
        orderBy: [{ moduleNo: "asc" }, { topicNumber: "asc" }],
      });

      if (draftTopics.length === 0) {
        res.status(400).json({ message: "No draft topics to publish" });
        return;
      }

      await prisma.$transaction(async (tx) => {
        const existingCourse = await tx.course.findUnique({ where: { courseId: submissionId } });
        if (!existingCourse) {
          const baseSlug = slugify(submission.courseName ?? "");
          const slug = await ensureUniqueSlug(baseSlug);
          await tx.course.create({
            data: {
              courseId: submissionId,
              courseName: submission.courseName ?? "Untitled Course",
              description: submission.description ?? "",
              slug,
            },
          });
        }

        for (const draft of draftTopics) {
          await tx.topic.upsert({
            where: {
              courseId_moduleNo_topicNumber: {
                courseId: submissionId,
                moduleNo: draft.moduleNo,
                topicNumber: draft.topicNumber,
              },
            },
            update: {
              moduleName: draft.moduleName,
              topicName: draft.topicName,
              contentType: draft.contentType,
              videoUrl: draft.videoUrl,
              pptUrl: draft.pptUrl,
              textContent: draft.textContent,
              textContentSports: draft.textContentSports,
              textContentCooking: draft.textContentCooking,
              textContentAdventure: draft.textContentAdventure,
              isPreview: draft.isPreview,
            },
            create: {
              courseId: submissionId,
              moduleNo: draft.moduleNo,
              moduleName: draft.moduleName,
              topicNumber: draft.topicNumber,
              topicName: draft.topicName,
              contentType: draft.contentType,
              videoUrl: draft.videoUrl,
              pptUrl: draft.pptUrl,
              textContent: draft.textContent,
              textContentSports: draft.textContentSports,
              textContentCooking: draft.textContentCooking,
              textContentAdventure: draft.textContentAdventure,
              isPreview: draft.isPreview,
            },
          });
        }

        await tx.courseSubmission.update({
          where: { submissionId },
          data: { status: "accepted" },
        });
      });

      res.status(200).json({ message: "Topics published" });
    } catch (error) {
      const detail = error instanceof Error ? error.message : "Unknown error";
      res.status(500).json({ message: "Publish topics failed", detail });
    }
  }),
);

adminRouter.get(
  "/tutor-applications",
  requireAuth,
  requireAdmin,
  asyncHandler(async (_req, res) => {
    const applications = await getTutorApplications();
    res.status(200).json({ applications });
  }),
);

adminRouter.post(
  "/tutor-applications/:applicationId/approve",
  requireAuth,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { applicationId } = req.params;
    const result = await approveTutorApplication(applicationId);

    if (result.status === 200 && result.data) {
      res.status(200).json(result.data);
    } else {
      res.status(result.status).json({ message: result.message });
    }
  }),
);

adminRouter.post(
  "/tutor-applications/:applicationId/reject",
  requireAuth,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { applicationId } = req.params;
    const result = await rejectTutorApplication(applicationId);
    res.status(result.status).json({ message: result.message });
  }),
);

export { adminRouter };
