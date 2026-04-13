import { prisma } from "./prisma.js";

export interface AuditTask {
  id: number | string;
  location?: string;
  text: string;
  completed: boolean;
  verified: boolean;
  rejectionReason?: string;
}

export async function getAuditLog(submissionId: string) {
  return prisma.courseAuditMessage.findMany({
    where: { submissionId },
    orderBy: { createdAt: "asc" },
    include: {
      sender: {
        select: {
          fullName: true,
          userId: true,
          role: true,
        }
      }
    }
  });
}

export async function addAuditEntry(data: {
  submissionId: string;
  senderId: string;
  senderRole: string;
  type: "standard" | "request_edit";
  text?: string;
  tasks?: AuditTask[];
}) {
  const { submissionId, senderId, senderRole, type, text, tasks } = data;

  // Use a transaction to ensure both message creation and status update happen together
  return prisma.$transaction(async (tx) => {
    const message = await tx.courseAuditMessage.create({
      data: {
        submissionId,
        senderId,
        senderRole,
        type,
        text,
        tasks: tasks as any, // Cast for JSONB
      },
    });

    // If it's a request_edit from a Tutor, automatically move the submission to 'revision'
    if (type === "request_edit" && senderRole === "Tutor") {
      await tx.courseSubmission.update({
        where: { submissionId },
        data: { status: "revision" },
      });
    }

    return message;
  });
}

export async function updateAuditTaskStatus(
  messageId: string,
  taskId: string | number,
  update: Partial<AuditTask>
) {
  // 1. Fetch the existing message to get the tasks array
  const message = await prisma.courseAuditMessage.findUnique({
    where: { id: messageId },
  });

  if (!message || !message.tasks || !Array.isArray(message.tasks)) {
    throw new Error("Message or tasks not found");
  }

  // 2. Update the specific task in the JSON array
  const tasks = (message.tasks as unknown as AuditTask[]).map((task) => {
    if (String(task.id) === String(taskId)) {
      return { ...task, ...update };
    }
    return task;
  });

  // 3. Save it back
  return prisma.courseAuditMessage.update({
    where: { id: messageId },
    data: { tasks: tasks as any },
  });
}
