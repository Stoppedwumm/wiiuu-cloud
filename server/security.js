// Firebase popup auth loads its iframe helper through apis.google.com. Preserve
// popup opener communication while keeping the main application's CSP scoped.
export const securityOptions = {
  crossOriginOpenerPolicy: { policy: "same-origin-allow-popups" },
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "https://apis.google.com"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      connectSrc: [
        "'self'",
        "https://*.googleapis.com",
        "https://apis.google.com",
        "https://*.firebaseapp.com",
        "https://securetoken.googleapis.com",
        "wss:",
      ],
      frameSrc: ["https://*.firebaseapp.com"],
      imgSrc: ["'self'", "data:"],
      mediaSrc: ["'self'", "blob:"],
    },
  },
};
