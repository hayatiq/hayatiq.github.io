#!/usr/bin/env node
/* Product and category pages that search engines, AI tools and link previews can read.

   Facebook, Messenger and WhatsApp don't run the site's JavaScript: a shared link's
   preview card comes from the page's own <head> tags, which in index.html are the
   homepage's. Netlify runs this script before each deploy (netlify.toml). For every
   product it writes preview/<slug>.html — index.html with that product's title,
   description, photo and price in the head — and adds a rewrite to _redirects so
   /product/<slug> serves it. Visitors get the same page; only the head differs.

   The same page also carries the product itself, for crawlers that don't run JavaScript
   (ChatGPT, Perplexity, Bing and others): the name as the page's <h1>, price, description,
   ingredients, how to use, cautions and links to the category and similar products,
   written into #detailWrap, plus the Product and Breadcrumb JSON-LD (js/seo.js). When the
   page's scripts run, renderDetail() replaces that block, so visitors see no difference.

   Each category gets the same: preview/category-<slug>.html for /category/<slug>, with
   its products listed in #productsGrid.

   Then two rules make a wrong product or category address a real 404 (the not-found
   view, with a 404 status). They are written only when this script succeeds; otherwise
   the /product/* and /category/* fallbacks in _redirects keep serving 200.

   It also writes sitemap.xml (the shop pages, categories and every product page) for
   search engines; robots.txt points them to it.

   Never fails the deploy: on any error it logs and exits 0, and product links keep
   working through the normal /* fallback (with the homepage preview).

   Local check (writes nothing into the repo):  node tools/product-pages.js --out /tmp/previews
*/
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.resolve(__dirname, "..");
const PAGE_DIR = "preview"; // served at /preview/<slug>.html
const MARK = "# Product link previews (added by tools/product-pages.js at deploy)";
// Pages listed in sitemap.xml besides the products (not the cart, checkout or orders).
const SITEMAP_PAGES = ["/", "/products", "/categories", "/about", "/contact"];
// The headings that become each fixed page's <h1> (index.html has them as <h2>).
const STATIC_HEADINGS = {
  "/categories": "<h2>Categories</h2>",
  "/about": "<h2>Our Story</h2>",
  "/contact": "<h2>Contact Us</h2>",
};

