import { applicationDefault, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
initializeApp({
  credential: applicationDefault(),
  projectId: process.env.GOOGLE_CLOUD_PROJECT,
});
export const auth = getAuth();
export async function identity(token) {
  if (!token)
    throw Object.assign(new Error("Sign in to continue"), { status: 401 });
  try {
    const claims = await auth.verifyIdToken(token, true);
    if (!claims.email_verified) throw new Error("Verify your email first");
    return claims;
  } catch {
    throw Object.assign(new Error("A verified Firebase account is required"), {
      status: 401,
    });
  }
}
export async function authenticate(req, res, next) {
  try {
    req.user = await identity(
      req.headers.authorization?.replace(/^Bearer /, ""),
    );
    next();
  } catch (e) {
    next(e);
  }
}
export function admin(req, res, next) {
  if (req.user.admin !== true)
    return res.status(403).json({ error: "Administrator access required" });
  next();
}
