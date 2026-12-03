"""Render the Library proposal panes inside the real app shell (demo preview) and save screenshots.
usage: python3 shoot.py BASE_URL OUT_DIR"""
import sys
from pathlib import Path
from playwright.sync_api import sync_playwright
here = Path(__file__).parent
base, out = sys.argv[1].rstrip('/'), Path(sys.argv[2])
css, js = (here / 'proposal.css').read_text(), (here / 'panes.js').read_text()
jobs = [('templates', 'light'), ('os', 'light'), ('software', 'light'), ('first', 'light'), ('os', 'dark'), ('templates', 'dark')]
with sync_playwright() as p:
    b = p.chromium.launch(headless=True)
    page = b.new_page(viewport={'width': 1440, 'height': 1000})
    page.goto(base + '/')
    if page.locator('#authDialog').is_visible():
        page.locator('#authDialog input[type=text]').first.fill('preview-owner')
        page.locator('#authDialog input[type=password]').first.fill('preview-shot-password-1')
        page.locator('#authDialog button.btn-primary').first.click()
    page.locator('.rail [data-view="library"]').click(); page.wait_for_timeout(1000)
    page.add_style_tag(content=css); page.add_script_tag(content=js)
    for pane, theme in jobs:
        page.evaluate("([pane, theme]) => { document.documentElement.dataset.theme = theme; const el = document.querySelector('#library'); el.classList.add('libx'); el.innerHTML = LIBX.render(pane); }", [pane, theme])
        page.mouse.click(5, 990); page.wait_for_timeout(400)
        name = f'lib-proposal-{pane}' + ('-dark' if theme == 'dark' else '') + '.png'
        page.screenshot(path=str(out / name), full_page=True); print(name)
    b.close()
