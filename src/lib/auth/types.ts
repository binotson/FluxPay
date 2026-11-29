/** Profile shape returned by /api/v1/me (mirrors ProfileDto on the server). */
export interface Profile {
  id: string;
  email: string | null;
  emailVerified: boolean;
  phoneNumber: string | null;
  displayName: string | null;
  photoUrl: string | null;
  role: "CUSTOMER" | "RESELLER" | "SUPPORT" | "ADMIN" | "SUPER_ADMIN";
  status: "ACTIVE" | "SUSPENDED" | "DELETION_REQUESTED" | "DELETED";
  referralCode: string;
  deletionRequestedAt: string | null;
  createdAt: string;
  preferences: {
    language: "en" | "ha";
    theme: "system" | "light" | "dark";
    voiceEnabled: boolean;
    voiceLanguage: "en" | "ha";
    speakResponses: boolean;
  };
}
