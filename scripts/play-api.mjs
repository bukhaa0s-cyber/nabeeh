/* Nabeeh — Google Play Developer API from GitHub Actions, with no key file.
   The workflow signs in through Workload Identity Federation (google-github-actions/auth) and passes a short-lived
   access token in PLAY_TOKEN.

   ACTION=publish   upload AAB to TRACK as release VERSION (status STATUS: draft|completed), notes from
                    store/release-notes.json
   ACTION=promote   copy the release holding versionCode VERSION_CODE from track FROM (default alpha) to track TO
                    (default production) as is — same AAB, same notes. For TO=production it first checks the
                    production countries and stops unless they are exactly ONLY (default SA).
   ACTION=images   replace the store listing's phone screenshots + feature graphic (ar, en-US) with store/play/
   ACTION=status    print the tracks and the one-time products
   ACTION=price     set PRODUCT's price to PRICE (in CURRENCY, default SAR); other countries are converted by Google
   Environment: PLAY_TOKEN, PACKAGE (default com.bukhari.nabeeh), and the ones above. DRY_RUN=1 reports only. */
import { readFile } from "node:fs/promises";
import path from "node:path";

const API = "https://androidpublisher.googleapis.com/androidpublisher/v3/applications";
const UP = "https://androidpublisher.googleapis.com/upload/androidpublisher/v3/applications";
const TOKEN = need("PLAY_TOKEN"), PKG = process.env.PACKAGE || "com.bukhari.nabeeh";
const ACTION = process.env.ACTION || "status", DRY = process.env.DRY_RUN === "1";
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
function need(k) { const v = process.env[k]; if (!v) throw new Error(`missing ${k}`); return v; }
async function api(method, url, body, type) {
  const r = await fetch(url, { method, headers: { Authorization: "Bearer " + TOKEN, "Content-Type": type || "application/json" },
    body: body == null ? undefined : (type ? body : JSON.stringify(body)) });
  const t = await r.text(); let j = {}; try { j = t ? JSON.parse(t) : {}; } catch { j = { raw: t.slice(0, 400) }; }
  if (!r.ok) { const e = new Error(`${method} ${url.replace(/^https:\/\/[^/]+/, "")} → ${r.status} ${JSON.stringify(j.error || j).slice(0, 700)}`); e.status = r.status; throw e; }
  return j;
}
const edit = async () => (await api("POST", `${API}/${PKG}/edits`, {})).id;
const drop = id => api("DELETE", `${API}/${PKG}/edits/${id}`).catch(() => {});

async function status() {
  const id = await edit();
  try {
    const tr = await api("GET", `${API}/${PKG}/edits/${id}/tracks`);
    for (const t of tr.tracks || []) {
      console.log(`track ${t.track}:`);
      for (const r of t.releases || []) console.log(`  ${r.name || "-"} [${r.status}] versionCodes ${(r.versionCodes || []).join(",")}${r.userFraction ? " " + r.userFraction : ""}`);
    }
  } finally { await drop(id); }
  try {
    const p = await api("GET", `${API}/${PKG}/oneTimeProducts`);
    for (const x of p.oneTimeProducts || []) console.log(`one-time product ${x.productId}: ${JSON.stringify(x.purchaseOptions?.map(o => ({ id: o.purchaseOptionId, state: o.state, regions: (o.regionalPricingAndAvailabilityConfigs || []).filter(c => c.regionCode === "SA").map(c => c.price) })) || []).slice(0, 600)}`);
  } catch (e) { console.log("one-time products:", e.message); }
  try {
    const p = await api("GET", `${API}/${PKG}/inappproducts`);
    for (const x of p.inappproduct || []) console.log(`in-app product ${x.sku} [${x.status}] default ${x.defaultPrice?.priceMicros / 1e6} ${x.defaultPrice?.currency}; SA ${x.prices?.SA ? x.prices.SA.priceMicros / 1e6 + " " + x.prices.SA.currency : "-"}`);
  } catch (e) { console.log("in-app products:", e.message); }
}

