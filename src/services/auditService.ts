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
    try {
      console.log(`[AuditService] Creating message for submission ${submissionId}, type: ${type}`);
      const message = await tx.courseAuditMessage.create({
        data: {
          submissionId,
          senderId,
          senderRole,
          type,
          text: text || "",
          tasks: tasks ? (tasks as any) : undefined,
        },
      });

      // If it's a request_edit from a Tutor, we previously tried to set status to 'revision'
      // but this matches no DB check constraint, so we skip and let only manual transitions happen for now.
      
      return message;
    } catch (error: any) {
      console.error("[AuditService] Fatal error in addAuditEntry transaction:", error);
      throw error; // Re-throw to trigger the 500 so we see it in logs, but now we have context
    }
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
      // Hard Lock: Once verified, a task cannot be changed by anyone
      if (task.verified) {
        return task; 
      }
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
export async function deleteAuditTask(
  messageId: string,
  taskId: string | number
) {
  // 1. Fetch the existing message to get the tasks array
  const message = await prisma.courseAuditMessage.findUnique({
    where: { id: messageId },
  });

  if (!message || !message.tasks || !Array.isArray(message.tasks)) {
    throw new Error("Message or tasks not found");
  }

  // 2. Soft Delete: Find the specific task and mark it as deleted
  const updatedTasks = (message.tasks as unknown as AuditTask[]).map(
    (task) => {
      if (String(task.id) === String(taskId)) {
        return { ...task, deleted: true };
      }
      return task;
    }
  );

  // 3. Save it back
  return prisma.courseAuditMessage.update({
    where: { id: messageId },
    data: { tasks: updatedTasks as any },
  });
}
