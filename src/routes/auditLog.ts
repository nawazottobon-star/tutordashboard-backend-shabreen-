import express from "express";
import { asyncHandler } from "../shared/utils/asyncHandler.js";
import { requireAuth, type AuthenticatedRequest } from "../middleware/requireAuth.js";
import { 
  getAuditLog, 
  addAuditEntry, 
  updateAuditTaskStatus,
  deleteAuditTask 
} from "../services/auditService.js";

export const auditLogRouter = express.Router();

// 1. Get entire history for a submission
auditLogRouter.get(
  "/:submissionId",
  requireAuth,
  asyncHandler(async (req, res) => {
    const { submissionId } = req.params;
    const history = await getAuditLog(submissionId);
    res.status(200).json({ history });
  })
);

// Helper for broadcasting
const broadcastUpdate = (req: any, submissionId: string) => {
  const io = req.app.get("io");
  if (io) {
    io.to(`audit:${submissionId}`).emit("audit_update", { submissionId });
  }
};


// 2. Add new message or task list
auditLogRouter.post(
  "/:submissionId",
  requireAuth,
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const { submissionId } = req.params;
    const { type, text, tasks } = req.body;
    
    // Pull sender info securely from Auth context
    const senderId = req.auth?.userId;
    let senderRole = req.auth?.role || "Tutor"; // Default to Tutor role context

    // Fix role casing to match "Admin" | "Tutor"
    if (senderRole.toLowerCase() === "admin") senderRole = "Admin";
    else senderRole = "Tutor";

    if (!senderId) {
      res.status(401).json({ message: "Sender identification failed" });
      return;
    }

    const message = await addAuditEntry({
      submissionId,
      senderId,
      senderRole: senderRole as any,
      type,
      text,
      tasks
    });

    broadcastUpdate(req, submissionId);

    res.status(201).json({ message });
  })
);

// 3. Update status of a single task
auditLogRouter.patch(
  "/message/:messageId/task/:taskId",
  requireAuth,
  asyncHandler(async (req, res) => {
    const { messageId, taskId } = req.params;
    const { completed, verified, rejectionReason } = req.body;

    const updatedMessage = await updateAuditTaskStatus(messageId, taskId, {
      completed,
      verified,
      rejectionReason
    });

    broadcastUpdate(req, updatedMessage.submissionId);

    res.status(200).json({ message: updatedMessage });
  })
);
// 4. Delete a single task
auditLogRouter.delete(
  "/:submissionId/message/:messageId/task/:taskId",
  requireAuth,
  asyncHandler(async (req, res) => {
    const { submissionId, messageId, taskId } = req.params;

    await deleteAuditTask(messageId, taskId);

    broadcastUpdate(req, submissionId);

    res.status(200).json({ message: "Task deleted successfully" });
  })
);
