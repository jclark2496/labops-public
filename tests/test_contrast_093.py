"""WCAG AA contrast for key text in light and dark themes (HER-30)."""
import os
import re
import unittest

from playwright.sync_api import sync_playwright

from tests.test_library_media import MediaBrowserTests, ROOT

MEASURE = r'''() => {
  const lin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
  const lum = ([r, g, b]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  const parse = (c) => {
    const m = String(c).match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([0-9.]+))?\)/);
    return m ? [+m[1], +m[2], +m[3], m[4] === undefined ? 1 : +m[4]] : null;
  };
  const composite = (fg, bg) => {
    const a = fg[3];
    return [fg[0] * a + bg[0] * (1 - a), fg[1] * a + bg[1] * (1 - a), fg[2] * a + bg[2] * (1 - a), 1];
  };
  const backgroundOf = (el) => {
    const layers = [];
    for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
      const p = parse(getComputedStyle(n).backgroundColor);
      if (p && p[3] > 0) layers.unshift(p);
    }
    let acc = parse(getComputedStyle(document.body).backgroundColor) || [255, 255, 255, 1];
    acc[3] = 1;
    for (const p of layers) acc = composite(p, acc);
    return acc;
  };
  const visible = (el) => {
    const st = getComputedStyle(el);
    if (st.visibility === "hidden" || st.display === "none" || Number(st.opacity) === 0) return false;
    if (el.closest(".sr-only, [hidden], [aria-hidden='true']")) return false;
    const r = el.getBoundingClientRect();
    return r.width >= 1 && r.height >= 1;
  };
  const textOf = (el) => {
    if (el.matches("input, textarea") && (el.placeholder || el.value)) return (el.value || el.placeholder || "").trim();
    return (el.innerText || el.textContent || "").trim();
  };
  const sel = [
    "h1", "h2", "h3", "h4", "p", "a", "button", "label", "summary", "strong", "small",
    "dt", "dd", "li", ".chip", ".lede", ".muted", ".dp-headline h2", ".dp-sub", ".dp-cd-n",
    ".dp-cnt", ".dp-chip", ".dp-strip-name", ".dp-strip-meta", ".dp-lbl", ".dp-search input",
    ".status-line", ".section-head p", ".menu-item", ".menu-label", ".release-notes p",
    ".release-notes li", ".modal h2", ".nav-link", "input:not([type=checkbox]):not([type=radio]):not([type=hidden])",
  ].join(",");
  const seen = new Set();
  const out = [];
  for (const el of document.querySelectorAll(sel)) {
    if (!visible(el) || el.disabled || el.closest("[disabled], [aria-disabled='true']")) continue;
    const text = textOf(el);
    if (text.length < 2) continue;
    // Prefer the deepest text node owner so a parent heading doesn't also report a child's colour.
    if (el.closest("svg")) continue;
    const st = getComputedStyle(el);
    let fg = parse(st.color);
    if (!fg) continue;
    const bg = backgroundOf(el);
    if (fg[3] < 1) fg = composite(fg, bg);
    const ratio = (Math.max(lum(fg), lum(bg)) + 0.05) / (Math.min(lum(fg), lum(bg)) + 0.05);
    const fontSize = parseFloat(st.fontSize);
    const bold = Number(st.fontWeight) >= 700;
    const large = fontSize >= 24 || (bold && fontSize >= 18.66);
    const min = large ? 3 : 4.5;
    const key = text.slice(0, 80) + "@" + Math.round(el.getBoundingClientRect().top) + "x" + Math.round(el.getBoundingClientRect().left);
    if (seen.has(key)) continue;
    seen.add(key);
    if (ratio + 1e-6 < min) {
      out.push({
        text: text.slice(0, 80),
        ratio: Math.round(ratio * 100) / 100,
        min,
        fg: "rgb(" + fg.slice(0, 3).map(n => Math.round(n)).join(",") + ")",
        bg: "rgb(" + bg.slice(0, 3).map(n => Math.round(n)).join(",") + ")",
        tag: el.tagName.toLowerCase() + (el.className && typeof el.className === "string" ? "." + el.className.trim().split(/\s+/).slice(0, 3).join(".") : ""),
      });
    }
  }
  return out;
}'''

