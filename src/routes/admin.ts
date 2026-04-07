import express from "express";
import { asyncHandler } from "../shared/utils/asyncHandler.js";
import { requireAuth } from "../middleware/requireAuth.js";
import { requireAdmin } from "../middleware/requireRole.js";
import { 
  getTutorApplications, 
  approveTutorApplication, 
  rejectTutorApplication,
  getCourseSubmissions,
  getCourseSubmissionById
} from "../services/adminService.js";

const adminRouter = express.Router();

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
    const submission = await getCourseSubmissionById(submissionId);
    if (!submission) {
      res.status(404).json({ message: "Submission not found" });
      return;
    }
    res.status(200).json({ submission });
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
