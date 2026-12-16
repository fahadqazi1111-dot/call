/* eslint-disable @typescript-eslint/no-require-imports -- PostCSS plugins must be CommonJS: Next.js webpack resolves string plugin entries via require.resolve() + require() */
/**
 * CALL legacy compatibility pass.
 *
 * Runs AFTER @tailwindcss/postcss and rewrites CSS that older Android
 * WebViews / browsers cannot parse, so the exact same UI renders correctly
 * on older devices (no banner, no visual difference on modern browsers).
 *
 * WHY THIS IS A PACKAGE (postcss-legacy-compat):
 * Next.js loads PostCSS plugins from STRING entries only (it rejects
 * function plugins with "A PostCSS Plugin was passed as a function using
 * require()"). The string must be resolvable by BOTH pipelines:
 *   - webpack build:  require.resolve(name, { paths: [<project>] }) + require()
 *   - Turbopack dev:  require(name) inside its PostCSS child process, whose
 *     module lookup walks up from .next/dev/build/chunks to <project>/node_modules
 * A bare package name satisfies both — relative paths would only work for
 * webpack, and inline function plugins only work for Turbopack (which bundles
 * the config). Declaring it as a local "file:" dependency makes `npm install`
 * / `bun install` link it into node_modules on every environment.
 *
 * Handled (all shapes verified against the real compiled output):
 *   1. lab()/lch()/oklab()/oklch() color literals   -> rgb()/rgba()
 *      (Lab-family colors need Chrome/WebView 111+; rgb() works everywhere)
 *   2. color-mix(in oklab, var(--x) N%, transparent) -> rgba(var(--x-rgb), a)
 *      + emits an `--x-rgb` companion next to every color custom property
 *      (color-mix() also needs Chrome/WebView 111+)
 *   3. translate:/scale:/rotate: properties          -> one universal
 *      transform: fallback wrapped in @supports not (translate: 0 0)
 *      (individual transform properties need Chrome/WebView 104+)
 *   4. dvh/svh/lvh viewport units                    -> vh fallbacks wrapped
 *      in @supports not (height: 1dvh) (dynamic viewport units need 108+)
 *
 * Left alone on purpose (they degrade gracefully and are non-critical):
 *   :has(), :where()/:is(), @property, text-wrap: balance.
 */

const postcss = require("postcss");

const UNIVERSAL_TRANSFORM =
  "translate(var(--tw-translate-x, 0), var(--tw-translate-y, 0)) scale(var(--tw-scale-x, 1), var(--tw-scale-y, 1)) rotate(var(--tw-rotate, 0deg))";

const round3 = (n) => String(Math.round(n * 1000) / 1000);
const clamp01 = (v) => Math.min(1, Math.max(0, v));
const srgbGamma = (c) => (c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055);

