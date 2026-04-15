import { prisma } from "./prisma.js";
import { verifyPassword } from "../shared/utils/password.js";
import { createSession } from "./sessionService.js";

export async function isTutorForCourse(userId: string, courseId: string): Promise<boolean> {
    const assignment = await prisma.courseTutor.findFirst({
        where: {
            courseId,
            isActive: true,
            tutor: { userId },
        },
        select: { courseTutorId: true },
    });
    return Boolean(assignment);
}

export async function checkTutorHasCourses(userId: string) {
    const count = await prisma.courseTutor.count({
        where: {
            isActive: true,
            tutor: { userId },
        },
    });
    return count > 0;
}

export async function getTutorCourses(userId: string) {
    const courses = await prisma.courseTutor.findMany({
        where: {
            isActive: true,
            tutor: { userId },
        },
        include: {
            course: {
                select: {
                    courseId: true,
                    courseName: true,
                    slug: true,
                    description: true,
                },
            },
        },
    });

    return courses.map((entry) => ({
        courseId: entry.course.courseId,
        slug: entry.course.slug,
        title: entry.course.courseName,
        description: entry.course.description,
        role: entry.role,
    }));
}

export async function loginTutor(emailRaw: string | undefined, passwordRaw: string | undefined) {
    const email = typeof emailRaw === "string" ? emailRaw.trim().toLowerCase() : "";
    const password = typeof passwordRaw === "string" ? passwordRaw : "";

    if (!email || !password) {
        return { status: 400, message: "Email and password are required" };
    }

    const user = await prisma.user.findUnique({
        where: { email },
        select: {
            userId: true,
            email: true,
            fullName: true,
            role: true,
            passwordHash: true,
            tutorProfile: {
                select: {
                    tutorId: true,
                    displayName: true,
                },
            },
        },
    });

    if (!user || (user.role !== "tutor" && user.role !== "admin")) {
        return { status: 403, message: "Tutor account required" };
    }

    const passwordValid = await verifyPassword(password, user.passwordHash);
    if (!passwordValid) {
        return { status: 401, message: "Wrong email or wrong password" };
    }

    const tokens = await createSession(user.userId, user.role);

    return {
        status: 200,
        data: {
            user: {
                id: user.userId,
                email: user.email,
                fullName: user.fullName,
                role: user.role,
                tutorId: user.tutorProfile?.tutorId,
                displayName: user.tutorProfile?.displayName ?? user.fullName,
            },
            session: {
                accessToken: tokens.accessToken,
                accessTokenExpiresAt: tokens.accessTokenExpiresAt.toISOString(),
                refreshToken: tokens.refreshToken,
                refreshTokenExpiresAt: tokens.refreshTokenExpiresAt.toISOString(),
                sessionId: tokens.sessionId,
            },
        },
    };
}
export async function getOrgUsers() {
    const users = await prisma.user.findMany({
        select: {
            userId: true,
            fullName: true,
            email: true,
            role: true,
        },
        orderBy: { fullName: "asc" },
    });
 
    return users.map((u) => ({
        id: u.userId,
        full_name: u.fullName,
        email: u.email,
        role: u.role,
    }));
}

// ---------------------------------------------------------------------------
// Profile Page APIs
// ---------------------------------------------------------------------------

export async function getTutorProfile(userId: string) {
    const user = await prisma.user.findUnique({
        where: { userId },
        select: {
            userId: true,
            email: true,
            phone: true,
            fullName: true,
            role: true,
            createdAt: true,
            tutorProfile: {
                select: {
                    tutorId: true,
                    displayName: true,
                    bio: true,
                    createdAt: true,
                },
            },
        },
    });

    if (!user) return null;

    return {
        userId: user.userId,
        fullName: user.fullName,
        email: user.email,
        phone: user.phone ?? null,
        role: user.role,
        accountCreatedAt: user.createdAt,
        tutor: user.tutorProfile
            ? {
                  tutorId: user.tutorProfile.tutorId,
                  displayName: user.tutorProfile.displayName,
                  bio: user.tutorProfile.bio ?? null,
                  profileCreatedAt: user.tutorProfile.createdAt,
              }
            : {
                  tutorId: null,
                  displayName: null,
                  bio: null,
                  profileCreatedAt: null,
              },
    };
}

export async function updateTutorProfile(
    userId: string,
    data: { displayName?: string; bio?: string | null },
) {
    // Verify tutor record exists — we only update, never create here
    // (creation is handled during the onboarding/login flow)
    const tutor = await prisma.tutor.findUnique({ where: { userId } });
    if (!tutor) return null;

    const updateData: { displayName?: string; bio?: string | null } = {};
    if (data.displayName !== undefined) updateData.displayName = data.displayName;
    if (data.bio !== undefined) updateData.bio = data.bio;

    await prisma.tutor.update({
        where: { userId },
        data: updateData,
    });

    // Return the full refreshed profile so the frontend needs no extra call
    return getTutorProfile(userId);
}
