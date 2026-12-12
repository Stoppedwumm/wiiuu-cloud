import "dotenv/config";
import { initializeApp, applicationDefault } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
initializeApp({
  credential: applicationDefault(),
  projectId: process.env.GOOGLE_CLOUD_PROJECT,
});
const uid = process.argv[2];
if (!uid) throw new Error("Usage: node scripts/admin.mjs FIREBASE_UID");
const auth = getAuth(),
  u = await auth.getUser(uid);
await auth.setCustomUserClaims(uid, { ...u.customClaims, admin: true });
console.log(
  `Administrator granted to ${uid}. Sign out and sign in to refresh the token.`,
);
