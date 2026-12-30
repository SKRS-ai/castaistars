/* =====================================================================
   CAST AI STARS — member platform client (Supabase Auth + registry)
   ---------------------------------------------------------------------
   Powers accounts.html (sign in / register) and member.html (member
   console: profile, tier, roster, add-a-character). Requires, in order:
     1. the supabase-js v2 browser bundle (window.supabase)
     2. assets/cas-config.js (window.CAS_CONFIG)
   Data model: solomon-kin-platform supabase/migrations 0001–0012.
   Access is enforced by row-level security in the database; this file
   only presents what the signed-in member's own records allow.
   ===================================================================== */
(function () {
  "use strict";

  var cfg = window.CAS_CONFIG || {};
  var keyMissing =
    !cfg.SUPABASE_ANON_KEY || cfg.SUPABASE_ANON_KEY.indexOf("__PASTE") === 0;
  var libMissing = typeof window.supabase === "undefined";
  var client = null;

  if (!keyMissing && !libMissing) {
    client = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
    });
  }

  function isConfigured() {
    return !!client;
  }

  function configProblem() {
    if (libMissing) return "The sign-in library could not be loaded. Check your connection and reload this page.";
    if (keyMissing) return "The member platform is not connected yet: the project sign-in key has not been added to this site. Everything else on Cast AI Stars is unaffected — please check back shortly.";
    return null;
  }

  /* ---------- error wording: plain language, no raw codes ---------- */
  function friendlyError(err) {
    if (!err) return "Something went wrong. Please try again.";
    var msg = (err.message || String(err)).toString();
    var low = msg.toLowerCase();
    if (low.indexOf("invalid login credentials") !== -1) return "That email and password do not match an account. Check both and try again — or register below if you are new.";
    if (low.indexOf("email not confirmed") !== -1) return "Your account is created but not confirmed yet. Open the confirmation email we sent and follow its link, then sign in.";
    if (low.indexOf("already registered") !== -1 || low.indexOf("already been registered") !== -1) return "An account with this email already exists. Sign in above instead.";
    if (low.indexOf("password should be at least") !== -1) return "Your password is too short. Use at least 8 characters.";
    if (low.indexOf("rate limit") !== -1 || low.indexOf("too many") !== -1) return "Too many attempts in a short window. Wait a minute, then try again.";
    if (low.indexOf("provider is not enabled") !== -1 || low.indexOf("unsupported provider") !== -1) return "That social sign-in is not switched on for this platform yet. Use your email and password below.";
    if (low.indexOf("failed to fetch") !== -1 || low.indexOf("network") !== -1) return "The platform could not be reached. Check your connection and try again.";
    if (low.indexOf("row-level security") !== -1 || low.indexOf("violates row-level") !== -1) return "Your account records are still being provisioned. Sign out and back in; if this persists, contact support.";
    if (low.indexOf("duplicate key") !== -1 || low.indexOf("already exists") !== -1) return "A record with that name already exists in the registry. Adjust the character name slightly and resubmit.";
    return msg;
  }

  /* ---------- auth ---------- */
  function memberUrl() {
    return window.location.origin + window.location.pathname.replace(/[^/]*$/, "") + "member.html";
  }
  function accountsUrl() {
    return window.location.origin + window.location.pathname.replace(/[^/]*$/, "") + "accounts.html";
  }

  function getSession() {
    if (!client) return Promise.resolve(null);
    return client.auth.getSession().then(function (r) { return r.data.session; });
  }
  function getUser() {
    return getSession().then(function (s) { return s ? s.user : null; });
  }
  function signIn(email, password) {
    return client.auth.signInWithPassword({ email: email, password: password });
  }
  function signUp(displayName, email, password, tierIntent) {
    return client.auth.signUp({
      email: email,
      password: password,
      options: {
        data: { display_name: displayName, tier_intent: tierIntent || cfg.DEFAULT_TIER },
        emailRedirectTo: memberUrl()
      }
    });
  }
  function signInWithProvider(provider) {
    return client.auth.signInWithOAuth({
      provider: provider,
      options: { redirectTo: memberUrl() }
    });
  }
  function resetPassword(email) {
    return client.auth.resetPasswordForEmail(email, { redirectTo: accountsUrl() });
  }
  function signOut() {
    if (!client) return Promise.resolve();
    return client.auth.signOut();
  }
  function onAuthChange(cb) {
    if (client) client.auth.onAuthStateChange(function (_evt, session) { cb(session); });
  }

  /* ---------- member records (profiles + parents + tier) ---------- */
  /* The 0009 trigger creates the unified customer + account link at
     sign-up. The per-site profile and the Parent of Record row are
     provisioned here on first sign-in (RLS: profiles_insert 0004,
     parents_self_insert 0012). Both are idempotent. */
  function ensureProfile(user, displayName) {
    return client
      .from("profiles")
      .select("id, display_name, contact_email, customer_id")
      .eq("id", user.id)
      .maybeSingle()
      .then(function (res) {
        if (res.error) throw res.error;
        if (res.data) return res.data;
        return client.rpc("current_customer_id").then(function (cid) {
          var row = {
            id: user.id,
            platform: "cast_ai_stars",
            site: "cast_ai_stars",
            role: "character_creator",
            display_name: displayName || user.user_metadata.display_name || "",
            contact_email: user.email,
            customer_id: cid.data || null
          };
          return client.from("profiles").insert(row).select().single().then(function (ins) {
            if (ins.error) throw ins.error;
            return ins.data;
          });
        });
      });
  }

  function ensureParent(user, displayName) {
    return client
      .from("parents")
      .select("id, display_name, is_sample, allowance_addons")
      .eq("member_id", user.id)
      .maybeSingle()
      .then(function (res) {
        if (res.error) throw res.error;
        if (res.data) return res.data;
        var row = { member_id: user.id, display_name: displayName || user.user_metadata.display_name || "Member" };
        return client.from("parents").insert(row).select().single().then(function (ins) {
          if (ins.error) throw ins.error;
          return ins.data;
        });
      });
  }

  /* Tier comes from the member's own subscription mirror (written by
     checkout / desk grant); no active subscription = Incubator (free). */
  function resolveTier(userId) {
    return client
      .from("subscriptions")
      .select("tier, status, current_period_end, created_at")
      .eq("member_id", userId)
      .in("status", ["active", "trialing"])
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle()
      .then(function (res) {
        if (res.error) throw res.error;
        var tier = res.data ? res.data.tier : cfg.DEFAULT_TIER;
        if (!cfg.TIERS[tier]) tier = cfg.DEFAULT_TIER;
        return { tier: tier, subscription: res.data || null };
      });
  }

  function listCharacters(parentId) {
    return client
      .from("characters")
      .select("id, name, slug, vssn, status, tier, origin_species, series_project, logline, portrait_path, public_profile, created_at")
      .eq("parent_id", parentId)
      .order("created_at", { ascending: true })
      .then(function (res) {
        if (res.error) throw res.error;
        return res.data || [];
      });
  }

  /* Works (migration 0013): the member's certified bodies of work,
     owned by the same Parent of Record as their characters. */
  function listWorks(parentId) {
    return client
      .from("works")
      .select("id, title, format, runtime_minutes, logline, synopsis, poster_path, trailer_url, status, registry_no, created_at")
      .eq("parent_id", parentId)
      .order("created_at", { ascending: true })
      .then(function (res) {
        if (res.error) throw res.error;
        return res.data || [];
      });
  }

  function tierInfo(tierKey) {
    return cfg.TIERS[tierKey] || cfg.TIERS[cfg.DEFAULT_TIER];
  }
  /* Effective limit = tier allowance + purchased add-on slots
     (mirrors lib/catalog.ts effectiveCharacterLimit). null = unlimited. */
  function effectiveLimit(tierKey, allowanceAddons) {
    var t = tierInfo(tierKey);
    if (t.limit === null) return null;
    return t.limit + Math.max(0, allowanceAddons || 0);
  }

  /* Work allowance for a tier (mirrors lib/catalog.ts
     CAS_TIER_WORK_LIMITS / workLimitForTier). Works have no add-on
     slots. null = unlimited. */
  function effectiveWorkLimit(tierKey) {
    var limits = cfg.WORK_LIMITS || {};
    var v = limits[tierKey];
    return v === undefined ? null : v;
  }

  function workFormatLabel(format) {
    var labels = cfg.WORK_FORMATS || {};
    return labels[format] || "Work";
  }

  /* Full context for the member console. A brand-new member gets a
     blank profile: profile + parent rows exist, roster is []. */
  function getMemberContext() {
    return getUser().then(function (user) {
      if (!user) return null;
      var name = user.user_metadata.display_name || "";
      return ensureProfile(user, name).then(function (profile) {
        return ensureParent(user, profile.display_name || name).then(function (parent) {
          return resolveTier(user.id).then(function (t) {
            return listCharacters(parent.id).then(function (characters) {
              return listWorks(parent.id).then(function (works) {
                return {
                  user: user,
                  profile: profile,
                  parent: parent,
                  tier: t.tier,
                  tierInfo: tierInfo(t.tier),
                  subscription: t.subscription,
                  characters: characters,
                  limit: effectiveLimit(t.tier, parent.allowance_addons),
                  works: works,
                  workLimit: effectiveWorkLimit(t.tier)
                };
              });
            });
          });
        });
      });
    });
  }

  function updateDisplayName(ctx, newName) {
    var jobs = [
      client.from("profiles").update({ display_name: newName }).eq("id", ctx.user.id),
      client.from("parents").update({ display_name: newName }).eq("id", ctx.parent.id)
    ];
    return Promise.all(jobs).then(function (results) {
      for (var i = 0; i < results.length; i++) if (results[i].error) throw results[i].error;
      ctx.profile.display_name = newName;
      ctx.parent.display_name = newName;
      return ctx;
    });
  }

  /* ---------- characters ---------- */
  function slugify(name) {
    return name
      .toLowerCase()
      .replace(/&/g, " and ")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "character";
  }

  function uniqueSlug(base) {
    var candidate = base, n = 1;
    function check() {
      return client.from("characters").select("id").eq("slug", candidate).maybeSingle()
        .then(function (res) {
          if (res.data) { n += 1; candidate = base + "-" + n; return check(); }
          return candidate;
        });
    }
    return check();
  }

  function portraitUrl(character) {
    if (!character) return "castaistars.png";
    var p = character.portrait_path;
    if (p) {
      if (/^https?:\/\//.test(p)) return p;
      if (p.indexOf("/") !== -1) {
        /* Storage object path inside the portraits bucket. */
        var pub = client.storage.from(cfg.STORAGE_BUCKET).getPublicUrl(p);
        return pub.data.publicUrl;
      }
      return p; /* site-relative asset */
    }
    /* Founding-registry characters carry their portrait as a site asset. */
    return character.slug ? character.slug + "-certified.jpg" : "castaistars.png";
  }

  /* Portrait upload → Supabase Storage (bucket from migration 0012).
     Resolves { path } on success, { path: null, error } when storage is
     unavailable so the registration still completes and the portrait
     step is honestly flagged, per the build brief. */
  function uploadPortrait(userId, slug, file) {
    var ext = (file.name.split(".").pop() || "jpg").toLowerCase().replace(/[^a-z0-9]/g, "");
    var path = userId + "/" + slug + "-" + Date.now() + "." + ext;
    return client.storage.from(cfg.STORAGE_BUCKET).upload(path, file, {
      cacheControl: "3600", upsert: false, contentType: file.type || undefined
    }).then(function (res) {
      if (res.error) return { path: null, error: res.error };
      return { path: path, error: null };
    }).catch(function (e) { return { path: null, error: e }; });
  }

  /* Add-a-character: enforces the tier allowance first (migration
     0007/0008 rules — at the limit the flow OFFERS the upgrade / add-on
     path and never silently rejects or drops the registration), then
     reserves the next vSSN (migration 0012, from VSSN-2026-00455),
     uploads the portrait, and writes the character as a draft under
     the member's own parent record. */
  function addCharacter(ctx, data) {
    var count = ctx.characters.length;
    if (ctx.limit !== null && count >= ctx.limit) {
      return Promise.resolve({ ok: false, reason: "limit", limit: ctx.limit, count: count });
    }
    return uniqueSlug(slugify(data.name)).then(function (slug) {
      var uploadStep = data.portraitFile
        ? uploadPortrait(ctx.user.id, slug, data.portraitFile)
        : Promise.resolve({ path: null, error: null, skipped: true });
      return uploadStep.then(function (up) {
        return client.rpc("reserve_next_vssn").then(function (rpc) {
          if (rpc.error) throw rpc.error;
          var row = {
            parent_id: ctx.parent.id,
            name: data.name,
            slug: slug,
            vssn: rpc.data,
            status: "draft",
            tier: ctx.tier,
            origin_species: data.originSpecies || null,
            series_project: data.seriesProject || null,
            logline: data.description || null,
            portrait_path: up.path || null,
            public_profile: false
          };
          return client.from("characters").insert(row).select().single().then(function (ins) {
            if (ins.error) throw ins.error;
            return { ok: true, character: ins.data, portraitUploaded: !!up.path, portraitError: up.error || null };
          });
        });
      });
    });
  }

  /* ---------- works ---------- */
  function posterUrl(work) {
    if (!work) return "castaistars.png";
    var p = work.poster_path;
    if (p) {
      if (/^https?:\/\//.test(p)) return p;
      if (p.indexOf("/") !== -1) {
        /* Storage object path inside the work-posters bucket. */
        var pub = client.storage.from(cfg.POSTER_BUCKET).getPublicUrl(p);
        return pub.data.publicUrl;
      }
      return p; /* site-relative asset */
    }
    return "castaistars.png";
  }

  /* Poster upload → Supabase Storage (bucket from migration 0013).
     Same honest-fallback contract as uploadPortrait: resolves
     { path } on success, { path: null, error } when storage is
     unavailable so the registration still completes and the poster
     step is flagged. */
  function uploadPoster(userId, titleSlug, file) {
    var ext = (file.name.split(".").pop() || "jpg").toLowerCase().replace(/[^a-z0-9]/g, "");
    var path = userId + "/" + titleSlug + "-" + Date.now() + "." + ext;
    return client.storage.from(cfg.POSTER_BUCKET).upload(path, file, {
      cacheControl: "3600", upsert: false, contentType: file.type || undefined
    }).then(function (res) {
      if (res.error) return { path: null, error: res.error };
      return { path: path, error: null };
    }).catch(function (e) { return { path: null, error: e }; });
  }

  /* Add-a-work: mirrors addCharacter, kept deliberately simpler —
     works carry no slug (the public page is work.html?w=<WSSN>) and
     no per-title add-on exists, so at the tier's work allowance the
     flow offers the upgrade path only. Enforces the allowance first,
     reserves the next WSSN (migration 0013, from WSSN-YYYY-00001),
     uploads the poster, and writes the work as a draft under the
     member's own parent record; the reserved number publishes when
     the desk certifies the work. */
  function addWork(ctx, data) {
    var count = (ctx.works || []).length;
    if (ctx.workLimit !== null && ctx.workLimit !== undefined && count >= ctx.workLimit) {
      return Promise.resolve({ ok: false, reason: "limit", limit: ctx.workLimit, count: count });
    }
    var uploadStep = data.posterFile
      ? uploadPoster(ctx.user.id, slugify(data.title), data.posterFile)
      : Promise.resolve({ path: null, error: null, skipped: true });
    return uploadStep.then(function (up) {
      return client.rpc("reserve_next_wssn").then(function (rpc) {
        if (rpc.error) throw rpc.error;
        var runtime = parseInt(data.runtimeMinutes, 10);
        var row = {
          parent_id: ctx.parent.id,
          title: data.title,
          format: data.format || "other",
          runtime_minutes: isNaN(runtime) || runtime <= 0 ? null : runtime,
          logline: data.logline || null,
          synopsis: data.synopsis || null,
          trailer_url: data.trailerUrl || null,
          poster_path: up.path || null,
          status: "draft",
          registry_no: rpc.data
        };
        return client.from("works").insert(row).select().single().then(function (ins) {
          if (ins.error) throw ins.error;
          return { ok: true, work: ins.data, posterUploaded: !!up.path, posterError: up.error || null };
        });
      });
    });
  }

  window.CAS = {
    isConfigured: isConfigured,
    configProblem: configProblem,
    friendlyError: friendlyError,
    getSession: getSession,
    getUser: getUser,
    signIn: signIn,
    signUp: signUp,
    signInWithProvider: signInWithProvider,
    resetPassword: resetPassword,
    signOut: signOut,
    onAuthChange: onAuthChange,
    getMemberContext: getMemberContext,
    updateDisplayName: updateDisplayName,
    portraitUrl: portraitUrl,
    addCharacter: addCharacter,
    posterUrl: posterUrl,
    addWork: addWork,
    workFormatLabel: workFormatLabel,
    effectiveWorkLimit: effectiveWorkLimit,
    tierInfo: tierInfo,
    config: cfg
  };
})();
