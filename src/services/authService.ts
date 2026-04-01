import { prisma } from "./prisma.js";
import { hashPassword, verifyPassword } from "../shared/utils/password.js";
import { createSession } from "./sessionService.js";
import { exchangeCodeForTokens, verifyGoogleIdToken } from "./googleOAuth.js";
import { findOrCreateUserFromGoogle } from "./userService.js";

export async function loginWithPassword(emailRaw: string | undefined, passwordRaw: string | undefined) {
    const email = typeof emailRaw === "string" ? emailRaw.trim().toLowerCase() : "";
    const password = typeof passwordRaw === "string" ? passwordRaw : "";

    if (!email || !password) {
        return { status: 400, message: "email and password are required" };
    }

    const user = await prisma.user.findUnique({
        where: { email },
        select: { userId: true, passwordHash: true, fullName: true, role: true },
    });

    if (!user || user.role === "learner") {
        return { status: 403, message: "Tutor or admin account required" };
    }

    if (!user.passwordHash) {
        return { status: 401, message: "This account uses Google Sign-In. Please log in with Google." };
    }

    const passwordValid = await verifyPassword(password, user.passwordHash);
    if (!passwordValid) {
        return { status: 401, message: "Invalid credentials" };
    }

    const tokens = await createSession(user.userId, user.role);

    return {
        status: 200,
        data: {
            user: {
                id: user.userId,
                email,
                fullName: user.fullName,
                role: user.role,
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

export async function processGoogleCodeExchange(code: string) {
    const { profile } = await exchangeCodeForTokens(code);
    const user = await findOrCreateUserFromGoogle(profile);
    const tokens = await createSession(user.userId, user.role);

    return { profile, user, tokens };
}

export async function processGoogleIdToken(idToken: string) {
    const profile = await verifyGoogleIdToken(idToken);
    const user = await findOrCreateUserFromGoogle(profile);
    const tokens = await createSession(user.userId, user.role);

    return { profile, user, tokens };
}

export async function setTutorPasswordWithToken(token: string, newPassword: string) {
    if (!token || !newPassword) {
        return { status: 400, message: "Token and new password are required" };
    }

    // Find tutor by reset token
    const tutor = await prisma.tutor.findFirst({
        where: { reset_token: token },
        select: { tutor_id: true, reset_token_expiry: true, email: true }
    });

    if (!tutor) {
        return { status: 400, message: "Invalid token" };
    }

    // Check expiry
    if (tutor.reset_token_expiry && tutor.reset_token_expiry < new Date()) {
        return { status: 400, message: "Token expired" };
    }

    // Hash the new password
    const hashedPassword = await hashPassword(newPassword);

    // Update the tutor profile
    await prisma.tutor.update({
        where: { tutor_id: tutor.tutor_id },
        data: {
            password_hash: hashedPassword,
            reset_token: null,
            reset_token_expiry: null
        }
    });

    // Also update the users table so the login system (which uses the users table) stays in sync
    await prisma.user.update({
        where: { email: tutor.email },
        data: {
            passwordHash: hashedPassword
        }
    });

    return { status: 200, message: "Password set successfully" };
}