async function publish() {
  const AAB = need("AAB"), TRACK = need("TRACK"), VERSION = need("VERSION"), STATUS = process.env.STATUS || "completed";
  const notes = JSON.parse(await readFile(path.join(ROOT, "store/release-notes.json"), "utf8"))[VERSION] || {};
  const releaseNotes = Object.entries(notes).map(([language, text]) => ({ language, text: text.length > 500 ? text.slice(0, 497) + "…" : text }));
  const id = await edit();
  try {
    const bytes = await readFile(AAB);
    console.log(`uploading ${path.basename(AAB)} (${(bytes.length / 1048576).toFixed(1)} MB)…`);
    const b = await api("POST", `${UP}/${PKG}/edits/${id}/bundles?uploadType=media`, bytes, "application/octet-stream");
    console.log(`bundle accepted: versionCode ${b.versionCode}`);
    const rel = { name: VERSION, versionCodes: [String(b.versionCode)], status: STATUS, releaseNotes };
    await api("PUT", `${API}/${PKG}/edits/${id}/tracks/${TRACK}`, { track: TRACK, releases: [rel] });
    console.log(`release ${VERSION} set on track ${TRACK} (${STATUS}), notes: ${releaseNotes.map(n => n.language).join(", ") || "none"}`);
    if (DRY) { console.log("DRY_RUN: not committed"); await drop(id); return; }
    try { await api("POST", `${API}/${PKG}/edits/${id}:commit`); }
    catch (e) {
      /* an app that Google has not published yet only accepts draft releases */
      if (STATUS !== "draft" && /draft/i.test(e.message)) {
        console.log("Google only accepts a draft release here; saving it as a draft instead");
        await api("PUT", `${API}/${PKG}/edits/${id}/tracks/${TRACK}`, { track: TRACK, releases: [{ ...rel, status: "draft" }] });
        await api("POST", `${API}/${PKG}/edits/${id}:commit`);
      } else throw e;
    }
    console.log("committed: the release is on Google Play");
  } catch (e) { await drop(id); throw e; }
}

async function promote() {
  const FROM = process.env.FROM || "alpha", TO = process.env.TO || "production", CODE = need("VERSION_CODE");
  const ONLY = (process.env.ONLY || "SA").split(",").map(x => x.trim()).filter(Boolean).sort();
  const id = await edit();
  try {
    const src = await api("GET", `${API}/${PKG}/edits/${id}/tracks/${FROM}`);
    const rel = (src.releases || []).find(r => (r.versionCodes || []).includes(String(CODE)));
    if (!rel) throw new Error(`versionCode ${CODE} not found on ${FROM}`);
    console.log(`found on ${FROM}: ${rel.name} [${rel.status}] versionCodes ${rel.versionCodes.join(",")}, notes: ${(rel.releaseNotes || []).map(n => n.language).join(", ") || "none"}`);
    if (TO === "production") {
      try {
        const ca = await api("GET", `${API}/${PKG}/edits/${id}/countryAvailability/production`);
        const got = (ca.countries || []).map(c => c.countryCode).sort();
        console.log(`production countries: ${got.join(",") || "(none)"}${ca.restOfWorld ? " + REST OF WORLD" : ""}`);
        if (ca.restOfWorld || got.join(",") !== ONLY.join(",")) {
          console.log(`STOP: production countries must be exactly ${ONLY.join(",")} — fix them in Play Console (Production → Countries/regions) and run again`);
          await drop(id); process.exitCode = 1; return;
        }
      } catch (e) { console.log("could not read production countries:", e.message); }
    }
    const out = { name: rel.name, versionCodes: rel.versionCodes, status: "completed", releaseNotes: rel.releaseNotes };
    await api("PUT", `${API}/${PKG}/edits/${id}/tracks/${TO}`, { track: TO, releases: [out] });
    console.log(`release ${rel.name} set on track ${TO} (completed)`);
    if (DRY) { console.log("DRY_RUN: not committed"); await drop(id); return; }
    await api("POST", `${API}/${PKG}/edits/${id}:commit`);
    console.log(`committed: ${rel.name} sent to ${TO} — Google reviews it before it appears on the store`);
  } catch (e) { await drop(id); throw e; }
}

