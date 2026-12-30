/* =====================================================================
   CAST AI STARS — member platform client (Supabase Auth + registry)
   ---------------------------------------------------------------------
   Powers accounts.html (sign in / register) and member.html (member
   console: profile, tier, roster, add-a-character). Requires, in order:
     1. the supabase-js v2 browser bundle (window.supabase)
     2. assets/cas-config.js (window.CAS_CONFIG)
   Data model: solomon-kin-platform supabase/migrations 0001–0014
   (0013 adds Works; 0014 adds the Audience layer — account kinds,
   follows, comments, hype — whose helpers sit at the foot of this
   file and activate when that migration is applied).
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
    /* Audience layer (migration 0014): the RPCs raise in plain
       language already; pass their wording through untouched. */
    if (low.indexOf("hypes") !== -1 || low.indexOf("hyped") !== -1) return msg;
    if (low.indexOf("flag") !== -1 || low.indexOf("moderate") !== -1 || low.indexOf("owns this content") !== -1) return msg;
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
  function signUp(displayName, email, password, tierIntent, accountKind) {
    var kind = accountKind === "audience" ? "audience" : "creator";
    return client.auth.signUp({
      email: email,
      password: password,
      options: {
        data: { display_name: displayName, tier_intent: tierIntent || cfg.DEFAULT_TIER, account_kind: kind },
        emailRedirectTo: "https://castaistars.com/email-confirmed.html"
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
  /* Account kind (migration 0014): 'creator' or 'audience', chosen
     at registration and carried in the auth user metadata until the
     profile row records it. Until migration 0014 is applied the
     profiles table has no account_kind column, so the read below
     falls back to the pre-0014 column set and every account reads
     as 'creator' — exactly the migration's own default. */
  function metadataKind(user) {
    var k = user && user.user_metadata && user.user_metadata.account_kind;
    return k === "audience" ? "audience" : "creator";
  }

  function getAccountKind() {
    return getUser().then(function (user) {
      if (!user) return null;
      return client
        .from("profiles")
        .select("account_kind")
        .eq("id", user.id)
        .maybeSingle()
        .then(function (res) {
          if (res.error || !res.data) return metadataKind(user);
          return res.data.account_kind === "audience" ? "audience" : "creator";
        })
        .catch(function () { return metadataKind(user); });
    });
  }

  function setAccountKind(kind) {
    var k = kind === "audience" ? "audience" : "creator";
    return getUser().then(function (user) {
      if (!user) throw new Error("You are not signed in.");
      return client
        .from("profiles")
        .update({ account_kind: k })
        .eq("id", user.id)
        .then(function (res) {
          if (res.error) throw res.error;
          return k;
        });
    });
  }

  function ensureProfile(user, displayName) {
    var baseCols = "id, display_name, contact_email, customer_id";
    function readProfile(withKind) {
      return client
        .from("profiles")
        .select(withKind ? baseCols + ", account_kind" : baseCols)
        .eq("id", user.id)
        .maybeSingle();
    }
    return readProfile(true).then(function (res) {
      if (res.error) return readProfile(false); /* pre-0014 database */
      return res;
    }).then(function (res) {
        if (res.error) throw res.error;
        if (res.data) {
          var profile = res.data;
          if (profile.account_kind === undefined) profile.account_kind = "creator";
          /* The registration choice rides in the auth metadata until
             the profile records it; sync once, then the row rules. */
          var want = user.user_metadata && user.user_metadata.account_kind;
          if ((want === "audience" || want === "creator") && profile.account_kind !== want) {
            return client.from("profiles").update({ account_kind: want }).eq("id", user.id)
              .then(function (upd) {
                if (!upd.error) profile.account_kind = want;
                return profile;
              });
          }
          return profile;
        }
        return client.rpc("current_customer_id").then(function (cid) {
          var row = {
            id: user.id,
            platform: "cast_ai_stars",
            site: "cast_ai_stars",
            role: "character_creator",
            display_name: displayName || user.user_metadata.display_name || "",
            contact_email: user.email,
            customer_id: cid.data || null,
            account_kind: metadataKind(user)
          };
          return client.from("profiles").insert(row).select().single().then(function (ins) {
            if (ins.error) {
              /* Pre-0014 database: the kind column is not there yet —
                 insert without it; the account reads as 'creator',
                 the migration's default, until 0014 lands. */
              delete row.account_kind;
              return client.from("profiles").insert(row).select().single().then(function (ins2) {
                if (ins2.error) throw ins2.error;
                ins2.data.account_kind = "creator";
                return ins2.data;
              });
            }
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

  /* Media kind (migration 0015): a work is 'video' or 'audio'. The
     works row carries media_kind once 0015 is applied; until then —
     and for any row whose value is absent — the kind derives from
     the format: music_release is audio, everything else is video.
     Every works read below normalizes its rows through this helper,
     so callers can always trust work.media_kind. */
  function workMediaKind(w) {
    if (!w) return "video";
    if (w.media_kind === "audio" || w.media_kind === "video") return w.media_kind;
    return w.format === "music_release" ? "audio" : "video";
  }
  function normalizeWork(w) {
    if (w) w.media_kind = workMediaKind(w);
    return w;
  }
  /* Works selects run with media_kind first (post-0015) and fall
     back to the base column list when the database rejects the
     unknown column (pre-migration) — the rows are normalized
     either way. */
  function worksQuery(cols, withKind) {
    return client.from("works").select(withKind ? cols + ", media_kind" : cols);
  }

  /* Works (migration 0013): the member's certified bodies of work,
     owned by the same Parent of Record as their characters. */
  function listWorks(parentId) {
    var cols = "id, title, format, runtime_minutes, logline, synopsis, poster_path, trailer_url, status, registry_no, created_at";
    function run(withKind) {
      return worksQuery(cols, withKind)
        .eq("parent_id", parentId)
        .order("created_at", { ascending: true });
    }
    return run(true).then(function (res) {
      if (res.error) return run(false);
      return res;
    }).then(function (res) {
      if (res.error) throw res.error;
      return (res.data || []).map(normalizeWork);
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
     blank profile: profile + parent rows exist, roster is [].
     AUDIENCE accounts (migration 0014) take the other branch: no
     Parent of Record is ever provisioned for them — their context
     carries no parent, no roster, no works, and the console renders
     the audience view (follows, comments, hype) instead. */
  function getMemberContext() {
    return getUser().then(function (user) {
      if (!user) return null;
      var name = user.user_metadata.display_name || "";
      return ensureProfile(user, name).then(function (profile) {
        if (profile.account_kind === "audience") {
          return {
            user: user,
            profile: profile,
            accountKind: "audience",
            parent: null,
            tier: cfg.DEFAULT_TIER,
            tierInfo: tierInfo(cfg.DEFAULT_TIER),
            subscription: null,
            characters: [],
            limit: null,
            works: [],
            workLimit: null
          };
        }
        return ensureParent(user, profile.display_name || name).then(function (parent) {
          return resolveTier(user.id).then(function (t) {
            return listCharacters(parent.id).then(function (characters) {
              return listWorks(parent.id).then(function (works) {
                return {
                  user: user,
                  profile: profile,
                  accountKind: "creator",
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
        var format = data.format || "other";
        var row = {
          parent_id: ctx.parent.id,
          title: data.title,
          format: format,
          /* Media kind (migration 0015): the form's Audio/Video
             choice when given, else derived from the format —
             music_release is audio, everything else is video. */
          media_kind: data.mediaKind || (format === "music_release" ? "audio" : "video"),
          runtime_minutes: isNaN(runtime) || runtime <= 0 ? null : runtime,
          logline: data.logline || null,
          synopsis: data.synopsis || null,
          trailer_url: data.trailerUrl || null,
          poster_path: up.path || null,
          status: "draft",
          registry_no: rpc.data
        };
        return client.from("works").insert(row).select().single().then(function (ins) {
          if (ins.error && /media_kind/.test((ins.error.message || "") + " " + (ins.error.details || ""))) {
            /* Pre-0015 database: the column does not exist yet. The
               format carries the kind (music_release = audio), so
               the registration completes without the column. */
            var retry = {};
            Object.keys(row).forEach(function (k) { if (k !== "media_kind") retry[k] = row[k]; });
            return client.from("works").insert(retry).select().single();
          }
          return ins;
        }).then(function (ins) {
          if (ins.error) throw ins.error;
          return { ok: true, work: normalizeWork(ins.data), posterUploaded: !!up.path, posterError: up.error || null };
        });
      });
    });
  }

  /* =====================================================================
     AUDIENCE LAYER (migration 0014_audience_layer.sql, plan v3 §6)
     ---------------------------------------------------------------------
     The second seat: free-forever audience accounts that follow,
     comment, and hype. Creators use the same helpers to read their
     moderation feed. ACTIVATION: every helper here talks to the
     follows / comments / hypes tables, the count views, and the
     cast_hype / flag_comment / moderate_comment RPCs — all created
     by migration 0014. Until that migration is applied, those calls
     fail with a schema-cache error and the UI says so plainly (the
     engagement block shows its "opening with the registry update"
     note) instead of pretending the features work.
     Targets are the registry's own rows: callers may pass a uuid
     directly, a character slug, or a work's WSSN — resolution to the
     row id happens here, once.
     ===================================================================== */
  var AUD = cfg.AUDIENCE || { HYPE_WEEKLY_CAP: 10, COMMENT_MAX: 2000 };
  var UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  function isMissingBackend(err) {
    if (!err) return false;
    var msg = ((err.message || "") + " " + (err.code || "")).toLowerCase();
    return msg.indexOf("schema cache") !== -1 || msg.indexOf("42p01") !== -1 ||
           msg.indexOf("pgrst202") !== -1 || msg.indexOf("pgrst205") !== -1;
  }

  function resolveTargetId(targetType, ref) {
    if (!ref) return Promise.resolve(null);
    ref = String(ref);
    if (UUID_RE.test(ref)) return Promise.resolve(ref);
    if (targetType === "character") {
      return client.from("characters").select("id").eq("slug", ref).maybeSingle()
        .then(function (r) { return r.data ? r.data.id : null; });
    }
    if (targetType === "work") {
      return client.from("works").select("id").eq("registry_no", ref.toUpperCase()).maybeSingle()
        .then(function (r) { return r.data ? r.data.id : null; });
    }
    return Promise.resolve(null); /* parents are addressed by uuid only */
  }

  /* Display labels + page links for a set of {target_type, target_id}
     rows — shared by the watchlist, my-comments, and the moderation
     feed. Records the caller cannot read fall back to a plain label. */
  function labelTargets(rows) {
    var want = { character: [], work: [], parent: [] };
    rows.forEach(function (r) { if (want[r.target_type]) want[r.target_type].push(r.target_id); });
    function fetch(table, cols, type) {
      if (!want[type].length) return Promise.resolve({});
      return client.from(table).select(cols).in("id", want[type]).then(function (res) {
        var map = {};
        ((res && res.data) || []).forEach(function (row) { map[row.id] = row; });
        return map;
      }).catch(function () { return {}; });
    }
    return Promise.all([
      fetch("characters", "id, name, slug", "character"),
      fetch("works", "id, title, registry_no", "work"),
      fetch("parents", "id, display_name", "parent")
    ]).then(function (maps) {
      var out = {};
      rows.forEach(function (r) {
        var key = r.target_type + ":" + r.target_id, label = null, href = null;
        if (r.target_type === "character" && maps[0][r.target_id]) {
          label = maps[0][r.target_id].name;
          href = "character-" + maps[0][r.target_id].slug + ".html";
        } else if (r.target_type === "work" && maps[1][r.target_id]) {
          label = maps[1][r.target_id].title;
          href = maps[1][r.target_id].registry_no ? "work.html?w=" + maps[1][r.target_id].registry_no : null;
        } else if (r.target_type === "parent" && maps[2][r.target_id]) {
          label = maps[2][r.target_id].display_name;
          href = "backlot.html";
        }
        out[key] = {
          label: label || (r.target_type === "character" ? "A Character" : r.target_type === "work" ? "A Work" : "A Studio"),
          href: href
        };
      });
      return out;
    });
  }

  /* ---------- follows ---------- */
  function viewCount(view, targetType, targetId, col) {
    return client.from(view).select(col)
      .eq("target_type", targetType).eq("target_id", targetId).maybeSingle()
      .then(function (r) {
        if (r.error) throw r.error;
        return r.data ? (r.data[col] || 0) : 0;
      });
  }
  function followCount(targetType, targetId) { return viewCount("follow_counts", targetType, targetId, "followers"); }
  function hypeCount(targetType, targetId) { return viewCount("hype_counts", targetType, targetId, "hypes"); }

  function isFollowing(targetType, targetId) {
    return getUser().then(function (user) {
      if (!user) return false;
      return client.from("follows").select("id")
        .eq("follower_profile_id", user.id)
        .eq("target_type", targetType).eq("target_id", targetId).maybeSingle()
        .then(function (r) { return !!r.data; });
    });
  }

  function toggleFollow(targetType, targetRef) {
    return resolveTargetId(targetType, targetRef).then(function (targetId) {
      if (!targetId) throw new Error("That record is not on the public registry yet, so it cannot be followed.");
      return getUser().then(function (user) {
        if (!user) return { ok: false, reason: "signin" };
        return isFollowing(targetType, targetId).then(function (following) {
          var op = following
            ? client.from("follows").delete()
                .eq("follower_profile_id", user.id).eq("target_type", targetType).eq("target_id", targetId)
            : client.from("follows").insert({
                follower_profile_id: user.id, target_type: targetType, target_id: targetId
              });
          return op.then(function (res) {
            if (res.error) throw res.error;
            return followCount(targetType, targetId).then(function (count) {
              return { ok: true, following: !following, count: count, targetId: targetId };
            });
          });
        });
      });
    });
  }

  /* The member's watchlist: everything they follow, newest first,
     each with its registry label and page link. */
  function listMyFollows() {
    return getUser().then(function (user) {
      if (!user) return [];
      return client.from("follows")
        .select("id, target_type, target_id, created_at")
        .eq("follower_profile_id", user.id)
        .order("created_at", { ascending: false })
        .then(function (res) {
          if (res.error) throw res.error;
          var rows = res.data || [];
          return labelTargets(rows).then(function (labels) {
            return rows.map(function (r) {
              var l = labels[r.target_type + ":" + r.target_id];
              return {
                id: r.id, target_type: r.target_type, target_id: r.target_id,
                label: l.label, href: l.href, created_at: r.created_at
              };
            });
          });
        });
    });
  }

  /* ---------- comments ---------- */
  /* The public thread reads comment_feed (migration 0014): visible
     comments with author display names. The base table is read only
     for the author's own list and the owner's moderation feed. */
  function listComments(targetType, targetRef, limit) {
    return resolveTargetId(targetType, targetRef).then(function (targetId) {
      if (!targetId) return [];
      return client.from("comment_feed")
        .select("id, body, created_at, author_profile_id, author_name")
        .eq("target_type", targetType).eq("target_id", targetId)
        .order("created_at", { ascending: true })
        .limit(limit || 100)
        .then(function (res) {
          if (res.error) throw res.error;
          return res.data || [];
        });
    });
  }

  function postComment(targetType, targetRef, body) {
    body = (body || "").trim();
    if (!body) return Promise.reject(new Error("Write the comment first — an empty comment cannot be posted."));
    if (body.length > AUD.COMMENT_MAX) {
      return Promise.reject(new Error("That comment runs " + body.length + " characters — the limit is " + AUD.COMMENT_MAX + ". Trim it and post again."));
    }
    return resolveTargetId(targetType, targetRef).then(function (targetId) {
      if (!targetId) throw new Error("That record is not on the public registry yet, so it cannot take comments.");
      return getUser().then(function (user) {
        if (!user) throw new Error("Sign in to comment — audience accounts are free, forever.");
        return client.from("comments").insert({
          author_profile_id: user.id, target_type: targetType, target_id: targetId, body: body
        }).select().single().then(function (res) {
          if (res.error) throw res.error;
          return res.data;
        });
      });
    });
  }

  function flagComment(commentId) {
    return client.rpc("flag_comment", { p_comment_id: commentId }).then(function (res) {
      if (res.error) throw res.error;
      return res.data;
    });
  }

  function moderateComment(commentId, status) {
    return client.rpc("moderate_comment", { p_comment_id: commentId, p_status: status }).then(function (res) {
      if (res.error) throw res.error;
      return res.data;
    });
  }

  /* The author takes their own comment down outright (RLS:
     comments_delete). Owner moderation is status-based instead —
     see listCommentsOnMyContent + moderateComment. */
  function deleteComment(commentId) {
    return client.from("comments").delete().eq("id", commentId).then(function (res) {
      if (res.error) throw res.error;
      return true;
    });
  }

  function listMyComments() {
    return getUser().then(function (user) {
      if (!user) return [];
      return client.from("comments")
        .select("id, target_type, target_id, body, status, created_at")
        .eq("author_profile_id", user.id)
        .order("created_at", { ascending: false })
        .limit(50)
        .then(function (res) {
          if (res.error) throw res.error;
          var rows = res.data || [];
          return labelTargets(rows).then(function (labels) {
            return rows.map(function (r) {
              var l = labels[r.target_type + ":" + r.target_id];
              return {
                id: r.id, target_type: r.target_type, target_id: r.target_id,
                body: r.body, status: r.status, created_at: r.created_at,
                targetLabel: l.label, targetHref: l.href
              };
            });
          });
        });
    });
  }

  /* The creator moderation feed: recent comments on MY characters
     and works — visible, flagged, and removed alike, newest first.
     Author names come from profiles; rows the directory rules hide
     fall back to "Member" (the comment itself is fully readable —
     the owner's read policy covers the target). */
  function listCommentsOnMyContent() {
    return getUser().then(function (user) {
      if (!user) return [];
      return client.from("parents").select("id").eq("member_id", user.id).maybeSingle()
        .then(function (pres) {
          if (pres.error) throw pres.error;
          if (!pres.data) return [];
          var parentId = pres.data.id;
          return Promise.all([
            client.from("characters").select("id").eq("parent_id", parentId),
            client.from("works").select("id").eq("parent_id", parentId)
          ]).then(function (lists) {
            var charIds = ((lists[0].data) || []).map(function (c) { return c.id; });
            var workIds = ((lists[1].data) || []).map(function (w) { return w.id; });
            var jobs = [];
            if (charIds.length) jobs.push(client.from("comments")
              .select("id, target_type, target_id, body, status, created_at, author_profile_id")
              .eq("target_type", "character").in("target_id", charIds)
              .order("created_at", { ascending: false }).limit(50));
            if (workIds.length) jobs.push(client.from("comments")
              .select("id, target_type, target_id, body, status, created_at, author_profile_id")
              .eq("target_type", "work").in("target_id", workIds)
              .order("created_at", { ascending: false }).limit(50));
            if (!jobs.length) return [];
            return Promise.all(jobs).then(function (results) {
              var rows = [];
              results.forEach(function (r) { if (!r.error && r.data) rows = rows.concat(r.data); });
              rows.sort(function (a, b) { return a.created_at < b.created_at ? 1 : -1; });
              rows = rows.slice(0, 50);
              var authorIds = [];
              rows.forEach(function (r) { if (authorIds.indexOf(r.author_profile_id) === -1) authorIds.push(r.author_profile_id); });
              var namesJob = authorIds.length
                ? client.from("profiles").select("id, display_name").in("id", authorIds)
                    .then(function (r) { return (r && r.data) || []; }).catch(function () { return []; })
                : Promise.resolve([]);
              return namesJob.then(function (profs) {
                var names = {};
                profs.forEach(function (p) { names[p.id] = p.display_name; });
                return labelTargets(rows).then(function (labels) {
                  return rows.map(function (r) {
                    var l = labels[r.target_type + ":" + r.target_id];
                    return {
                      id: r.id, target_type: r.target_type, target_id: r.target_id,
                      body: r.body, status: r.status, created_at: r.created_at,
                      author_profile_id: r.author_profile_id,
                      authorName: names[r.author_profile_id] || "Member",
                      targetLabel: l.label, targetHref: l.href
                    };
                  });
                });
              });
            });
          });
        });
    });
  }

  /* ---------- hype ---------- */
  function castHype(targetType, targetRef) {
    return resolveTargetId(targetType, targetRef).then(function (targetId) {
      if (!targetId) throw new Error("That record is not on the public registry yet, so it cannot be hyped.");
      return client.rpc("cast_hype", { p_target_type: targetType, p_target_id: targetId })
        .then(function (res) {
          if (res.error) throw res.error;
          return { total: res.data, targetId: targetId };
        });
    });
  }

  /* Monday of the current week, UTC — the same week_start the
     cast_hype() RPC computes with date_trunc('week', now()). */
  function currentWeekStart() {
    var d = new Date();
    var sinceMonday = (d.getUTCDay() + 6) % 7;
    var mon = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - sinceMonday));
    return mon.toISOString().slice(0, 10);
  }

  function myHypesThisWeek() {
    return getUser().then(function (user) {
      var cap = AUD.HYPE_WEEKLY_CAP;
      if (!user) return { used: 0, cap: cap, remaining: cap, targets: [] };
      return client.from("hypes")
        .select("id, target_type, target_id, week_start")
        .eq("user_profile_id", user.id).eq("week_start", currentWeekStart())
        .then(function (res) {
          if (res.error) throw res.error;
          var rows = res.data || [];
          return {
            used: rows.length, cap: cap,
            remaining: Math.max(0, cap - rows.length),
            targets: rows.map(function (r) { return r.target_type + ":" + r.target_id; })
          };
        });
    });
  }

  /* ---------- public works (the Works browse page) ---------- */
  /* Certified works are public-read under the 0013 policy, so the
     Works browse page (works.html) reads the same table work.html
     reads — certified records only, newest first. */
  function listPublicWorks(limit) {
    var cols = "id, title, format, runtime_minutes, logline, poster_path, trailer_url, status, registry_no, created_at, parent_id, parents:parent_id ( display_name )";
    function run(withKind) {
      return worksQuery(cols, withKind)
        .eq("status", "certified")
        .not("registry_no", "is", null)
        .order("created_at", { ascending: false })
        .limit(limit || 60);
    }
    return run(true).then(function (res) {
      if (res.error) return run(false);
      return res;
    }).then(function (res) {
      if (res.error) throw res.error;
      return (res.data || []).map(normalizeWork);
    });
  }

  /* ---------- public parents (the Parents directory) ---------- */
  /* parents.html reads the public_parents view (0014 addendum):
     the parents base table is public-readable, but it carries no
     slug, tier, or counts — the view derives exactly those. Until
     the view is live this rejects, and parents.html falls back to
     the one public parent record the site already shows. */
  function listPublicParents() {
    return client.from("public_parents")
      .select("id, display_name, slug, tier, character_count, work_count, is_sample, created_at")
      .then(function (res) {
        if (res.error) throw res.error;
        return res.data || [];
      });
  }

  /* ---------- star heat (migration 0016) ----------
     The popularity gauge: a show-business marquee meter, not a
     number. Heat comes from the character_heat view — a baseline
     seed (sample roster only) plus the character's hype from the
     last 30 days — and this layer turns points into a FILL and a
     BAND with a saturating curve (early hype moves the needle
     visibly; the red takes a crowd). The band is the meaning:
     Cold, Warming Up, Heating Up, Hot, Red Hot. No raw count is
     ever rendered anywhere — heatGaugeHTML and the strips show
     bulbs, a fill, and the band label only. */
  var HEAT_CSS_ID = "cas-heat-css";
  var HEAT_BULB_COLORS = [
    "#38bdf8", "#7dd3fc", "#bae6fd", "#fef08a", "#fde047", "#facc15",
    "#fbbf24", "#fb923c", "#f97316", "#ef4444", "#dc2626", "#ff2d2d"
  ];

  function injectHeatCss() {
    if (document.getElementById(HEAT_CSS_ID)) return;
    var css = [
      ".cas-heat{font-family:'Inter',sans-serif;color:#fff;max-width:540px;}",
      ".cas-heat-bulbs{display:flex;gap:5px;margin-bottom:9px;}",
      ".cas-heat-bulb{flex:1 1 0;height:9px;border-radius:9999px;background:rgba(255,255,255,0.07);border:1px solid rgba(255,255,255,0.08);}",
      ".cas-heat-bulb.lit{background:var(--cas-heat-bulb-c);border-color:transparent;box-shadow:0 0 7px var(--cas-heat-bulb-c);}",
      ".cas-heat-track{position:relative;height:12px;border-radius:9999px;overflow:hidden;background:rgba(255,255,255,0.05);border:1px solid rgba(255,255,255,0.09);}",
      ".cas-heat-grad{position:absolute;top:0;right:0;bottom:0;left:0;background:linear-gradient(90deg,#38bdf8 0%,#7dd3fc 18%,#fde047 42%,#fb923c 68%,#ef4444 88%,#ff2d2d 100%);opacity:0.22;}",
      ".cas-heat-fillwrap{position:absolute;top:0;bottom:0;left:0;width:0;overflow:hidden;transition:width 1.2s cubic-bezier(.22,.8,.3,1);}",
      ".cas-heat-fill{position:absolute;top:0;bottom:0;left:0;background:linear-gradient(90deg,#38bdf8 0%,#7dd3fc 18%,#fde047 42%,#fb923c 68%,#ef4444 88%,#ff2d2d 100%);}",
      ".cas-heat-shimmer{position:absolute;top:0;right:0;bottom:0;left:0;background:linear-gradient(115deg,transparent 30%,rgba(255,255,255,0.35) 50%,transparent 70%);background-size:220% 100%;animation:cas-heat-shimmer 5.5s ease-in-out infinite;}",
      "@keyframes cas-heat-shimmer{0%{background-position:120% 0;}55%{background-position:-40% 0;}100%{background-position:-40% 0;}}",
      ".cas-heat-meta{display:flex;justify-content:space-between;align-items:baseline;margin-top:8px;}",
      ".cas-heat-word{font-size:10px;font-weight:900;letter-spacing:0.45em;text-transform:uppercase;color:#9ca3af;}",
      ".cas-heat-band{font-size:13px;font-weight:900;letter-spacing:0.22em;text-transform:uppercase;}",
      ".cas-heat--cold .cas-heat-band{color:#7dd3fc;}",
      ".cas-heat--warming .cas-heat-band{color:#fde047;}",
      ".cas-heat--heating .cas-heat-band{color:#fb923c;}",
      ".cas-heat--hot .cas-heat-band{color:#f87171;}",
      ".cas-heat--redhot .cas-heat-band{color:#ff2d2d;text-shadow:0 0 12px rgba(255,45,45,0.65);}",
      ".cas-heat--redhot .cas-heat-bulb.lit{animation:cas-heat-pulse 1.7s ease-in-out infinite;}",
      "@keyframes cas-heat-pulse{0%,100%{box-shadow:0 0 5px var(--cas-heat-bulb-c);}50%{box-shadow:0 0 14px var(--cas-heat-bulb-c);}}",
      ".cas-heat--strip{max-width:none;}",
      ".cas-heat--strip .cas-heat-track{height:6px;}",
      ".cas-heat--strip .cas-heat-meta{margin-top:5px;}",
      ".cas-heat--strip .cas-heat-word{font-size:8px;letter-spacing:0.35em;}",
      ".cas-heat--strip .cas-heat-band{font-size:10px;letter-spacing:0.18em;}",
      "@media (prefers-reduced-motion: reduce){.cas-heat-fillwrap{transition:none;}.cas-heat-shimmer{animation:none;}.cas-heat--redhot .cas-heat-bulb.lit{animation:none;}}"
    ].join("\n");
    var st = document.createElement("style");
    st.id = HEAT_CSS_ID;
    st.textContent = css;
    document.head.appendChild(st);
  }

  /* The heat rows: one per registered character. Until migration
     0016 is applied the view does not exist and this resolves [] —
     every gauge then reads Cold, the honest state of a registry
     with no heat recorded yet. */
  function listCharacterHeat() {
    if (!client) return Promise.resolve([]);
    return client.from("character_heat")
      .select("vssn, slug, heat_points")
      .then(function (res) {
        if (res.error) return [];
        return res.data || [];
      })
      .catch(function () { return []; });
  }

  function heatBandForFill(fill) {
    if (fill >= 85) return { band: "Red Hot", key: "redhot" };
    if (fill >= 65) return { band: "Hot", key: "hot" };
    if (fill >= 40) return { band: "Heating Up", key: "heating" };
    if (fill >= 10) return { band: "Warming Up", key: "warming" };
    return { band: "Cold", key: "cold" };
  }

  /* Points -> { fill, band, key }. The curve saturates: the first
     lights move the needle fast, the red zone takes real momentum.
     Points themselves are never shown; fill and band are the UI. */
  function heatFor(points) {
    var p = Math.max(0, Number(points) || 0);
    var fill = Math.round(100 * (1 - Math.exp(-p / 28)));
    var b = heatBandForFill(fill);
    return { fill: fill, band: b.band, key: b.key };
  }

  function heatBulbsHtml(fill) {
    var lit = Math.round(fill / 100 * HEAT_BULB_COLORS.length);
    var out = "";
    for (var i = 0; i < HEAT_BULB_COLORS.length; i++) {
      out += '<span class="cas-heat-bulb' + (i < lit ? " lit" : "") +
        '" style="--cas-heat-bulb-c:' + HEAT_BULB_COLORS[i] + '"></span>';
    }
    return out;
  }

  function heatGaugeHtmlForFill(fill, compact) {
    var b = heatBandForFill(fill);
    var track =
      '<div class="cas-heat-track"><div class="cas-heat-grad"></div>' +
      '<div class="cas-heat-fillwrap" data-heat-fill="' + fill + '">' +
      '<div class="cas-heat-fill"><div class="cas-heat-shimmer"></div></div>' +
      "</div></div>";
    var meta =
      '<div class="cas-heat-meta"><span class="cas-heat-word">Heat</span>' +
      '<span class="cas-heat-band">' + b.band + "</span></div>";
    if (compact) {
      return '<div class="cas-heat cas-heat--strip cas-heat--' + b.key +
        '" role="img" aria-label="Star heat: ' + b.band + '">' + track + meta + "</div>";
    }
    return '<div class="cas-heat cas-heat--' + b.key +
      '" role="img" aria-label="Star heat: ' + b.band + '">' +
      '<div class="cas-heat-bulbs">' + heatBulbsHtml(fill) + "</div>" +
      track + meta + "</div>";
  }

  function heatGaugeHTML(points) {
    injectHeatCss();
    return heatGaugeHtmlForFill(heatFor(points).fill, false);
  }

  /* Grow every rendered gauge in scope from 0 to its fill. The
     bright gradient layer is first pinned to the track's pixel
     width, so the spectrum stays geographically true (red only
     ever appears at the hot end) while the clip window widens. */
  function animateHeatGauges(scope) {
    var wraps = (scope || document).querySelectorAll(".cas-heat-fillwrap");
    Array.prototype.forEach.call(wraps, function (wrap) {
      var fill = Number(wrap.getAttribute("data-heat-fill")) || 0;
      var track = wrap.parentNode;
      var inner = wrap.firstChild;
      if (track && inner) inner.style.width = track.clientWidth + "px";
      var target = fill + "%";
      if (window.requestAnimationFrame) {
        window.requestAnimationFrame(function () {
          window.setTimeout(function () { wrap.style.width = target; }, 30);
        });
      } else {
        wrap.style.width = target;
      }
    });
  }

  function heatPointsByVssn(rows) {
    var map = {};
    (rows || []).forEach(function (r) {
      if (r && r.vssn) map[r.vssn] = Number(r.heat_points) || 0;
    });
    return map;
  }

  /* Full marquee gauges into every [data-heat-vssn] mount in scope.
     A character with no heat row reads Cold at zero — the honest
     state of a star nobody has lit yet. */
  function renderHeatGauges(scopeEl, heatRows) {
    injectHeatCss();
    var scope = scopeEl || document;
    var map = heatPointsByVssn(heatRows);
    var mounts = scope.querySelectorAll("[data-heat-vssn]:not(.cas-heat-strip-mount)");
    Array.prototype.forEach.call(mounts, function (el) {
      var vssn = el.getAttribute("data-heat-vssn");
      var points = Object.prototype.hasOwnProperty.call(map, vssn) ? map[vssn] : 0;
      el.innerHTML = heatGaugeHtmlForFill(heatFor(points).fill, false);
    });
    animateHeatGauges(scope);
  }

  /* The Backlot's compact form: fill bar + band, no bulbs. Mounts
     are the .cas-heat-strip-mount elements inside the cards, each
     carrying its character's data-heat-vssn. */
  function renderHeatStrips(scopeEl, heatRows) {
    injectHeatCss();
    var scope = scopeEl || document;
    var map = heatPointsByVssn(heatRows);
    var mounts = scope.querySelectorAll(".cas-heat-strip-mount[data-heat-vssn]");
    Array.prototype.forEach.call(mounts, function (el) {
      var vssn = el.getAttribute("data-heat-vssn");
      var points = Object.prototype.hasOwnProperty.call(map, vssn) ? map[vssn] : 0;
      el.innerHTML = heatGaugeHtmlForFill(heatFor(points).fill, true);
    });
    animateHeatGauges(scope);
  }

  /* A parent's Roster Heat: the gauge of the roster's AVERAGE
     fill — one star in the red does not make a hot roster, and a
     deep bench of warm stars out-glows a single flame. Banded by
     the same cutoffs as a single star's fill. */
  function renderRosterHeat(mountEl, heatRows, vssns) {
    if (!mountEl) return;
    injectHeatCss();
    var map = heatPointsByVssn(heatRows);
    var list = (vssns && vssns.length) ? vssns : Object.keys(map);
    if (!list.length) return;
    var total = 0;
    list.forEach(function (v) { total += heatFor(map[v] || 0).fill; });
    var avg = Math.round(total / list.length);
    mountEl.innerHTML = heatGaugeHtmlForFill(avg, false);
    animateHeatGauges(mountEl);
  }

  /* ---------- the engagement block (follow / hype / comments) ------
     renderEngagement(targetType, targetRef, mountEl, opts?)
     Mounts the audience block for one character or work: follow
     button + follower count, hype button + hype count, and the
     comment thread with its posting form. Signed-out visitors see
     the counts and the thread, and a plain invitation to join free
     as Audience. Owner moderation lives in the member console, not
     here; authors can take down their own comments from here.
     Until migration 0014 is applied, the block renders its opening
     note and nothing else — it never fakes a working feature. */
  var ENGAGE_CSS_ID = "cas-engage-css";
  function injectEngageCss() {
    if (document.getElementById(ENGAGE_CSS_ID)) return;
    var css = [
      ".cas-eng{border:1px solid rgba(255,255,255,0.1);background:#0a0a0a;padding:2.4rem;font-family:'Inter',sans-serif;color:#fff;}",
      ".cas-eng h5{font-size:10px;font-weight:900;text-transform:uppercase;letter-spacing:0.4em;color:#00e5ff;margin:0 0 1rem;}",
      ".cas-eng .cas-eng-sub{font-size:9px;font-weight:900;text-transform:uppercase;letter-spacing:0.3em;color:#6b7280;margin-bottom:0.4rem;}",
      ".cas-eng-row{display:flex;flex-wrap:wrap;gap:1rem;align-items:stretch;margin-bottom:1.6rem;}",
      ".cas-eng-stat{border:1px solid rgba(0,229,255,0.28);background:#050505;padding:1rem 1.3rem;min-width:150px;}",
      ".cas-eng-stat .n{font-size:1.7rem;font-weight:900;line-height:1;color:#fff;}",
      ".cas-eng-stat .l{font-size:8.5px;font-weight:900;text-transform:uppercase;letter-spacing:0.28em;color:#00e5ff;margin-top:0.45rem;}",
      ".cas-eng-btn{display:inline-block;background:#fff;color:#000;font-size:10px;font-weight:900;text-transform:uppercase;letter-spacing:0.25em;padding:14px 26px;border:none;cursor:pointer;transition:0.3s;text-decoration:none;}",
      ".cas-eng-btn:hover{background:#00e5ff;}",
      ".cas-eng-btn.line{background:transparent;border:1px solid rgba(255,255,255,0.25);color:#fff;}",
      ".cas-eng-btn.line:hover{border-color:#00e5ff;color:#00e5ff;background:transparent;}",
      ".cas-eng-btn:disabled{opacity:0.45;cursor:not-allowed;}",
      ".cas-eng-note{font-size:12px;font-weight:300;line-height:1.9;color:#9ca3af;}",
      ".cas-eng-err{display:none;border:1.5px solid #ff5470;background:rgba(255,84,112,0.07);color:#ffb3c0;padding:0.9rem 1.1rem;font-size:10.5px;font-weight:700;text-transform:uppercase;letter-spacing:0.1em;line-height:1.8;margin-bottom:1.2rem;}",
      ".cas-eng-ok{display:none;border:1.5px solid #00e5ff;background:rgba(0,229,255,0.06);color:#d9fbff;padding:0.9rem 1.1rem;font-size:10.5px;font-weight:700;text-transform:uppercase;letter-spacing:0.1em;line-height:1.8;margin-bottom:1.2rem;}",
      ".cas-eng-comment{border-top:1px solid #1c1c1c;padding:1.1rem 0;}",
      ".cas-eng-comment .who{font-size:10px;font-weight:900;text-transform:uppercase;letter-spacing:0.22em;color:#fff;}",
      ".cas-eng-comment .when{font-size:9px;font-weight:700;text-transform:uppercase;letter-spacing:0.22em;color:#6b7280;margin-left:0.7rem;}",
      ".cas-eng-comment .body{font-size:13px;font-weight:300;line-height:1.85;color:#d1d5db;margin-top:0.45rem;white-space:pre-wrap;word-break:break-word;}",
      ".cas-eng-comment .acts{margin-top:0.55rem;display:flex;gap:1.2rem;}",
      ".cas-eng-comment .acts button{background:none;border:none;color:#6b7280;font-size:9px;font-weight:900;text-transform:uppercase;letter-spacing:0.22em;cursor:pointer;padding:0;}",
      ".cas-eng-comment .acts button:hover{color:#00e5ff;}",
      ".cas-eng textarea{width:100%;background:#050505;border:1px solid rgba(255,255,255,0.28);color:#fff;padding:1rem 1.1rem;font-weight:300;font-size:13px;line-height:1.8;min-height:96px;resize:vertical;outline:none;font-family:'Inter',sans-serif;margin-bottom:0.6rem;}",
      ".cas-eng textarea:focus{border-color:#00e5ff;}",
      ".cas-eng .cas-eng-count{font-size:9px;font-weight:700;text-transform:uppercase;letter-spacing:0.22em;color:#6b7280;text-align:right;margin-bottom:1rem;}",
      "@media (max-width:860px){.cas-eng{padding:1.5rem 1.2rem;}}"
    ].join("\n");
    var style = document.createElement("style");
    style.id = ENGAGE_CSS_ID;
    style.textContent = css;
    document.head.appendChild(style);
  }

  function escHtml(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  function renderEngagement(targetType, targetRef, mountEl, opts) {
    if (!mountEl) return Promise.resolve(false);
    opts = opts || {};
    injectEngageCss();
    var accountsHref = "accounts.html";
    function openingNote(msg) {
      mountEl.innerHTML =
        '<div class="cas-eng"><h5>The Audience</h5>' +
        '<p class="cas-eng-note">' + escHtml(msg) + "</p></div>";
    }
    if (!client) {
      openingNote(configProblem() || "The audience features could not be loaded. Reload this page to try again.");
      return Promise.resolve(false);
    }

    mountEl.innerHTML =
      '<div class="cas-eng"><h5>' + escHtml(opts.title || "The Audience — Follow · Hype · Comment") + "</h5>" +
      '<p class="cas-eng-note">Reading the registry…</p></div>';

    return resolveTargetId(targetType, targetRef).then(function (targetId) {
      if (!targetId) {
        openingNote("This record is not on the public registry yet. Follows, hype, and comments open here the moment its certification publishes.");
        return false;
      }
      var state = {
        targetId: targetId, user: null, following: false,
        followers: 0, hypes: 0, remaining: AUD.HYPE_WEEKLY_CAP, hyped: false
      };
      return Promise.all([
        followCount(targetType, targetId),
        hypeCount(targetType, targetId),
        listComments(targetType, targetId),
        getUser()
      ]).then(function (vals) {
        state.followers = vals[0];
        state.hypes = vals[1];
        var comments = vals[2];
        state.user = vals[3];
        var jobs = [];
        if (state.user) {
          jobs.push(isFollowing(targetType, targetId).then(function (f) { state.following = f; }));
          jobs.push(myHypesThisWeek().then(function (h) {
            state.remaining = h.remaining;
            state.hyped = h.targets.indexOf(targetType + ":" + targetId) !== -1;
          }));
        }
        return Promise.all(jobs).then(function () {
          draw(comments);
          return true;
        });
      }).catch(function (err) {
        if (isMissingBackend(err)) {
          openingNote("The audience floor opens with the next registry update — follows, hype, and comments take their places here, under the seal, the moment it lands. Join free as Audience today and your account is ready when the doors open.");
        } else {
          openingNote("The audience features could not be reached just now. Reload this page to try again.");
        }
        return false;
      });

      function draw(comments) {
        var signedIn = !!state.user;
        var html = '<div class="cas-eng"><h5>' + escHtml(opts.title || "The Audience — Follow · Hype · Comment") + "</h5>";
        html += '<div class="cas-eng-err" data-role="err"></div><div class="cas-eng-ok" data-role="ok"></div>';
        html += '<div class="cas-eng-row">' +
          '<div class="cas-eng-stat"><div class="n" data-role="followers">' + state.followers + '</div><div class="l">Followers</div></div>' +
          '<div class="cas-eng-stat"><div class="n" data-role="hypes">' + state.hypes + '</div><div class="l">Hype — All Time</div></div>' +
          '<div style="display:flex;flex-direction:column;gap:0.6rem;justify-content:center;">' +
            '<button type="button" class="cas-eng-btn" data-role="followBtn">' + (state.following ? "Following — Unfollow" : "Follow") + "</button>" +
            '<button type="button" class="cas-eng-btn line" data-role="hypeBtn">' +
              (state.hyped ? "Hyped This Week ✓" : "Hype This " + (targetType === "work" ? "Work" : "Character")) + "</button>" +
          "</div></div>";
        html += '<p class="cas-eng-note" data-role="hypeNote">' + hypeNoteText() + "</p>";
        if (!signedIn) {
          html += '<p class="cas-eng-note" style="margin-top:0.8rem;">Following, hype, and comments are for account holders — and the audience seat is free, forever. ' +
            '<a href="' + accountsHref + '" style="color:#00e5ff;">Join as Audience</a> or <a href="' + accountsHref + '" style="color:#00e5ff;">sign in</a>.</p>';
        }
        html += '<div data-role="thread" style="margin-top:1.4rem;">' + threadHtml(comments) + "</div>";
        if (signedIn) {
          html += '<form data-role="form" style="margin-top:1.2rem;">' +
            '<p class="cas-eng-sub">Add Your Voice</p>' +
            '<textarea data-role="body" maxlength="' + AUD.COMMENT_MAX + '" placeholder="Say it plainly — your name rides with your words."></textarea>' +
            '<div class="cas-eng-count"><span data-role="chars">0</span> / ' + AUD.COMMENT_MAX + "</div>" +
            '<button type="submit" class="cas-eng-btn">Post Comment</button></form>';
        }
        html += "</div>";
        mountEl.innerHTML = html;
        wire(comments);
      }

      function hypeNoteText() {
        if (!state.user) return "Hype is free support: every member holds " + AUD.HYPE_WEEKLY_CAP + " hypes a week, one per " + (targetType === "work" ? "work" : "character") + ".";
        if (state.hyped) return "You hyped this one this week. " + state.remaining + " of your " + AUD.HYPE_WEEKLY_CAP + " weekly hypes remain.";
        return "You hold " + state.remaining + " of " + AUD.HYPE_WEEKLY_CAP + " hypes this week — they refresh on Monday.";
      }

      function threadHtml(comments) {
        if (!comments.length) {
          return '<p class="cas-eng-sub">The Floor Is Open</p><p class="cas-eng-note">No comments yet — the first voice on this record is still to come.</p>';
        }
        var out = '<p class="cas-eng-sub">From The Floor — ' + comments.length + " Comment" + (comments.length === 1 ? "" : "s") + "</p>";
        comments.forEach(function (c) {
          out += commentHtml(c);
        });
        return out;
      }

      function commentHtml(c) {
        var when = (c.created_at || "").slice(0, 10);
        var mine = state.user && c.author_profile_id === state.user.id;
        var acts = "";
        if (state.user && !mine) acts += '<button type="button" data-act="flag" data-id="' + c.id + '">Flag</button>';
        if (mine) acts += '<button type="button" data-act="remove" data-id="' + c.id + '">Remove Mine</button>';
        return '<div class="cas-eng-comment" data-comment="' + c.id + '">' +
          '<span class="who">' + escHtml(c.author_name || "Member") + "</span>" +
          (when ? '<span class="when">' + escHtml(when) + "</span>" : "") +
          '<p class="body">' + escHtml(c.body) + "</p>" +
          (acts ? '<div class="acts">' + acts + "</div>" : "") + "</div>";
      }

      function wire(comments) {
        var errBox = mountEl.querySelector('[data-role="err"]');
        var okBox = mountEl.querySelector('[data-role="ok"]');
        function fail(e) { errBox.textContent = friendlyError(e); errBox.style.display = "block"; okBox.style.display = "none"; }
        function ok(msg) { okBox.textContent = msg; okBox.style.display = "block"; errBox.style.display = "none"; }
        var followBtn = mountEl.querySelector('[data-role="followBtn"]');
        var hypeBtn = mountEl.querySelector('[data-role="hypeBtn"]');

        followBtn.addEventListener("click", function () {
          if (!state.user) { fail(new Error("Sign in to follow — audience accounts are free, forever.")); return; }
          followBtn.disabled = true;
          toggleFollow(targetType, state.targetId).then(function (res) {
            followBtn.disabled = false;
            if (!res.ok) { fail(new Error("Sign in to follow — audience accounts are free, forever.")); return; }
            state.following = res.following;
            state.followers = res.count;
            mountEl.querySelector('[data-role="followers"]').textContent = state.followers;
            followBtn.textContent = state.following ? "Following — Unfollow" : "Follow";
            ok(state.following ? "Followed — this one rides on your watchlist." : "Unfollowed.");
          }).catch(function (e) { followBtn.disabled = false; fail(e); });
        });

        hypeBtn.addEventListener("click", function () {
          if (!state.user) { fail(new Error("Sign in to hype — audience accounts are free, forever.")); return; }
          if (state.hyped) { fail(new Error("You have already hyped this one this week.")); return; }
          hypeBtn.disabled = true;
          castHype(targetType, state.targetId).then(function (res) {
            hypeBtn.disabled = false;
            state.hypes = res.total;
            state.hyped = true;
            state.remaining = Math.max(0, state.remaining - 1);
            mountEl.querySelector('[data-role="hypes"]').textContent = state.hypes;
            hypeBtn.textContent = "Hyped This Week ✓";
            mountEl.querySelector('[data-role="hypeNote"]').textContent = hypeNoteText();
            ok("Hyped. The count above is the registry's own.");
          }).catch(function (e) { hypeBtn.disabled = false; fail(e); });
        });

        var thread = mountEl.querySelector('[data-role="thread"]');
        thread.addEventListener("click", function (e) {
          var btn = e.target.closest ? e.target.closest("button[data-act]") : null;
          if (!btn) return;
          var id = btn.getAttribute("data-id"), act = btn.getAttribute("data-act");
          btn.disabled = true;
          if (act === "flag") {
            flagComment(id).then(function () {
              var node = thread.querySelector('[data-comment="' + id + '"]');
              if (node) node.remove();
              ok("Flagged. The comment leaves public view until its creator rules on it.");
            }).catch(function (err) { btn.disabled = false; fail(err); });
          } else if (act === "remove") {
            deleteComment(id).then(function () {
              var node = thread.querySelector('[data-comment="' + id + '"]');
              if (node) node.remove();
              ok("Your comment is removed.");
            }).catch(function (err) { btn.disabled = false; fail(err); });
          }
        });

        var form = mountEl.querySelector('[data-role="form"]');
        if (form) {
          var bodyEl = form.querySelector('[data-role="body"]');
          var charsEl = form.querySelector('[data-role="chars"]');
          bodyEl.addEventListener("input", function () { charsEl.textContent = bodyEl.value.length; });
          form.addEventListener("submit", function (e) {
            e.preventDefault();
            var btn = form.querySelector('button[type="submit"]');
            btn.disabled = true; btn.textContent = "Posting…";
            postComment(targetType, state.targetId, bodyEl.value).then(function (row) {
              btn.disabled = false; btn.textContent = "Post Comment";
              comments.push({
                id: row.id, body: row.body, created_at: row.created_at,
                author_profile_id: row.author_profile_id,
                author_name: (state.user.user_metadata && state.user.user_metadata.display_name) || "Member"
              });
              thread.innerHTML = threadHtml(comments);
              bodyEl.value = ""; charsEl.textContent = "0";
              ok("Posted — your comment stands on this record.");
            }).catch(function (err) {
              btn.disabled = false; btn.textContent = "Post Comment";
              fail(err);
            });
          });
        }
      }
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
    /* Audience layer (migration 0014) */
    getAccountKind: getAccountKind,
    setAccountKind: setAccountKind,
    toggleFollow: toggleFollow,
    isFollowing: isFollowing,
    followCount: followCount,
    listMyFollows: listMyFollows,
    listComments: listComments,
    postComment: postComment,
    flagComment: flagComment,
    moderateComment: moderateComment,
    deleteComment: deleteComment,
    listMyComments: listMyComments,
    listCommentsOnMyContent: listCommentsOnMyContent,
    castHype: castHype,
    hypeCount: hypeCount,
    myHypesThisWeek: myHypesThisWeek,
    listPublicWorks: listPublicWorks,
    listPublicParents: listPublicParents,
    /* Star heat (migration 0016) */
    listCharacterHeat: listCharacterHeat,
    heatFor: heatFor,
    heatGaugeHTML: heatGaugeHTML,
    renderHeatGauges: renderHeatGauges,
    renderHeatStrips: renderHeatStrips,
    renderRosterHeat: renderRosterHeat,
    renderEngagement: renderEngagement,
    workFormatLabel: workFormatLabel,
    workMediaKind: workMediaKind,
    effectiveWorkLimit: effectiveWorkLimit,
    tierInfo: tierInfo,
    config: cfg
  };
})();
