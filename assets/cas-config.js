/* =====================================================================
   CAST AI STARS — member platform client configuration
   ---------------------------------------------------------------------
   Loaded by accounts.html and member.html before assets/cas-auth.js.

   SUPABASE_ANON_KEY is the project's ANON / publishable key. That key
   is designed to be public: it ships in every browser, and all data
   access behind it is governed by the platform's row-level security
   (supabase/migrations/0004 + 0009 + 0012 in solomon-kin-platform).
   NEVER put a service_role key in this file — service_role bypasses
   RLS and belongs only in server-side secrets.

   >>> ACTION REQUIRED BEFORE GO-LIVE: paste the anon key below. <<<
   Source: Supabase dashboard → project "solomon-kin-platform"
   (ref vdppesvpnhoqxfjniplf) → Project Settings → API → anon public.
   Until it is pasted in, the member pages detect the placeholder and
   show a clear "member platform not connected yet" notice instead of
   failing silently.
   ===================================================================== */
window.CAS_CONFIG = {
  SUPABASE_URL: "https://vdppesvpnhoqxfjniplf.supabase.co",
  SUPABASE_ANON_KEY: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InZkcHBlc3ZwbmhvcXhmam5pcGxmIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTg0MDYzODksImV4cCI6MjExMzk4MjM4OX0.Y991fJiBb8MqFxUVAiCTG-iS_AEkRZOoEG62BBVDKqU",

  /* Supabase Storage bucket for member portrait uploads
     (created by migration 0012_member_self_provisioning.sql). */
  STORAGE_BUCKET: "character-portraits",

  /* Supabase Storage bucket for member work-poster uploads
     (created by migration 0013_works_and_promotion.sql). */
  POSTER_BUCKET: "work-posters",

  /* Certified WORK allowances per tier — the second column of the
     three-column tier model (Characters / Works / Promotion), from
     the Dec 30, 2026 expansion plan §2, mirrored from
     solomon-kin-platform lib/catalog.ts (CAS_TIER_WORK_LIMITS) and
     enforced by migration 0013's works table. A work is one title at
     any length. null = unlimited. Works have no per-title add-on:
     at the limit, the path is the next tier. Keep all copies in step. */
  WORK_LIMITS: {
    free: 1,
    cas_genesis: 3,
    cas_titan: 10,
    cas_empire: null
  },

  /* Audience layer (migration 0014_audience_layer.sql, plan v3 §6).
     The second seat beside the creator: free-forever audience
     accounts that follow, comment, and hype. The numbers here mirror
     the database enforcement — the hype cap is enforced inside the
     cast_hype() RPC and the comment cap by a check constraint; these
     constants drive display and pre-submit validation only.
       HYPE_WEEKLY_CAP: hypes per member per week (plan §6C)
       COMMENT_MAX:     comment body cap, characters (plan §6B)   */
  AUDIENCE: {
    HYPE_WEEKLY_CAP: 10,
    COMMENT_MAX: 2000
  },

  /* Work formats (public.works.format enum, migration 0013) with
     their public labels. */
  WORK_FORMATS: {
    short: "Short Film",
    feature: "Feature Film",
    series: "Series",
    music_video: "Music Video",
    music_release: "Music Release",
    other: "Work"
  },

  /* Membership tiers — the public promise, mirrored from
     solomon-kin-platform/supabase/migrations/0007_character_limits.sql
     + 0008_character_overage.sql and lib/catalog.ts
     (CAS_TIER_CHARACTER_LIMITS / CAS_TIER_EXTRA_CHARACTER_PRICE_CENTS),
     as published on pricing.html. Keep all copies in step.
       limit:      characters included per parent account (null = unlimited)
       extraCents: one-time price per additional character (null = none
                   sold at this tier — Incubator upgrades instead,
                   Empire never charges)                        */
  TIERS: {
    free:        { label: "Incubator", priceMonthly: 0,   limit: 1,    extraCents: null },
    cas_genesis: { label: "Genesis",   priceMonthly: 49,  limit: 5,    extraCents: 1000 },
    cas_titan:   { label: "Titan",     priceMonthly: 149, limit: 20,   extraCents: 500  },
    cas_empire:  { label: "Empire",    priceMonthly: 499, limit: null, extraCents: null }
  },
  /* Every new account starts here (Neo's rule: blank profile, free tier). */
  DEFAULT_TIER: "free",
  /* Tier ladder for upgrade offers. */
  NEXT_TIER: { free: "cas_genesis", cas_genesis: "cas_titan", cas_titan: "cas_empire", cas_empire: null }
};
