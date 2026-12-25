/** Support website with the legal pages; the addresses can be changed on Vercel. */
export const SUPPORT_URL = "https://support-vertretung-kag.vercel.app";
export const IMPRESSUM_URL = process.env.NEXT_PUBLIC_IMPRESSUM_URL?.trim() || `${SUPPORT_URL}/impressum`;
export const PRIVACY_URL = process.env.NEXT_PUBLIC_DATENSCHUTZ_URL?.trim() || `${SUPPORT_URL}/datenschutz`;

/** The app is private: said where it introduces or passes itself on. */
export const UNOFFICIAL_NOTE = "Inoffiziell, kein Angebot der Schule.";
