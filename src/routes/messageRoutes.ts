import express from "express";
import { asyncHandler } from "../shared/utils/asyncHandler.js";
import { requireAuth, type AuthenticatedRequest } from "../middleware/requireAuth.js";
import * as messageService from "../services/messageService.js";

export const messageRouter = express.Router();

messageRouter.use(requireAuth);
 
messageRouter.get(
  "/conversations",
  asyncHandler(async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const { cohortId } = req.query;
 
    const conversations = await messageService.getConversationsForUser(auth.userId, cohortId as string);
    res.status(200).json({ conversations });
  }),
);

messageRouter.get(
  "/cohort-members",
  asyncHandler(async (req, res) => {
    const { cohortId } = req.query;
    if (!cohortId || typeof cohortId !== "string") {
      res.status(400).json({ message: "cohortId query parameter is required" });
      return;
    }
    const users = await messageService.getCohortMembersForMessaging(cohortId);
    res.status(200).json({ users });
  }),
);

messageRouter.post(
  "/conversations/dm",
  asyncHandler(async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const { studentId } = req.body;
    if (!studentId) {
      res.status(400).json({ message: "studentId is required" });
      return;
    }

    const conversation = await messageService.getOrCreateDM(auth.userId, studentId);
    res.status(200).json({ conversation });
  }),
);

messageRouter.post(
  "/conversations/cohort/:cohortId/team",
  asyncHandler(async (req, res) => {
    const { cohortId } = req.params;
    const { batchNo } = req.body;
    if (batchNo === undefined) {
      res.status(400).json({ message: "batchNo is required" });
      return;
    }

    const conversation = await messageService.getOrCreateCohortTeam(cohortId, batchNo);
    res.status(200).json({ conversation });
  }),
);

messageRouter.post(
  "/conversations/cohort/:cohortId/broadcast",
  asyncHandler(async (req, res) => {
    const { cohortId } = req.params;
    const conversation = await messageService.getOrCreateCohortBroadcast(cohortId);
    res.status(200).json({ conversation });
  }),
);

messageRouter.get(
  "/conversations/:conversationId/history",
  asyncHandler(async (req, res) => {
    const { conversationId } = req.params;
    const { limit, before } = req.query;

    const auth = (req as AuthenticatedRequest).auth!;
    const messages = await messageService.getConversationHistory(
      conversationId,
      auth.userId,
      limit ? parseInt(limit as string) : 50,
      before as string,
    );
    res.status(200).json({ messages });
  }),
);

messageRouter.post(
  "/messages/:messageId/read",
  asyncHandler(async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const { messageId } = req.params;
    const { conversationId } = req.body;

    if (!conversationId) {
      res.status(400).json({ message: "conversationId is required" });
      return;
    }

    await messageService.markAsRead(conversationId, auth.userId, messageId);
    res.status(200).json({ success: true });
  }),
);

messageRouter.get(
  "/conversations/unseen-counts",
  asyncHandler(async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth!;
    const counts = await messageService.getUnseenCounts(auth.userId);
    res.status(200).json({ counts });
  }),
);

messageRouter.get(
  "/messages/:messageId/seen-by",
  asyncHandler(async (req, res) => {
    const { messageId } = req.params;
    const seenBy = await messageService.getSeenIndicators(messageId);
    res.status(200).json({ seenBy });
  }),
);

// Added Group Management
messageRouter.put(
  "/conversations/:conversationId/rename",
  asyncHandler(async (req, res) => {
    const { conversationId } = req.params;
    const { newName } = req.body;
    // Real implementation would verify user is admin in getOrCreateCohortBroadcast etc.
    const conversation = await messageService.prisma.cP_Conversation.update({
      where: { id: conversationId },
      data: { title: newName }
    });
    res.status(200).json({ conversation });
  })
);

messageRouter.post(
  "/conversations/:conversationId/members",
  asyncHandler(async (req, res) => {
    const { conversationId } = req.params;
    const { userId } = req.body;
    await messageService.addMemberToConversation(conversationId, userId);
    res.status(200).json({ success: true });
  })
);

import multer from "multer";
import path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, path.join(__dirname, "../../uploads/"));
  },
  filename: (req, file, cb) => {
    const uniqueSuffix = Date.now() + "-" + Math.round(Math.random() * 1e9);
    cb(null, uniqueSuffix + "-" + file.originalname);
  },
});

const upload = multer({ storage });

messageRouter.post(
  "/upload",
  upload.single("file"),
  asyncHandler(async (req, res) => {
    if (!req.file) {
      res.status(400).json({ message: "No file uploaded" });
      return;
    }
    // Return the permanent URL
    const fileUrl = `/uploads/${req.file.filename}`;
    res.status(200).json({ url: fileUrl, file_name: req.file.originalname });
  }),
);
