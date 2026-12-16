import { createClient } from "@supabase/supabase-js";
import { configured, withTimeout } from "../lib/supabase";

// The guest page has its own Supabase client and its own storage key: a guest's session never touches the staff session
// kept by lib/supabase.ts, even on a shared tablet. A guest is an ordinary auth user with no membership, so the server
// refuses every staff function to them.
export const guest = configured
  ? createClient(import.meta.env.VITE_SUPABASE_URL, import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY, {
      global: { fetch: withTimeout },
      auth: { storageKey: "takar-guest", persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
    })
  : null;
