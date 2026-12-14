// Your Supabase project. Both values are meant to be public (they are safe in the app).
// Security comes from the database rules in supabase/setup.sql + your shared key.
export const SUPABASE_URL = 'https://wokwhejwpkkbavzlxtsz.supabase.co';
export const SUPABASE_KEY = 'sb_publishable_KmljNtFp0OJZdYdzin9khw_fPhURzBq';

// Free plan storage (used for the little "storage used" bar).
export const STORAGE_LIMIT_BYTES = 1024 * 1024 * 1024;

// Size limits (keep it light).
export const MAX_VIDEO_BYTES = 15 * 1024 * 1024;
export const MAX_GIF_BYTES = 8 * 1024 * 1024;
export const MAX_FILE_IMAGE_BYTES = 20 * 1024 * 1024; // before compression
export const MAX_VOICE_SECONDS = 120;