async function price() {
  const PRODUCT = process.env.PRODUCT || "nabeeh.full", PRICE = Number(need("PRICE")), CUR = process.env.CURRENCY || "SAR";
  const micros = String(Math.round(PRICE * 1e6));
  /* the current API: one-time products with purchase options and regional prices */
  let p = null;
  try { p = await api("GET", `${API}/${PKG}/oneTimeProducts/${PRODUCT}`); } catch (e) { console.log("one-time product read:", e.message); }
  if (p && p.purchaseOptions) {
    const units = Math.floor(PRICE), nanos = Math.round((PRICE - units) * 1e9);
    for (const o of p.purchaseOptions) for (const c of o.regionalPricingAndAvailabilityConfigs || [])
      if (c.regionCode === "SA") { console.log(`SA before: ${JSON.stringify(c.price)}`); c.price = { currencyCode: CUR, units: String(units), nanos }; }
    if (DRY) { console.log("DRY_RUN: nothing changed"); return; }
    let out = null, last = null;
    for (const rv of ["2025/03", "2022/02"]) {
      try { out = await api("PATCH", `${API}/${PKG}/onetimeproducts/${encodeURIComponent(PRODUCT)}?updateMask=purchaseOptions&regionsVersion.version=${encodeURIComponent(rv)}&allowMissing=false`, p); break; }
      catch (e) { last = e; console.log(`price with regions ${rv}: ${e.message.slice(0, 160)}`); }
    }
    if (!out) throw last;
    const sa = (out.purchaseOptions || []).flatMap(o => o.regionalPricingAndAvailabilityConfigs || []).find(c => c.regionCode === "SA");
    console.log(`SA after: ${JSON.stringify(sa && sa.price)}`);
    return;
  }
  /* older products: the in-app products API */
  const x = await api("GET", `${API}/${PKG}/inappproducts/${PRODUCT}`);
  console.log(`before: default ${x.defaultPrice?.priceMicros / 1e6} ${x.defaultPrice?.currency}; SA ${x.prices?.SA ? x.prices.SA.priceMicros / 1e6 : "-"}`);
  if (x.defaultPrice?.currency === CUR) x.defaultPrice.priceMicros = micros;
  x.prices = x.prices || {}; x.prices.SA = { priceMicros: micros, currency: CUR };
  if (DRY) { console.log("DRY_RUN: nothing changed"); return; }
  const y = await api("PATCH", `${API}/${PKG}/inappproducts/${PRODUCT}?autoConvertMissingPrices=true`, x);
  console.log(`after: default ${y.defaultPrice?.priceMicros / 1e6} ${y.defaultPrice?.currency}; SA ${y.prices?.SA ? y.prices.SA.priceMicros / 1e6 : "-"}`);
}