PAGES = [
    ("simulations", "/#/simulations", "#simulations, #simDpCard, .dp-redesign"),
    ("lab", "/#/lab", "#lab, h1"),
    ("library-software", "/#/library/software", "#library"),
    ("library-os", "/#/library/os", "#library"),
    ("activity", "/#/activity", "#activity, h1"),
    ("system", "/#/system", "#system, h1, h2"),
]


class Contrast093Tests(MediaBrowserTests):
    def test_add_media_from_the_catalog_and_a_url_in_preview(self):
        pass

    def setUp(self):
        os.environ["LABOPS_PREVIEW_SYNTHETIC"] = "true"
        self.addCleanup(os.environ.pop, "LABOPS_PREVIEW_SYNTHETIC", None)
        super().setUp()

    def open(self, playwright, theme):
        browser = playwright.chromium.launch(headless=True)
        page = browser.new_page(viewport={"width": 1440, "height": 1000}, color_scheme=theme)
        self.errors = []
        page.on("pageerror", lambda error: self.errors.append(str(error)))
        page.goto(self.origin)
        page.locator("#username").fill(self.username)
        page.locator("#password").fill(self.password)
        page.locator("#loginButton").click()
        page.locator("#loginButton").wait_for(state="hidden")
        page.locator('.nav-link[data-view="library"]').wait_for(state="visible")
        page.wait_for_load_state("networkidle")
        return browser, page

    def test_key_text_meets_wcag_aa_in_both_themes(self):
        failures = []
        with sync_playwright() as playwright:
            for theme in ("dark", "light"):
                browser, page = self.open(playwright, theme)
                self.assertEqual(page.evaluate("() => document.documentElement.dataset.theme"), theme)
                for name, path, ready in PAGES:
                    page.goto(self.origin + path)
                    try:
                        page.locator(ready.split(",")[0].strip()).wait_for(timeout=15000)
                    except Exception:
                        pass
                    page.wait_for_timeout(1200)
                    bad = page.evaluate(MEASURE)
                    for row in bad:
                        failures.append(f"{theme} {name}: {row['ratio']} < {row['min']} {row['tag']} {row['fg']} on {row['bg']} “{row['text']}”")
                # What's new, if the button is there
                page.goto(self.origin + "/#/system")
                page.wait_for_timeout(1000)
                btn = page.locator("[data-whats-new]").first
                if btn.count():
                    btn.click()
                    page.locator("#whatsNewTitle").wait_for()
                    page.wait_for_timeout(600)
                    for row in page.evaluate(MEASURE):
                        failures.append(f"{theme} whats-new: {row['ratio']} < {row['min']} {row['tag']} {row['fg']} on {row['bg']} “{row['text']}”")
                    page.keyboard.press("Escape")
                page.locator("#navBtn").click()
                page.wait_for_timeout(300)
                for row in page.evaluate(MEASURE):
                    if "menu" in row["tag"] or row["tag"].startswith("button.menu") or "account" in row["text"].lower():
                        failures.append(f"{theme} menu: {row['ratio']} < {row['min']} {row['tag']} {row['fg']} on {row['bg']} “{row['text']}”")
                self.assertEqual(self.errors, [], self.errors)
                browser.close()
        self.assertEqual(failures, [], "\n".join(failures))

    def test_detect_pack_uses_theme_tokens_not_a_light_only_palette(self):
        css = (ROOT / "nginx/html/shared.css").read_text()
        self.assertIn(".dp-redesign{--dp-ink:var(--text)", css.replace("\n", ""))
        self.assertNotIn("--dp-ink:#2B2D33", css)
        self.assertNotIn("#F1F2F6", css)
        self.assertRegex(css, r":root\[data-theme=\"dark\"\][^}]*--line-strong:#7e8199")


if __name__ == "__main__":
    unittest.main()