// OKLab (Björn Ottosson) -> linear sRGB
function oklabToLinearSrgb(L, a, b) {
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.291485548 * b;
  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

// CIE Lab (CSS lab(), D50 white) -> linear sRGB
function cieLabToLinearSrgb(L, a, b) {
  const kappa = 24389 / 27;
  const eps = 216 / 24389;
  const fy = (L + 16) / 116;
  const fx = fy + a / 500;
  const fz = fy - b / 200;
  const fx3 = fx * fx * fx;
  const fy3 = fy * fy * fy;
  const fz3 = fz * fz * fz;
  const Xr = fx3 > eps ? fx3 : (116 * fx - 16) / kappa;
  const Yr = L > kappa * eps ? fy3 : L / kappa;
  const Zr = fz3 > eps ? fz3 : (116 * fz - 16) / kappa;
  // D50 reference white, then Bradford-adapt D50 -> D65
  const X = Xr * 0.9642956764295677;
  const Y = Yr * 1.0;
  const Z = Zr * 0.8251046025104602;
  const X65 = 1.0478112 * X + 0.0228866 * Y - 0.050127 * Z;
  const Y65 = -0.0295904 * X + 1.018892 * Y + 0.0069632 * Z;
  const Z65 = -0.009235 * X + 0.0150436 * Y + 0.9153554 * Z;
  return [
    3.2404542 * X65 - 1.5371385 * Y65 - 0.4985314 * Z65,
    -0.969266 * X65 + 1.8760108 * Y65 + 0.041556 * Z65,
    0.0556434 * X65 - 0.2040259 * Y65 + 1.0572252 * Z65,
  ];
}

function labFamilyToRgb(L, a, b, alpha, isOklab) {
  const lin = isOklab ? oklabToLinearSrgb(L, a, b) : cieLabToLinearSrgb(L, a, b);
  const [r, g, bl] = lin.map((c) => Math.round(clamp01(srgbGamma(c)) * 255));
  return alpha >= 1 ? `rgb(${r},${g},${bl})` : `rgba(${r},${g},${bl},${round3(alpha)})`;
}

const NUM_RE = /^[+-]?(\d+(\.\d+)?|\.\d+)%?$/;
const parseNum = (tok, pctScale) => {
  tok = tok.trim();
  if (!NUM_RE.test(tok)) return null;
  return tok.endsWith("%") ? (parseFloat(tok) / 100) * pctScale : parseFloat(tok);
};
const parseHue = (tok) => (/^[+-]?(\d+(\.\d+)?|\.\d+)$/.test(tok) ? parseFloat(tok) : null);

// "oklch" | "oklab" | "lab" | "lch" + raw args -> "rgb(r,g[b])"/"rgba(...)" or null
function colorFuncToRgb(fn, args) {
  const seg = args.split("/");
  const nums = seg[0].trim().split(/\s+/);
  if (nums.length !== 3) return null;
  let alpha = 1;
  if (seg.length > 1) {
    alpha = parseNum(seg[1], 1);
    if (alpha === null) return null;
  }
  if (fn === "oklch") {
    const L = parseNum(nums[0], 1);
    const C = parseNum(nums[1], 0.4);
    const H = parseHue(nums[2]);
    if (L === null || C === null || H === null) return null;
    const rad = (H * Math.PI) / 180;
    return labFamilyToRgb(L, C * Math.cos(rad), C * Math.sin(rad), alpha, true);
  }
  if (fn === "lch") {
    const L = parseNum(nums[0], 100);
    const C = parseNum(nums[1], 150);
    const H = parseHue(nums[2]);
    if (L === null || C === null || H === null) return null;
    const rad = (H * Math.PI) / 180;
    return labFamilyToRgb(L, C * Math.cos(rad), C * Math.sin(rad), alpha, false);
  }
  if (fn === "oklab") {
    const L = parseNum(nums[0], 1);
    const A = parseNum(nums[1], 0.4);
    const B = parseNum(nums[2], 0.4);
    if (L === null || A === null || B === null) return null;
    return labFamilyToRgb(L, A, B, alpha, true);
  }
  if (fn === "lab") {
    const L = parseNum(nums[0], 100);
    const A = parseNum(nums[1], 125);
    const B = parseNum(nums[2], 125);
    if (L === null || A === null || B === null) return null;
    return labFamilyToRgb(L, A, B, alpha, false);
  }
  return null;
}

// Any already-parseable-by-everyone color (hex / rgb() / rgba()) -> "r,g,b"
function colorToTriplet(v) {
  const s = v.trim();
  if (/^#[0-9a-fA-F]{3,8}$/.test(s)) {
    let h = s.slice(1);
    if (h.length === 3 || h.length === 4) h = h.split("").map((c) => c + c).join("");
    return `${parseInt(h.slice(0, 2), 16)},${parseInt(h.slice(2, 4), 16)},${parseInt(h.slice(4, 6), 16)}`;
  }
  const m = s.match(/^rgba?\(([^()]*)\)$/i);
  if (m) {
    const ps = m[1]
      .split(/[\s,/]+/)
      .filter(Boolean)
      .map((t) => (t.endsWith("%") ? (parseFloat(t) / 100) * 255 : parseFloat(t)));
    if (ps.length >= 3 && ps.slice(0, 3).every((n) => Number.isFinite(n))) {
      return `${Math.round(ps[0])},${Math.round(ps[1])},${Math.round(ps[2])}`;
    }
  }
  return null;
}

function legacyCompat() {
  return {
    postcssPlugin: "call-legacy-compat",
    RootExit(root) {
      // PostCSS re-runs root-modifying sync plugins until a pass makes no
      // changes — every append below MUST be idempotent or compilation hangs.
      const ourBlockExists = (params) =>
        (root.nodes || []).some(
          (n) => n.type === "atrule" && n.params === params && !n.source
        );
      const inKeyframes = (node) => {
        let p = node && node.parent;
        while (p) {
          if (p.type === "atrule" && /-?keyframes$/.test(p.name || "")) return true;
          p = p.parent;
        }
        return false;
      };
      const mediaChain = (node) => {
        const chain = [];
        let p = node && node.parent;
        while (p) {
          if (p.type === "atrule" && p.name === "media") chain.push(p.params);
          p = p.parent;
        }
        return chain.reverse();
      };

      // ---------- pass 0: unwrap @layer blocks ----------
      // Tailwind v4 wraps everything in @layer theme/base/utilities, but
      // Chrome/WebView < 99 skips @layer contents ENTIRELY (no utilities at
      // all). Unwrapping preserves the source order that the layer order
      // encoded (theme -> base -> components -> utilities), so the cascade
      // stays identical for modern browsers while old ones finally see the
      // rules. Empty layer statements (e.g. "@layer components;") vanish.
      for (let unwrapRun = 0; unwrapRun < 6; unwrapRun++) {
        const layers = [];
        root.walkAtRules("layer", (at) => layers.push(at));
        if (!layers.length) break;
        for (const layer of layers) {
          const children = layer.nodes ? [...layer.nodes] : [];
          if (children.length) layer.replaceWith(...children);
          else layer.remove();
        }
      }

      // ---------- pass 1: Lab-family color literals -> rgb()/rgba() ----------
      root.walkDecls((decl) => {
        if (!/(oklch|oklab|lab|lch)\(/i.test(decl.value)) return;
        decl.value = decl.value.replace(
          /\b(oklch|oklab|lab|lch)\(\s*([^()]*)\)/gi,
          (m, fn, args) => colorFuncToRgb(fn.toLowerCase(), args) || m
        );
      });

      // ---------- pass 2: theme tokens -> -rgb companions ----------
      // Companions are created ONLY for theme-token scopes (:root, :host,
      // html, .dark). Utility-local vars (--tw-*) are redefined per rule with
      // different values, so global companions would collide (e.g. every
      // --tw-ring-color-rgb getting the last ring color seen). Companions in
      // both :root and .dark keep partial-opacity fallbacks dark-mode aware.
      const inTokenScope = (rule) =>
        !!rule &&
        rule.type === "rule" &&
        rule.selector
          .split(",")
          .some((part) => /(^|\s)(:root|:host|html|\.dark)$/.test(part.trim()));
      const rgbTriple = new Map(); // token name -> "r,g,b" (last wins; lookup only)
      const alias = new Map(); // token name -> referenced token (last wins)
      const companionJobs = []; // { rule, decl, value, kind }
      root.walkDecls((decl) => {
        const prop = decl.prop;
        if (!prop.startsWith("--") || prop.endsWith("-rgb")) return;
        if (inKeyframes(decl)) return;
        const rule = decl.parent;
        if (!inTokenScope(rule)) return;
        const t = colorToTriplet(decl.value);
        if (t) {
          rgbTriple.set(prop, t);
          companionJobs.push({ rule, decl, value: t, kind: "literal" });
          return;
        }
        const m = decl.value.trim().match(/^var\(\s*(--[\w-]+)\s*\)$/);
        if (m) {
          alias.set(prop, m[1]);
          companionJobs.push({ rule, decl, value: `var(${m[1]}-rgb)`, kind: "alias" });
        }
      });
      const aliasRoot = (name, seen = new Set()) => {
        if (rgbTriple.has(name)) return name;
        const tgt = alias.get(name);
        if (!tgt || seen.has(name)) return null;
        seen.add(name);
        return aliasRoot(tgt, seen);
      };
      for (const { rule, decl, value, kind } of companionJobs) {
        if (kind === "alias" && !aliasRoot(decl.prop)) continue;
        if (rule.some((n) => n.type === "decl" && n.prop === `${decl.prop}-rgb`)) continue;
        rule.insertAfter(decl, decl.clone({ prop: `${decl.prop}-rgb`, value }));
      }
      const hasRgb = new Set();
      for (const n of rgbTriple.keys()) hasRgb.add(n);
      for (const n of alias.keys()) if (aliasRoot(n)) hasRgb.add(n);

      // ---------- pass 3: color-mix() -> rgba()/rgb() fallbacks ----------
      // NOTE: the compiled CSS reaches this plugin already MINIFIED (e.g.
      // "color-mix(in oklab,var(--x)50%,transparent)"), so every regex below
      // treats whitespace as optional. Tailwind v4 additionally wraps
      // opacity-modifier utilities in
      //   @supports (color: color-mix(in lab, red, red)) { ... }
      // which old WebViews skip ENTIRELY — for guarded rules the legacy
      // declaration is emitted in a twin rule placed BEFORE the guard, so
      // old browsers pick it up while modern browsers still get color-mix().
      const cmLegacy = (value) => {
        let v = value;
        // var(--x) N% , transparent -> rgba(var(--x-rgb), a)
        v = v.replace(
          /color-mix\(\s*in\s+[\w-]+\s*,\s*var\(\s*(--[\w-]+)\s*\)\s*([\d.]+)%\s*,\s*transparent\s*\)/gi,
          (m, name, pct) =>
            hasRgb.has(name) ? `rgba(var(${name}-rgb), ${round3(parseFloat(pct) / 100)})` : m
        );
        // transparent N% , var(--x) -> rgba(var(--x-rgb), 1-a)
        v = v.replace(
          /color-mix\(\s*in\s+[\w-]+\s*,\s*transparent\s+([\d.]+)%\s*,\s*var\(\s*(--[\w-]+)\s*\)\s*\)/gi,
          (m, pct, name) =>
            hasRgb.has(name) ? `rgba(var(${name}-rgb), ${round3(1 - parseFloat(pct) / 100)})` : m
        );
        // var(--x) , transparent (no percents = 50/50)
        v = v.replace(
          /color-mix\(\s*in\s+[\w-]+\s*,\s*var\(\s*(--[\w-]+)\s*\)\s*,\s*transparent\s*\)/gi,
          (m, name) => (hasRgb.has(name) ? `rgba(var(${name}-rgb), 0.5)` : m)
        );
        // var(--a) , var(--b) -> rgb(var(--a-rgb)) (first-color approximation)
        v = v.replace(
          /color-mix\(\s*in\s+[\w-]+\s*,\s*var\(\s*(--[\w-]+)\s*\)\s*,\s*var\(\s*(--[\w-]+)\s*\)\s*\)/gi,
          (m, n1) => (hasRgb.has(n1) ? `rgb(var(${n1}-rgb))` : m)
        );
        // literal N% , transparent -> rgba(r,g,b,a)
        v = v.replace(
          /color-mix\(\s*in\s+[\w-]+\s*,\s*(#[0-9a-fA-F]{3,8}|rgba?\([^()]*\))\s*([\d.]+)%\s*,\s*transparent\s*\)/gi,
          (m, lit, pct) => {
            const t = colorToTriplet(lit);
            return t ? `rgba(${t}, ${round3(parseFloat(pct) / 100)})` : m;
          }
        );
        return v;
      };
      const cmGuardOf = (node) => {
        let p = node && node.parent;
        while (p) {
          if (
            p.type === "atrule" &&
            p.name === "supports" &&
            /color-mix/i.test(p.params || "")
          )
            return p;
          p = p.parent;
        }
        return null;
      };
      // Tailwind v4 emits NATIVE-NESTED CSS: color-mix declarations often sit
      // directly inside @media/@supports blocks nested within rules, so
      // decl.parent is not always a Rule. Handle every shape:
      //   a) guarded bare decl (decl inside @supports, nested in a rule) ->
      //      legacy declaration as a sibling placed right BEFORE the guard
      //      (the enclosing nested rule supplies the selector context)
      //   b) guarded decl inside a flat rule inside the guard -> twin rule
      //      with the same selector placed before the guard
      //   c) plain decl inside a rule -> legacy declaration before it
      //   d) plain bare decl inside a nested at-rule -> legacy sibling before
      // Modern browsers keep the exact color-mix()/oklab() value; old
      // WebViews take the legacy fallback by source order.
      root.walkDecls((decl) => {
        if (!decl.value.includes("color-mix(")) return;
        const legacy = cmLegacy(decl.value);
        if (legacy === decl.value) return; // unresolvable shape, leave as-is
        const guard = cmGuardOf(decl);
        const parent = decl.parent;
        if (!parent) return;

        const legacySiblingExists = (container, stopNode, selector) => {
          for (const sib of container.nodes || []) {
            if (stopNode && sib === stopNode) break;
            if (sib.type === "decl") {
              if (sib.prop === decl.prop && sib.value === legacy) return true;
            } else if (sib.type === "rule" && selector && sib.selector === selector) {
              if (
                sib.some(
                  (n) => n.type === "decl" && n.prop === decl.prop && n.value === legacy
                )
              )
                return true;
            }
          }
          return false;
        };
        const legacyDecl = () =>
          postcss.decl({ prop: decl.prop, value: legacy, important: decl.important });

        if (guard) {
          const gp = guard.parent;
          if (!gp) return;
          if (parent === guard) {
            // (a) bare decl directly inside the guard
            if (!legacySiblingExists(gp, guard, null)) {
              gp.insertBefore(guard, legacyDecl());
            }
          } else if (parent.type === "rule") {
            // (b) decl inside a rule inside the guard -> twin rule
            let twin = null;
            for (const sib of gp.nodes || []) {
              if (sib === guard) break;
              if (sib.type !== "rule" || sib.selector !== parent.selector) continue;
              if (
                (sib._callLegacyTwin ||
                  sib.some(
                    (n) =>
                      n.type === "decl" &&
                      n.prop === decl.prop &&
                      n.value === legacy
                  )) &&
                sib.some((n) => n.type === "decl" && n.prop === decl.prop)
              ) {
                twin = sib;
                break;
              }
            }
            if (!twin) {
              twin = postcss.rule({ selector: parent.selector });
              twin._callLegacyTwin = true;
              twin.append(legacyDecl());
              gp.insertBefore(guard, twin);
            }
          } else {
            // guard present but odd container: last resort, in-place
            decl.value = legacy;
          }
        } else if (parent.type === "rule") {
          // (c) plain decl in a rule
          const prev = decl.prev();
          if (!(prev && prev.type === "decl" && prev.prop === decl.prop && prev.value === legacy)) {
            parent.insertBefore(decl, legacyDecl());
          }
        } else {
          // (d) plain bare decl inside a nested at-rule
          if (!legacySiblingExists(parent, decl, null)) {
            parent.insertBefore(decl, legacyDecl());
          }
        }
      });

      // ---------- pass 4: translate/scale/rotate props -> universal transform ----------
      const tEntries = new Map(); // key -> { selector, media, extras[] }
      root.walkRules((rule) => {
        if (inKeyframes(rule)) return;
        const decls = (rule.nodes || []).filter((n) => n.type === "decl");
        const t = decls.find((d) => d.prop === "translate");
        const s = decls.find((d) => d.prop === "scale");
        const r = decls.find((d) => d.prop === "rotate");
        if (!t && !s && !r) return;
        const extras = [];
        const addVarExtras = (val, xName, yName) => {
          if (/\bvar\(/.test(val)) return; // original rule already sets the vars
          const parts = val.trim().split(/\s+/);
          extras.push({ prop: xName, value: parts[0] });
          if (yName) extras.push({ prop: yName, value: parts[1] || parts[0] });
        };
        if (t) addVarExtras(t.value, "--tw-translate-x", "--tw-translate-y");
        if (s) addVarExtras(s.value, "--tw-scale-x", "--tw-scale-y");
        if (r && !/\bvar\(/.test(r.value)) extras.push({ prop: "--tw-rotate", value: r.value.trim() });
        const media = mediaChain(rule);
        const key = `${rule.selector}@@${media.join("|")}@@${extras.map((e) => e.prop + ":" + e.value).join(",")}`;
        if (!tEntries.has(key)) tEntries.set(key, { selector: rule.selector, media, extras });
      });
      if (tEntries.size && !ourBlockExists("not (translate: 0 0)")) {
        const sup = postcss.atRule({ name: "supports", params: "not (translate: 0 0)" });
        const byMedia = new Map();
        for (const e of tEntries.values()) {
          const k = e.media.join(" && ");
          if (!byMedia.has(k)) byMedia.set(k, []);
          byMedia.get(k).push(e);
        }
        for (const [k, entries] of byMedia) {
          let parent = sup;
          if (k) {
            const mediaRule = postcss.atRule({ name: "media", params: k });
            sup.append(mediaRule);
            parent = mediaRule;
          }
          for (const e of entries) {
            const r = postcss.rule({ selector: e.selector });
            for (const ex of e.extras) r.append(postcss.decl({ prop: ex.prop, value: ex.value }));
            r.append(postcss.decl({ prop: "transform", value: UNIVERSAL_TRANSFORM }));
            parent.append(r);
          }
        }
        root.append(sup);
      }

      // ---------- pass 5: dvh/svh/lvh -> vh fallbacks ----------
      const dEntries = new Map(); // key -> { selector, media, prop, value }
      root.walkDecls((decl) => {
        if (
          !decl.value.includes("dvh") &&
          !decl.value.includes("svh") &&
          !decl.value.includes("lvh")
        )
          return;
        if (!/^(min-|max-)?(height|width)$/.test(decl.prop)) return;
        if (inKeyframes(decl)) return;
        const rule = decl.parent;
        if (!rule || rule.type !== "rule") return;
        const media = mediaChain(decl);
        const key = `${rule.selector}@@${media.join("|")}@@${decl.prop}`;
        if (!dEntries.has(key)) {
          dEntries.set(key, {
            selector: rule.selector,
            media,
            prop: decl.prop,
            value: decl.value.replace(/(dvh|svh|lvh)/g, "vh"),
          });
        }
      });
      if (dEntries.size && !ourBlockExists("not (height: 1dvh)")) {
        const sup = postcss.atRule({ name: "supports", params: "not (height: 1dvh)" });
        const byMedia = new Map();
        for (const e of dEntries.values()) {
          const k = e.media.join(" && ");
          if (!byMedia.has(k)) byMedia.set(k, []);
          byMedia.get(k).push(e);
        }
        for (const [k, entries] of byMedia) {
          let parent = sup;
          if (k) {
            const mediaRule = postcss.atRule({ name: "media", params: k });
            sup.append(mediaRule);
            parent = mediaRule;
          }
          for (const e of entries) {
            const r = postcss.rule({ selector: e.selector });
            r.append(postcss.decl({ prop: e.prop, value: e.value }));
            parent.append(r);
          }
        }
        root.append(sup);
      }
      // ---------- pass 6: inset shorthands -> physical longhands ----------
      // `inset` / `inset-inline` / `inset-block` (and -start/-end logical
      // props) need Chrome/WebView 87+. Every live / voice-room screen is a
      // `fixed inset-0` / `absolute inset-0` shell — on older WebViews the
      // declaration is DROPPED, the fullscreen overlay loses all four edges
      // and collapses to a shrink-to-fit box (the "transparent / strangely
      // rendered / nothing visible" bug on Android 7-9 WebViews).
      // Physical longhands have identical semantics (app is LTR) and work
      // everywhere, so this is a FULL replacement, not a twin rule.
      // Idempotent: after rewriting, no inset-* prop remains to match again.
      const splitTopLevel = (value) => {
        const parts = [];
        let depth = 0;
        let cur = "";
        for (const ch of value) {
          if (ch === "(") depth++;
          else if (ch === ")") depth--;
          if (/\s/.test(ch) && depth === 0) {
            if (cur) parts.push(cur);
            cur = "";
          } else {
            cur += ch;
          }
        }
        if (cur) parts.push(cur);
        return parts;
      };
      const expandInset = (prop, value) => {
        const v = value.trim();
        if (prop === "inset") {
          const p = splitTopLevel(v);
          let t, r, b, l;
          if (p.length === 1) [t, r, b, l] = [p[0], p[0], p[0], p[0]];
          else if (p.length === 2) [t, r, b, l] = [p[0], p[1], p[0], p[1]];
          else if (p.length === 3) [t, r, b, l] = [p[0], p[1], p[2], p[1]];
          else if (p.length === 4) [t, r, b, l] = p;
          else return null;
          return [["top", t], ["right", r], ["bottom", b], ["left", l]];
        }
        if (prop === "inset-inline") {
          const p = splitTopLevel(v);
          if (p.length === 1) return [["left", p[0]], ["right", p[0]]];
          if (p.length === 2) return [["left", p[0]], ["right", p[1]]];
          return null;
        }
        if (prop === "inset-block") {
          const p = splitTopLevel(v);
          if (p.length === 1) return [["top", p[0]], ["bottom", p[0]]];
          if (p.length === 2) return [["top", p[0]], ["bottom", p[1]]];
          return null;
        }
        if (prop === "inset-inline-start") return [["left", v]];
        if (prop === "inset-inline-end") return [["right", v]];
        if (prop === "inset-block-start") return [["top", v]];
        if (prop === "inset-block-end") return [["bottom", v]];
        return null;
      };
      root.walkDecls((decl) => {
        const map = expandInset(decl.prop, decl.value);
        if (!map) return;
        const parent = decl.parent;
        if (!parent) return;
        for (const [p, v] of map) {
          parent.insertBefore(decl, postcss.decl({ prop: p, value: v, important: decl.important }));
        }
        decl.remove();
      });

      // ---------- pass 7: max()/min() containing env() -> literal twins ----------
      // `padding: max(env(safe-area-inset-top), 12px)` needs BOTH env()
      // (Chrome 69+) and max()/min() (Chrome 79+). On older WebViews the whole
      // declaration is dropped (notch/safe-area padding vanishes, headers hug
      // the status bar). We resolve each max()/min() expression that contains
      // env() to its literal non-env argument and emit the result as a twin
      // declaration placed right BEFORE the modern one — old browsers take
      // the twin by source order, modern browsers override it with the
      // env-aware value. Idempotent: the twin contains no max()/env(), so
      // it never matches again; the dedupe check guards re-runs.
      const resolveMaxMin = (value) => {
        if (!/\b(max|min)\(/.test(value) || !/\benv\(/.test(value)) return null;
        let changed = false;
        let out = "";
        let i = 0;
        while (i < value.length) {
          const rest = value.slice(i);
          const m = rest.match(/^(.*?)(\b(?:max|min)\()/);
          if (!m) {
            out += rest;
            break;
          }
          out += m[1];
          const openAt = i + m[1].length;
          // find the matching close paren of this max()/min(
          let depth = 1;
          let j = openAt + m[2].length;
          while (j < value.length && depth > 0) {
            if (value[j] === "(") depth++;
            else if (value[j] === ")") depth--;
            j++;
          }
          if (depth !== 0) {
            // unbalanced — leave the rest untouched
            out += value.slice(openAt);
            break;
          }
          const inner = value.slice(openAt + m[2].length, j - 1);
          if (!/\benv\(/.test(inner)) {
            // no env() here — keep the expression as-is
            out += value.slice(openAt, j);
          } else {
            const fn = m[2] === "max(" ? "max" : "min";
            const args = [];
            let d2 = 0;
            let cur = "";
            for (const ch of inner) {
              if (ch === "(") d2++;
              else if (ch === ")") d2--;
              if (ch === "," && d2 === 0) {
                args.push(cur);
                cur = "";
              } else {
                cur += ch;
              }
            }
            if (cur) args.push(cur);
            const plain = args.map((a) => a.trim()).filter((a) => a && !/\benv\(/.test(a));
            if (!plain.length) {
              out += value.slice(openAt, j);
            } else {
              // choose the numerically largest/smallest plain length arg
              // when they are all simple lengths, else the first plain arg.
              const len = (a) => {
                const mm = a.match(/^([+-]?\d*\.?\d+)(px|rem|em|vw|vh|%)$/);
                return mm ? [parseFloat(mm[1]), mm[2]] : null;
              };
              let pick = plain[0];
              const lens = plain.map(len);
              if (lens.every(Boolean)) {
                const sameUnit = lens.every((x) => x[1] === lens[0][1]);
                if (sameUnit) {
                  const vals = plain.map((a, idx) => lens[idx][0]);
                  const best = fn === "max" ? Math.max(...vals) : Math.min(...vals);
                  pick = plain[vals.indexOf(best)];
                }
              }
              out += pick;
              changed = true;
            }
          }
          i = j;
        }
        return changed ? out : null;
      };
      root.walkDecls((decl) => {
        if (!/\b(max|min)\(/.test(decl.value) || !/\benv\(/.test(decl.value)) return;
        if (inKeyframes(decl)) return;
        const fallback = resolveMaxMin(decl.value);
        if (!fallback) return;
        const parent = decl.parent;
        if (!parent) return;

        // IMPORTANT: the twin must live in a SEPARATE RULE placed right
        // before the original rule. Next.js minifies with cssnano, whose
        // discard-overridden step deletes "redundant" declarations that are
        // overridden later IN THE SAME RULE — a same-rule twin like
        // `padding-top:7px;padding-top:max(env(...),7px)` would be stripped.
        // A preceding twin rule keeps the cascade (the modern rule still wins
        // on modern browsers) and survives minification.
        if (parent.type === "rule") {
          const container = parent.parent;
          if (!container) return;
          const twinDecl = postcss.decl({ prop: decl.prop, value: fallback, important: decl.important });
          // reuse an existing twin rule we created earlier for this selector
          const prev = parent.prev();
          if (
            prev &&
            prev.type === "rule" &&
            prev.selector === parent.selector &&
            prev._callEnvTwin &&
            prev.some((n) => n.type === "decl" && n.prop === decl.prop && n.value === fallback)
          ) {
            return;
          }
          const twin = postcss.rule({ selector: parent.selector });
          twin._callEnvTwin = true;
          twin.append(twinDecl);
          container.insertBefore(parent, twin);
        } else {
          // bare declaration (inside a nested at-rule) — plain sibling twin
          const prev = decl.prev();
          if (prev && prev.type === "decl" && prev.prop === decl.prop && prev.value === fallback) return;
          parent.insertBefore(decl, postcss.decl({ prop: decl.prop, value: fallback, important: decl.important }));
        }
      });
    },
  };
}
legacyCompat.postcss = true;

module.exports = legacyCompat;