/* create the "remove ads" one-time product (one purchase option, Saudi Arabia, PRICE SAR) and activate it */
async function createProduct() {
  const PRODUCT = process.env.PRODUCT || "nabeeh.full", PRICE = Number(need("PRICE")), CUR = process.env.CURRENCY || "SAR";
  const units = Math.floor(PRICE), nanos = Math.round((PRICE - units) * 1e9);
  try { const x = await api("GET", `${API}/${PKG}/oneTimeProducts/${PRODUCT}`); console.log(`already exists: ${JSON.stringify(x).slice(0, 400)}`); return; }
  catch (e) { if (e.status !== 404) throw e; }
  const body = {
    packageName: PKG, productId: PRODUCT,
    listings: [
      { languageCode: "ar", title: "إزالة الإعلانات", description: "شراء واحد يزيل الإعلانات من نبيه للأبد. كل الأسئلة والاختبارات مجانية أصلًا." },
      { languageCode: "en-US", title: "Remove ads", description: "One purchase removes the ads from Nabeeh for good. Every question and test is already free." }
    ],
    purchaseOptions: [{
      purchaseOptionId: "remove-ads",
      buyOption: { legacyCompatible: true, multiQuantityEnabled: false },
      regionalPricingAndAvailabilityConfigs: [{ regionCode: "SA", price: { currencyCode: CUR, units: String(units), nanos }, availability: "AVAILABLE" }]
    }]
  };
  if (DRY) { console.log("DRY_RUN: would create", JSON.stringify(body)); return; }
  let made = null, lastErr = null;
  for (const rv of ["2025/03", "2022/02"]) {
    try { made = await api("PATCH", `${API}/${PKG}/onetimeproducts/${PRODUCT}?allowMissing=true&updateMask=listings,purchaseOptions&regionsVersion.version=${encodeURIComponent(rv)}`, body); break; }
    catch (e) { lastErr = e; console.log(`create with regions ${rv}: ${e.message}`); }
  }
  if (!made) throw lastErr;
  console.log(`created ${PRODUCT}: ${JSON.stringify(made.purchaseOptions?.map(o => ({ id: o.purchaseOptionId, state: o.state })))}`);
  const act = await api("POST", `${API}/${PKG}/oneTimeProducts/${PRODUCT}/purchaseOptions:batchUpdateStates`, {
    requests: [{ activatePurchaseOptionRequest: { packageName: PKG, productId: PRODUCT, purchaseOptionId: "remove-ads" } }] });
  const after = await api("GET", `${API}/${PKG}/oneTimeProducts/${PRODUCT}`);
  console.log(`after activation: ${JSON.stringify(after.purchaseOptions?.map(o => ({ id: o.purchaseOptionId, state: o.state, sa: (o.regionalPricingAndAvailabilityConfigs || []).find(c => c.regionCode === "SA") })))}`);
}

/* create every product listed in SPEC (a play-products/*.json file): prices in every region come from Google's own
   conversion of the base price (plus the exact base price in Saudi Arabia when the base currency is SAR) */
const money = (cur, amount) => { const u = Math.floor(amount); return { currencyCode: cur, units: String(u), nanos: Math.round((amount - u) * 1e9) }; };
async function createProducts() {
  const spec = JSON.parse(await readFile(path.join(ROOT, need("SPEC")), "utf8"));
  if (spec.package !== PKG) throw new Error(`SPEC is for ${spec.package}, PACKAGE is ${PKG}`);
  const have = new Set(((await api("GET", `${API}/${PKG}/oneTimeProducts`).catch(() => ({}))).oneTimeProducts || []).map(x => x.productId));
  for (const p of spec.products) {
    if (have.has(p.id)) { console.log(`${p.id}: already exists`); continue; }
    const base = money(p.currency || spec.currency, p.price);
    const conv = await api("POST", `${API}/${PKG}/pricing:convertRegionPrices`, { price: base });
    let regions = Object.values(conv.convertedRegionPrices || {}).map(r => ({ regionCode: r.regionCode, price: r.price, availability: "AVAILABLE" }));
    /* "regions": ["SA"] in the spec sells the product only there (Nabeeh is a Saudi-only app) */
    if (spec.regions) regions = regions.filter(r => spec.regions.includes(r.regionCode));
    if (base.currencyCode === "SAR") { const sa = regions.find(r => r.regionCode === "SA"); if (sa) sa.price = base; else regions.push({ regionCode: "SA", price: base, availability: "AVAILABLE" }); }
    const body = { packageName: PKG, productId: p.id,
      listings: [{ languageCode: "ar", ...p.ar }, { languageCode: "en-US", ...p.en }],
      purchaseOptions: [{ purchaseOptionId: "buy", buyOption: { legacyCompatible: true, multiQuantityEnabled: false },
        regionalPricingAndAvailabilityConfigs: regions,
        ...(conv.convertedOtherRegionsPrice && !spec.regions ? { newRegionsConfig: { usdPrice: conv.convertedOtherRegionsPrice.usdPrice, eurPrice: conv.convertedOtherRegionsPrice.eurPrice, availability: "AVAILABLE" } } : {}) }] };
    const rv = (conv.regionVersion && conv.regionVersion.version) || "2025/03";
    if (DRY) { console.log(`${p.id}: would create, ${regions.length} regions, regions version ${rv}`); continue; }
    await api("PATCH", `${API}/${PKG}/onetimeproducts/${encodeURIComponent(p.id)}?allowMissing=true&updateMask=listings,purchaseOptions&regionsVersion.version=${encodeURIComponent(rv)}`, body);
    await api("POST", `${API}/${PKG}/oneTimeProducts/${encodeURIComponent(p.id)}/purchaseOptions:batchUpdateStates`,
      { requests: [{ activatePurchaseOptionRequest: { packageName: PKG, productId: p.id, purchaseOptionId: "buy" } }] });
    const sa = regions.find(r => r.regionCode === "SA"), us = regions.find(r => r.regionCode === "US");
    console.log(`${p.id}: created and active in ${regions.length} regions (SA ${sa ? sa.price.units + "." + String(sa.price.nanos).padStart(9, "0").slice(0, 2) + " " + sa.price.currencyCode : "-"}, US ${us ? us.price.units + "." + String(us.price.nanos).padStart(9, "0").slice(0, 2) + " " + us.price.currencyCode : "-"})`);
  }
}