// <lastmod> for the sitemap, from git history: the day a page's content last changed.
// Product pages: the commit that last touched that product's block in js/products.js, or
// the rendering code (js/seo.js, this tool). Other pages: their source files. Returns ""
// (no <lastmod>) when git history isn't complete, e.g. a shallow clone, since a wrong date
// is worse than none: Bing uses it to decide when to re-crawl.
const { execFileSync } = require("child_process");
function gitDay(args) {
  try {
    const out = execFileSync("git", ["-C", ROOT, "log", "-1", "--format=%cs", ...args], { stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
    return /^\d{4}-\d{2}-\d{2}$/.test(out) ? out : "";
  } catch (e) {
    return "";
  }
}
function historyIsComplete() {
  try {
    return execFileSync("git", ["-C", ROOT, "rev-parse", "--is-shallow-repository"], { stdio: ["ignore", "pipe", "ignore"] }).toString().trim() === "false";
  } catch (e) {
    return false;
  }
}
const latest = (...days) => days.filter(Boolean).sort().pop() || "";
// First and last line of the `slug: "<slug>"` product object in js/products.js.
function productLines(slug) {
  const lines = fs.readFileSync(path.join(ROOT, "js/products.js"), "utf8").split("\n");
  const at = lines.findIndex((l) => l.includes(`slug: "${slug}"`));
  if (at < 0) return null;
  let start = at;
  while (start > 0 && lines[start].trim() !== "{") start--;
  let end = at;
  while (end < lines.length - 1 && !/^  \},?$/.test(lines[end])) end++;
  return [start + 1, end + 1];
}

// js/seo.js (categories, JSON-LD) and js/products.js, run as the page runs them.
// Delivery charges and times come from js/config.js: that file needs a browser, so only
// the two constants are read out of it (check-seo.js fails if they can't be found).
function loadShop() {
  const read = (file) => fs.readFileSync(path.join(ROOT, file), "utf8");
  const config = read("js/config.js");
  const literal = (name) => {
    const m = config.match(new RegExp(`^const ${name} = (\\{[^}]*\\});`, "m"));
    return m ? vm.runInNewContext(`(${m[1]})`) : null;
  };
  const sandbox = { SHIPPING_RATES: literal("SHIPPING_RATES"), DELIVERY_TIME: literal("DELIVERY_TIME") };
  vm.runInNewContext(
    `${read("js/seo.js")}\n${read("js/products.js")}\n` +
      "this.shop = { PRODUCTS, CATEGORIES, STATIC_PAGES, categorySlug, categoryPath, productTitle, productJsonLd, breadcrumbJsonLd, productFaqs, faqJsonLd, jsonForScript, settings: { shipping: SHIPPING_RATES, delivery: DELIVERY_TIME } };",
    sandbox
  );
  return sandbox.shop;
}

const escapeAttr = (text) =>
  String(text).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const stripTags = (html) => String(html || "").replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim();
const taka = (n) => `৳${Number(n).toLocaleString("en-US")}`;

// The product as a shopper first sees it: its default option's photo and price.
function productFacts(p, site, shop) {
  const options = Array.isArray(p.variants) && p.variants.length ? p.variants : [p];
  const main = options.find((v) => v.default) || options[0];
  const prices = options.map((v) => v.price).filter((n) => typeof n === "number");
  const low = prices.length ? Math.min(...prices) : null;
  const price = low === null ? "" : prices.some((n) => n !== low) ? `from ${taka(low)}` : taka(low);
  const photo = (main.images || p.images || [])[0] || "";
  const stem = path.basename(photo, path.extname(photo));
  const og = path.join(ROOT, "images/og", `${stem}.jpg`);
  // No real photo yet: the brand card (images/og/brand.jpg), not another product's photo.
  const image =
    photo && !photo.includes("placeholder")
      ? fs.existsSync(og)
        ? { url: `${site}/images/og/${stem}.jpg`, sized: true }
        : { url: `${site}/${photo.replace(/^\.\//, "")}`, sized: false }
      : { url: `${site}/images/og/brand.jpg`, sized: true };
  const subtitle = p.subtitle || "";
  let description = stripTags(p.metaDescription || p.short);
  if (description.length > 180) description = `${description.slice(0, 177).trimEnd()}…`;
  // Search results show about 155 characters; add the delivery line only when it fits.
  const cod = " Cash on delivery across Bangladesh.";
  return {
    title: shop.productTitle(p, shop.PRODUCTS),
    cardTitle: `${p.name}${subtitle ? ` · ${subtitle}` : ""}${price ? ` — ${price}` : ""}`,
    description: description.length + cod.length <= 160 ? `${description}${cod}` : description,
    url: `${site}/product/${p.slug}`,
    image,
    photo: photo && !photo.includes("placeholder") ? photo : "",
    amount: low,
    price,
  };
}

function setMeta(html, attr, name, value) {
  const pattern = new RegExp(`(<meta ${attr}="${name}" content=")[^"]*(")`);
  if (!pattern.test(html)) throw new Error(`index.html has no <meta ${attr}="${name}">`);
  return html.replace(pattern, `$1${escapeAttr(value)}$2`);
}

const isLive = (p) => (Array.isArray(p.variants) && p.variants.length ? p.variants : [p]).some((v) => typeof v.price === "number");
const hasPhoto = (p) => {
  const first = ((Array.isArray(p.variants) && p.variants[0] && p.variants[0].images) || p.images || [])[0];
  return Boolean(first) && !first.includes("placeholder");
};
const list = (items) => (items && items.length ? `<ul>${items.map((x) => `<li>${x}</li>`).join("")}</ul>` : "");

function setJsonLd(html, id, json) {
  const pattern = new RegExp(`(<script type="application/ld\\+json" id="${id}">)[^<]*(</script>)`);
  if (!pattern.test(html)) throw new Error(`index.html has no JSON-LD script #${id}`);
  return html.replace(pattern, (all, open, close) => `${open}${json}${close}`);
}

// Fill an empty container from index.html (e.g. <div class="detail" id="detailWrap"></div>).
function fillContainer(html, id, inner) {
  const pattern = new RegExp(`(<div [^>]*id="${id}"[^>]*>)(</div>)`);
  if (!pattern.test(html)) throw new Error(`index.html has no empty #${id}`);
  return html.replace(pattern, (all, open, close) => `${open}\n${inner}\n${close}`);
}

// The homepage headline stays in every page (the homepage view is part of the one
// index.html); here it becomes an h2 so the product or category is the page's only h1.
const demoteHomeHeadline = (html) => html.replace(/<h1>([^<]*)<\/h1>/g, "<h2>$1</h2>");

// "Tab Name: point one; point two;" (see renderHowToUseTags in js/script.js).
function howToHtml(how) {
  return (how || [])
    .map((entry) => {
      const [tab, ...rest] = entry.split(":");
      const points = rest.join(":").split(";").map((x) => x.trim()).filter(Boolean);
      return `<h3>${tab.trim()}</h3>${list(points)}`;
    })
    .join("");
}

function priceLines(p) {
  const options = Array.isArray(p.variants) && p.variants.length ? p.variants : [p];
  return options
    .map((v) => {
      const label = v === p ? p.subtitle || "" : v.label || v.subtitle || "";
      const price = typeof v.price === "number" ? taka(v.price) : escapeAttr(v.price || "");
      return `<li>${escapeAttr(label || p.name)}: <strong>${price}</strong></li>`;
    })
    .join("");
}

function similarProducts(p, products) {
  const ok = (x) => x && x.id !== p.id && isLive(x) && hasPhoto(x);
  const picked = (p.related || []).map((id) => products.find((x) => x.id === id)).filter(ok);
  for (const x of products) if (picked.length < 4 && ok(x) && x.category === p.category && !picked.includes(x)) picked.push(x);
  return picked.slice(0, 4);
}

// The product's photos, in the same boxes renderDetail() builds: the main photo shows
// before the scripts run and the text below it doesn't jump when they do. Image search
// and AI tools also see every photo.
function productGallery(p) {
  const first = Array.isArray(p.variants) && p.variants.length ? p.variants[0] : p;
  const photos = (first.images || p.images || []).filter((src) => src && !src.includes("placeholder"));
  if (!photos.length) return "";
  const copy = (src, size) => {
    const small = src.replace("./images/", `./images/${size}/`);
    return fs.existsSync(path.join(ROOT, small)) ? small : src;
  };
  const alt = (i) => escapeAttr(`${p.name}${photos.length > 1 ? `, photo ${i + 1}` : ""}`);
  const main = `<picture style="display:contents"><source media="(min-width: 801px)" srcset="${photos[0]}"><img src="${copy(photos[0], "md")}" alt="${alt(0)}" fetchpriority="high"></picture>`;
  const thumbs = photos.map((src, i) => `<span class="thumb${i ? "" : " active"}"><img loading="lazy" src="${copy(src, "cards")}" alt="${alt(i)}"></span>`).join("");
  return `<div class="gallery">
          <div class="gallery-main"><div class="gallery-track"><div class="gallery-slide">${main}</div></div></div>
          <div class="thumbs">${thumbs}</div>
        </div>
        `;
}

// What a crawler without JavaScript reads on a product page; renderDetail() replaces it.
function productBody(p, shop) {
  const cat = shop.categoryPath(p.category);
  const sections = [
    ["How to Use", howToHtml(p.how)],
    ["Ingredients", list(p.ingredients)],
    ["Cautions", list(p.warns)],
    ["For Optimal Benefits", list(p.tips)],
    ["Storage", list(p.storage)],
  ].filter(([, body]) => body);
  const similar = similarProducts(p, shop.PRODUCTS);
  const faqs = shop.productFaqs(p, shop.settings);
  return `${productGallery(p)}<article class="prerendered-product">
          <nav class="breadcrumb" aria-label="Breadcrumb"><a href="/">Home</a> › <a href="${cat}">${escapeAttr(p.category)}</a></nav>
          <h1 class="detail-title">${escapeAttr(p.name)}</h1>
          <ul>${priceLines(p)}</ul>
          <p>${p.short || ""}</p>
          ${list(p.benefits)}
          <p>Handmade by HAYATIQ in Bangladesh. Cash on delivery across Bangladesh: check your order before you pay.</p>
          ${sections.map(([title, body]) => `<section><h2>${title}</h2>${body}</section>`).join("\n          ")}
          ${faqs.length ? `<section><h2>Common questions</h2>${faqs.map((f) => `<h3>${escapeAttr(f.q)}</h3><p>${escapeAttr(f.a)}</p>`).join("")}</section>` : ""}
          ${similar.length ? `<section><h2>You may also like</h2><ul>${similar.map((x) => `<li><a href="/product/${x.slug}">${escapeAttr(x.name)}${x.subtitle ? ` · ${escapeAttr(x.subtitle)}` : ""}</a></li>`).join("")}</ul></section>` : ""}
          <p><a href="${cat}">All ${escapeAttr(p.category)} products</a></p>
        </article>`;
}

function llmsText(shop, site) {
  const { shipping, delivery } = shop.settings;
  const lines = shop.PRODUCTS.filter((p) => p.slug).map((p) => {
    const options = p.variants && p.variants.length ? p.variants : [p];
    const prices = [...new Set(options.map((v) => v.price).filter((n) => typeof n === "number"))].sort((a, b) => a - b);
    const price = prices.length ? prices.map((n) => `৳${n}`).join(" / ") : "coming soon";
    return `- [${p.name}${p.subtitle ? ` · ${p.subtitle}` : ""}](${site}/product/${p.slug}) (${p.category}, ${price}): ${stripTags(p.short)}`;
  });
  return `# HAYATIQ

> Handmade natural wellness products from Dhaka, Bangladesh. Cash on delivery: Dhaka ৳${shipping.inside_dhaka} (${delivery.inside_dhaka}), outside Dhaka ৳${shipping.outside_dhaka} (${delivery.outside_dhaka}). Order on the website, no account needed.

## Products

${lines.join("\n")}

## Contact

- [Contact page](${site}/contact)
- [Facebook](https://www.facebook.com/hayatiq.life)
`;
}

// Shows the page's own view from the first paint, instead of a bare header and footer until
// the scripts run (the router in js/script.js then keeps or changes it).
const showView = (html, id) => html.replace(`<section id="${id}" class="view"`, `<section id="${id}" class="view active"`);

function productPage(template, facts, p, shop, site) {
  let html = template.replace(/<title>[^<]*<\/title>/, `<title>${escapeAttr(facts.title)}</title>`);
  html = setMeta(html, "name", "description", facts.description);
  html = setMeta(html, "property", "og:title", facts.cardTitle);
  html = setMeta(html, "property", "og:description", facts.description);
  html = setMeta(html, "property", "og:type", "product");
  html = setMeta(html, "property", "og:url", facts.url);
  html = setMeta(html, "name", "twitter:title", facts.cardTitle);
  html = setMeta(html, "name", "twitter:description", facts.description);
  html = html.replace(/(<link rel="canonical" href=")[^"]*(")/, `$1${facts.url}$2`);
  html = setMeta(html, "property", "og:image", facts.image.url);
  html = setMeta(html, "name", "twitter:image", facts.image.url);
  // The width/height tags describe the 1200x630 JPEGs; drop them for anything else.
  if (!facts.image.sized) html = html.replace(/\s*<meta property="og:image:(width|height)" content="\d+">/g, "");
  if (facts.amount !== null) {
    html = html.replace(
      /(<meta property="og:url"[^>]*>)/,
      `$1\n        <meta property="product:price:amount" content="${facts.amount}">\n        <meta property="product:price:currency" content="BDT">`
    );
  }
  // Start the product photo with the page instead of after all the scripts have run:
  // the copy renderDetail() will show (pagePhoto() in js/script.js: images/md/ on phones).
  if (facts.photo) {
    const md = facts.photo.replace("./images/", "./images/md/");
    const tags = fs.existsSync(path.join(ROOT, md))
      ? [`<link rel="preload" as="image" href="${md}" media="(max-width: 800px)" fetchpriority="high">`,
         `<link rel="preload" as="image" href="${facts.photo}" media="(min-width: 801px)" fetchpriority="high">`]
      : [`<link rel="preload" as="image" href="${facts.photo}" fetchpriority="high">`];
    html = html.replace("</head>", `    ${tags.join("\n        ")}\n    </head>`);
  }
  html = setJsonLd(html, "productJsonLd", shop.jsonForScript(shop.productJsonLd(p, site)));
  html = setJsonLd(html, "breadcrumbJsonLd", shop.jsonForScript(shop.breadcrumbJsonLd([
    { name: "Home", path: "/" },
    { name: p.category, path: shop.categoryPath(p.category) },
    { name: p.name, path: `/product/${p.slug}` },
  ], site)));
  const faq = shop.faqJsonLd(shop.productFaqs(p, shop.settings));
  html = setJsonLd(html, "faqJsonLd", faq ? shop.jsonForScript(faq) : "{}");
  html = fillContainer(demoteHomeHeadline(html), "detailWrap", productBody(p, shop));
  return showView(html, "view-detail");
}

// /products, /categories, /about and /contact: index.html with each page's own title,
// description, canonical link and <h1>, so a crawler without JavaScript doesn't read them
// as copies of the homepage. /products also lists every product, as a category page does.
function staticPage(template, route, shop, site, live) {
  const { title, description } = shop.STATIC_PAGES[route];
  const url = `${live}${route}`;
  let html = template.replace(/<title>[^<]*<\/title>/, `<title>${escapeAttr(title)}</title>`);
  html = setMeta(html, "name", "description", description);
  html = setMeta(html, "property", "og:title", title);
  html = setMeta(html, "property", "og:description", description);
  html = setMeta(html, "property", "og:url", url);
  html = setMeta(html, "name", "twitter:title", title);
  html = setMeta(html, "name", "twitter:description", description);
  html = html.replace(/(<link rel="canonical" href=")[^"]*(")/, `$1${url}$2`);
  html = setJsonLd(demoteHomeHeadline(html), "faqJsonLd", "{}"); // the homepage FAQ isn't on this page
  if (route === "/products") {
    html = html.replace(/<h2 id="productsHeading">[^<]*<\/h2>/, `<h1 id="productsHeading">Products</h1>`);
    if (!html.includes('<h1 id="productsHeading">')) throw new Error('index.html has no <h2 id="productsHeading">');
    html = html.replace(/(<div class="pill pill-small" id="productCount">)[^<]*(<\/div>)/, `$1${shop.PRODUCTS.length} items$2`);
    const body = `<ul class="prerendered-list">
          ${shop.PRODUCTS.map((p) => `<li><a href="/product/${p.slug}">${escapeAttr(p.name)}${p.subtitle ? ` · ${escapeAttr(p.subtitle)}` : ""}</a> — ${productFacts(p, site, shop).price || "Coming Soon"}. ${stripTags(p.metaDescription || p.short)}</li>`).join("\n          ")}
        </ul>`;
    return fillContainer(html, "productsGrid", body);
  }
  const heading = STATIC_HEADINGS[route];
  if (html.split(heading).length !== 2) throw new Error(`index.html: expected exactly one ${heading}`);
  return html.replace(heading, heading.replace("<h2>", "<h1>").replace("</h2>", "</h1>"));
}

// The homepage (index.html itself): its product grid is empty until JavaScript runs, so a
// crawler without it saw a shop with no products. A plain list of every product goes into
// #featuredGrid; renderFeatured() replaces it with the cards when the page loads.
function homePage(template, shop, site) {
  const items = shop.PRODUCTS.filter(isLive).map((p) => `<li><a href="/product/${p.slug}">${escapeAttr(p.name)}${p.subtitle ? ` · ${escapeAttr(p.subtitle)}` : ""}</a> — ${productFacts(p, site, shop).price}</li>`);
  return fillContainer(template, "featuredGrid", `<ul class="prerendered-list">\n          ${items.join("\n          ")}\n        </ul>`);
}

// A category's own page, /category/<slug>; the router shows it with setupProductFilters().
function categoryPage(template, cat, shop, site, live) {
  const items = shop.PRODUCTS.filter((p) => p.category === cat);
  const forSale = items.filter(isLive);
  const names = [...new Set(forSale.map((p) => p.name))];
  const url = `${live}${shop.categoryPath(cat)}`;
  const title = `${cat} in Bangladesh — HAYATIQ`;
  // Same words as the router's setPageMeta() for this page.
  const description = names.length
    ? `Shop HAYATIQ ${cat.toLowerCase()}: ${names.join(", ")}. Handmade in Bangladesh, cash on delivery.`
    : `HAYATIQ ${cat.toLowerCase()} is coming soon. Handmade in Bangladesh, cash on delivery.`;
  let html = template.replace(/<title>[^<]*<\/title>/, `<title>${escapeAttr(title)}</title>`);
  html = setMeta(html, "name", "description", description);
  html = setMeta(html, "property", "og:title", title);
  html = setMeta(html, "property", "og:description", description);
  html = setMeta(html, "property", "og:url", url);
  html = setMeta(html, "name", "twitter:title", title);
  html = setMeta(html, "name", "twitter:description", description);
  html = html.replace(/(<link rel="canonical" href=")[^"]*(")/, `$1${url}$2`);
  html = setJsonLd(html, "breadcrumbJsonLd", shop.jsonForScript(shop.breadcrumbJsonLd([
    { name: "Home", path: "/" },
    { name: cat, path: shop.categoryPath(cat) },
  ], site)));
  html = setJsonLd(html, "faqJsonLd", "{}"); // the homepage FAQ isn't on this page
  // The listing's heading becomes this page's h1 (the router sets the same text).
  html = demoteHomeHeadline(html).replace(/<h2 id="productsHeading">[^<]*<\/h2>/, `<h1 id="productsHeading">${escapeAttr(cat)}</h1>`);
  if (!html.includes(`<h1 id="productsHeading">`)) throw new Error("index.html has no <h2 id=\"productsHeading\">");
  html = html.replace(/(<div class="pill pill-small" id="productCount">)[^<]*(<\/div>)/, `$1${items.length} item${items.length === 1 ? "" : "s"}$2`);
  const body = `<ul class="prerendered-list">
          ${items.map((p) => `<li><a href="/product/${p.slug}">${escapeAttr(p.name)}${p.subtitle ? ` · ${escapeAttr(p.subtitle)}` : ""}</a> — ${productFacts(p, site, shop).price || "Coming Soon"}. ${stripTags(p.metaDescription || p.short)}</li>`).join("\n          ")}
        </ul>
        <p>Handmade by HAYATIQ in Bangladesh. Cash on delivery across Bangladesh.</p>`;
  return fillContainer(html, "productsGrid", body);
}

function main() {
  const outArg = process.argv.indexOf("--out");
  const local = outArg > -1;
  if (!local && process.env.NETLIFY !== "true") {
    console.log("product-pages: not on Netlify; use --out <dir> to try it locally.");
    return;
  }
  const outDir = local ? path.resolve(process.argv[outArg + 1]) : path.join(ROOT, PAGE_DIR);
  const template = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
  // The live address (index.html's canonical link); a Netlify deploy preview or branch
  // deploy uses its own address instead, so its previews can be tried before going live.
  const live = (template.match(/<link rel="canonical" href="([^"]+)"/) || [])[1]?.replace(/\/+$/, "");
  const preview = ["deploy-preview", "branch-deploy"].includes(process.env.CONTEXT) && process.env.DEPLOY_PRIME_URL;
  const site = (preview || live || "").replace(/\/+$/, "");
  if (!site) throw new Error("index.html has no canonical link to take the site address from");

  fs.mkdirSync(outDir, { recursive: true });
  const rules = [];
  const dated = historyIsComplete();
  const codeDay = dated ? gitDay(["--", "js/seo.js", "tools/product-pages.js"]) : "";
  const modified = new Map(); // address -> YYYY-MM-DD
  const urls = SITEMAP_PAGES.map((page) => `${live}${page === "/" ? "/" : page}`);
  const photosOf = new Map(); // product address -> photo addresses, for image search
  if (dated) {
    const catalog = gitDay(["--", "js/products.js"]);
    const days = { "/": latest(gitDay(["--", "index.html"]), catalog), "/products": latest(gitDay(["--", "index.html"]), catalog, codeDay), "/categories": latest(gitDay(["--", "index.html"]), catalog, codeDay), "/about": latest(gitDay(["--", "index.html"]), codeDay), "/contact": latest(gitDay(["--", "index.html"]), codeDay) };
    for (const page of SITEMAP_PAGES) modified.set(`${live}${page === "/" ? "/" : page}`, days[page]);
  }
  const shop = loadShop();
  for (const route of Object.keys(shop.STATIC_PAGES)) {
    const name = `page-${route.slice(1)}`;
    fs.writeFileSync(path.join(outDir, `${name}.html`), staticPage(template, route, shop, site, live));
    rules.push(`${route}  /${PAGE_DIR}/${name}.html  200`);
  }
  for (const cat of shop.CATEGORIES) {
    const slug = shop.categorySlug(cat);
    fs.writeFileSync(path.join(outDir, `category-${slug}.html`), categoryPage(template, cat, shop, site, live));
    rules.push(`/category/${slug}  /${PAGE_DIR}/category-${slug}.html  200`);
    urls.push(`${live}/category/${slug}`);
    if (dated) modified.set(`${live}/category/${slug}`, latest(gitDay(["--", "js/products.js"]), codeDay));
  }
  for (const p of shop.PRODUCTS) {
    if (!p.slug || !/^[a-z0-9-]+$/i.test(p.slug)) continue;
    fs.writeFileSync(path.join(outDir, `${p.slug}.html`), productPage(template, productFacts(p, site, shop), p, shop, site));
    rules.push(`/product/${p.slug}  /${PAGE_DIR}/${p.slug}.html  200`);
    urls.push(`${live}/product/${p.slug}`);
    const photos = [p, ...(p.variants || [])].flatMap((v) => v.images || []).filter((src) => src && !src.includes("placeholder"));
    photosOf.set(`${live}/product/${p.slug}`, [...new Set(photos)].map((src) => `${live}/${src.replace(/^\.?\//, "")}`));
    if (dated) {
      const range = productLines(p.slug);
      modified.set(`${live}/product/${p.slug}`, latest(range ? gitDay(["-L", `${range[0]},${range[1]}:js/products.js`, "-s"]) : "", codeDay));
    }
  }
  // Renamed products: the old address redirects to the new one. These must sit
  // above the /product/* 404 rule below (first matching rule wins), which is
  // why they are emitted here and not only in the committed _redirects.
  rules.push("/product/pain-relief-salve  /product/pain-relief-balm  301");
  // Any other product or category address: the not-found view with a real 404 status.
  rules.push("/product/*  /index.html  404", "/category/*  /index.html  404");
  // Always the live address (as in robots.txt), even on a deploy preview.
  const sitemap = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">
${urls.map((url) => `  <url><loc>${escapeAttr(url)}</loc>${modified.get(url) ? `<lastmod>${modified.get(url)}</lastmod>` : ""}${(photosOf.get(url) || []).map((src) => `<image:image><image:loc>${escapeAttr(src)}</image:loc></image:image>`).join("")}</url>`).join("\n")}
</urlset>
`;
  fs.writeFileSync(local ? path.join(outDir, "sitemap.xml") : path.join(ROOT, "sitemap.xml"), sitemap);

  // llms.txt: a plain summary of the shop and its products for AI assistants.
  const llms = llmsText(shop, live);
  fs.writeFileSync(local ? path.join(outDir, "llms.txt") : path.join(ROOT, "llms.txt"), llms);

  if (local) {
    try { fs.writeFileSync(path.join(outDir, "home.html"), homePage(template, shop, site)); } catch (err) { console.error("product-pages: homepage skipped:", err.message); }
    console.log(`product-pages: wrote ${urls.length - SITEMAP_PAGES.length} pages and sitemap.xml to ${outDir}\n${rules.join("\n")}`);
    return;
  }
  // Rewrites go above the /* fallback: Netlify uses the first rule that matches.
  const redirectsFile = path.join(ROOT, "_redirects");
  const current = fs.readFileSync(redirectsFile, "utf8");
  if (!current.includes(MARK)) fs.writeFileSync(redirectsFile, `${MARK}\n${rules.join("\n")}\n\n${current}`);
  console.log(`product-pages: ${urls.length - SITEMAP_PAGES.length} product and category pages added`);
  // Last, and apart from the rules above: a failure here leaves index.html as it is.
  try {
    fs.writeFileSync(path.join(ROOT, "index.html"), homePage(template, shop, site));
    console.log("product-pages: homepage product list added to index.html");
  } catch (err) {
    console.error("product-pages: homepage left as it is.", err.message);
  }
}

try {
  main();
} catch (err) {
  console.error("product-pages: skipped, product links keep the homepage preview.", err);
}
