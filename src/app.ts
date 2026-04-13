import express from "express";
import type { Express } from "express";
import path from "path";
import { fileURLToPath } from "url";
import cookieParser from "cookie-parser";
import cors from "cors";
import { healthRouter } from "./routes/health.js";
import { authRouter } from "./routes/auth.js";
import { usersRouter } from "./routes/users.js";
import { lessonsRouter } from "./routes/lessons.js";
import { coursesRouter } from "./routes/courses.js";
import { tutorApplicationsRouter } from "./routes/tutorApplications.js";
import { pagesRouter } from "./routes/pages.js";
import { env } from "./config/env.js";
import { tutorsRouter } from "./routes/tutors.js";
import { adminRouter } from "./routes/admin.js";
import { activityRouter } from "./routes/activity.js";
import { courseSubmissionsRouter } from "./routes/courseSubmissions.js";
import { workshopsRouter } from "./routes/workshops.js";
import { publicWorkshopsRouter } from "./routes/publicWorkshops.js";
import { coldCallRouter } from "./routes/coldCall.js";
import { aiRouter } from "./routes/ai.js";
import { messageRouter } from "./routes/messageRoutes.js";
import { auditLogRouter } from "./routes/auditLog.js";


export function createApp(): Express {
  const app = express();
  
  const __filename = fileURLToPath(import.meta.url);
  const __dirname = path.dirname(__filename);
  
  const allowedOrigins = [...env.frontendAppUrls, 'http://localhost:5174', 'http://localhost:5175', 'http://localhost:5176', 'http://localhost:6710'];
  const corsOptions: cors.CorsOptions = {
    origin: (origin: string | undefined, callback: (err: Error | null, allow?: boolean) => void) => {
      if (!origin) {
        callback(null, true);
        return;
      }
      if (allowedOrigins.some((allowed) => origin === allowed)) {
        callback(null, true);
        return;
      }
      callback(new Error(`Origin ${origin} is not allowed by CORS`));
    },
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
  };

  app.use(cors(corsOptions));
  app.options("*", cors(corsOptions));
  
  // Serve uploaded files statically
  app.use("/uploads", express.static(path.join(__dirname, "../uploads")));
  app.use(cookieParser());
  app.use(express.json());
  app.use(express.urlencoded({ extended: false }));
  app.get("/", (_req, res) => {
    res.status(200).json({ message: "Course Platform API" });
  });
  app.use("/health", healthRouter);
  app.use("/auth", authRouter);
  app.use("/users", usersRouter);
  app.use("/lessons", lessonsRouter);
  app.use("/courses", coursesRouter);
  app.use("/tutor-applications", tutorApplicationsRouter);
  app.use("/pages", pagesRouter);
  app.use("/tutors", tutorsRouter);
  app.use("/course-submissions", courseSubmissionsRouter);
  app.use("/admin", adminRouter);
  app.use("/activity", activityRouter);
  app.use("/ai", aiRouter);

  // Mirror routes under /api/* so the frontend can call them with a consistent prefix.
  const apiRouter = express.Router();
  apiRouter.use("/health", healthRouter);
  apiRouter.use("/auth", authRouter);
  apiRouter.use("/users", usersRouter);
  apiRouter.use("/lessons", lessonsRouter);
  apiRouter.use("/courses", coursesRouter);
  apiRouter.use("/tutor-applications", tutorApplicationsRouter);
  apiRouter.use("/pages", pagesRouter);
  apiRouter.use("/tutors", tutorsRouter);
  apiRouter.use("/course-submissions", courseSubmissionsRouter);
  apiRouter.use("/admin", adminRouter);
  apiRouter.use("/activity", activityRouter);
  apiRouter.use("/workshops", workshopsRouter);
  apiRouter.use("/public/workshops", publicWorkshopsRouter);
  apiRouter.use("/cold-call", coldCallRouter);
  apiRouter.use("/ai", aiRouter);
  apiRouter.use("/messaging", messageRouter);
  apiRouter.use("/audit-log", auditLogRouter);
  app.use("/api", apiRouter);

  app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    console.error("Unhandled error", err);
    res.status(500).json({ message: "Internal server error" });
  });

  return app;
}