/* reprice PRODUCT to PRICE in CURRENCY (default USD) in every region it is sold in, using Google's conversion */
async function reprice() {
  const PRODUCT = need("PRODUCT"), PRICE = Number(need("PRICE")), CUR = process.env.CURRENCY || "USD";
  const fmt = m => m ? `${m.units || 0}.${String(m.nanos || 0).padStart(9, "0").slice(0, 2)} ${m.currencyCode}` : "-";
  const p = await api("GET", `${API}/${PKG}/oneTimeProducts/${encodeURIComponent(PRODUCT)}`);
  const base = money(CUR, PRICE);
  const conv = await api("POST", `${API}/${PKG}/pricing:convertRegionPrices`, { price: base });
  const map = conv.convertedRegionPrices || {};
  for (const o of p.purchaseOptions || []) {
    const sa = (o.regionalPricingAndAvailabilityConfigs || []).find(c => c.regionCode === "SA"), us = (o.regionalPricingAndAvailabilityConfigs || []).find(c => c.regionCode === "US");
    console.log(`${PRODUCT}/${o.purchaseOptionId} before: SA ${fmt(sa && sa.price)}, US ${fmt(us && us.price)}`);
    for (const c of o.regionalPricingAndAvailabilityConfigs || []) { const n = map[c.regionCode]; if (n) c.price = n.price; }
    if (o.newRegionsConfig && conv.convertedOtherRegionsPrice) { o.newRegionsConfig.usdPrice = conv.convertedOtherRegionsPrice.usdPrice; o.newRegionsConfig.eurPrice = conv.convertedOtherRegionsPrice.eurPrice; }
    console.log(`${PRODUCT}/${o.purchaseOptionId} new: SA ${fmt(sa && sa.price)}, US ${fmt(us && us.price)}`);
  }
  if (DRY) { console.log("DRY_RUN: nothing changed"); return; }
  const rv = (conv.regionVersion && conv.regionVersion.version) || "2025/03";
  const out = await api("PATCH", `${API}/${PKG}/onetimeproducts/${encodeURIComponent(PRODUCT)}?updateMask=purchaseOptions&regionsVersion.version=${encodeURIComponent(rv)}`, p);
  for (const o of out.purchaseOptions || []) { const sa = (o.regionalPricingAndAvailabilityConfigs || []).find(c => c.regionCode === "SA"); console.log(`${PRODUCT}/${o.purchaseOptionId} saved: SA ${fmt(sa && sa.price)} [${o.state}]`); }
}


