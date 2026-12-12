import {
  GoogleAuthProvider,
  signInWithPopup,
  linkWithPopup,
} from "firebase/auth";

function provider() {
  const google = new GoogleAuthProvider();
  google.setCustomParameters({ prompt: "select_account" });
  return google;
}

// Called directly from a click handler, without an awaited request beforehand,
// so browsers retain the user activation needed to open the OAuth popup.
export function signInGoogle(auth) {
  return signInWithPopup(auth, provider());
}

export function linkGoogle(auth) {
  if (!auth.currentUser)
    throw new Error("Sign in before linking a Google account.");
  return linkWithPopup(auth.currentUser, provider());
}

export function authErrorMessage(error) {
  switch (error?.code) {
    case "auth/popup-closed-by-user":
    case "auth/cancelled-popup-request":
      return "";
    case "auth/popup-blocked":
      return "Your browser blocked Google sign-in. Allow pop-ups for this site and try again.";
    case "auth/operation-not-allowed":
      return "This sign-in method is disabled. Ask the administrator to enable it in Firebase Authentication.";
    case "auth/unauthorized-domain":
      return "This website is not authorized for sign-in. Ask the administrator to add its hostname to Firebase Authorized domains.";
    case "auth/account-exists-with-different-credential":
      return "Sign in with your existing method, then link Google under Settings.";
    case "auth/credential-already-in-use":
      return "This Google account belongs to another WiiUU account. Sign in to that account to use its saves.";
    case "auth/provider-already-linked":
      return "A Google account is already linked to this account.";
    case "auth/network-request-failed":
      return "Sign-in could not reach Firebase. Check your connection and try again.";
    default:
      return error?.message || "Sign-in failed. Please try again.";
  }
}