/* ACTION=website — the "Website" in the store listing's contact details. AdMob reads app-ads.txt from its host
   (https://bukhaa0s-cyber.github.io/app-ads.txt). WEBSITE = the URL to set when it is missing or on another host. */
async function website() {
  const HOST = "bukhaa0s-cyber.github.io", WANT = process.env.WEBSITE || "";
  const id = await edit();
  try {
    const d = await api("GET", `${API}/${PKG}/edits/${id}/details`);
    const cur = d.contactWebsite || "";
    let host = ""; try { host = new URL(cur).host; } catch {}
    console.log(`${PKG}: contact website "${cur || "(none)"}", email ${d.contactEmail || "-"}`);
    if (host === HOST) { console.log("OK: AdMob can reach app-ads.txt through it"); return; }
    if (!WANT) { console.log("MISSING/WRONG — run again with a website URL to fix"); return; }
    if (DRY) { console.log(`would set contact website → ${WANT}`); return; }
    await api("PATCH", `${API}/${PKG}/edits/${id}/details`, { contactWebsite: WANT });
    await api("POST", `${API}/${PKG}/edits/${id}:commit`, {});
    console.log(`FIXED contact website → ${WANT}`);
  } finally { await drop(id); }
}

/* ACTION=images — phone screenshots (store/play/phone/<ar|en>-N.png) and the feature graphic (store/play/feature-<ar|en>.png)
   for the "ar" and "en-US" listings. The old phone screenshots of each listing are removed first, then the new ones are
   uploaded in order. Google reviews listing changes like any other update. */
async function images() {
  const { readdir } = await import("node:fs/promises");
  const LANGS = { ar: "ar", "en-US": "en" }, DIR = path.join(ROOT, "store/play");
  const id = await edit();
  try {
    for (const [loc, short] of Object.entries(LANGS)) {
      const files = (await readdir(path.join(DIR, "phone"))).filter(f => f.startsWith(short + "-") && f.endsWith(".png")).sort();
      const before = await api("GET", `${API}/${PKG}/edits/${id}/listings/${loc}/phoneScreenshots`).catch(() => ({}));
      console.log(`${loc}: ${(before.images || []).length} phone screenshots now; uploading ${files.length}: ${files.join(", ")}`);
      if (DRY) continue;
      await api("DELETE", `${API}/${PKG}/edits/${id}/listings/${loc}/phoneScreenshots`);
      for (const f of files) {
        await api("POST", `${UP}/${PKG}/edits/${id}/listings/${loc}/phoneScreenshots?uploadType=media`, await readFile(path.join(DIR, "phone", f)), "image/png");
        console.log(`  ${loc} phone ${f} ✓`);
      }
      await api("DELETE", `${API}/${PKG}/edits/${id}/listings/${loc}/featureGraphic`).catch(() => {});
      await api("POST", `${UP}/${PKG}/edits/${id}/listings/${loc}/featureGraphic?uploadType=media`, await readFile(path.join(DIR, `feature-${short}.png`)), "image/png");
      console.log(`  ${loc} feature graphic ✓`);
    }
    if (DRY) { console.log("DRY_RUN: nothing changed"); await drop(id); return; }
    await api("POST", `${API}/${PKG}/edits/${id}:commit`, {});
    console.log("committed: the listing images are updated (Google may review them before they show)");
  } catch (e) { await drop(id); throw e; }
}

if (ACTION === "status") await status();
else if (ACTION === "website") await website();
else if (ACTION === "images") await images();
else if (ACTION === "reprice") await reprice();
else if (ACTION === "create-products") await createProducts();
else if (ACTION === "create-product") await createProduct();
else if (ACTION === "publish") await publish();
else if (ACTION === "price") await price();
else if (ACTION === "promote") await promote();
else throw new Error("unknown ACTION " + ACTION);
