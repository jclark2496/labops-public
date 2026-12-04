"""0.9.2 Manage tab: one status card, real settings with their state, software, then accounts.

The demo preview has no live guest, so the guest-setup answer is supplied at the network layer. The
lab-bench options come from the real server; they are only made selectable for connected guests."""
import json
import re
import unittest

from playwright.sync_api import sync_playwright

from tests.shots import shots
from tests.test_library_media import MediaBrowserTests, ROOT

NOW = '2026-12-03T19:10:00Z'


def guest_setup(vmid, *, os='windows', os_source='proxmox', running=True, signin='saved', trust='confirmed-certificate', verified=True, address='192.0.2.21'):
    ready = running and bool(address) and signin == 'saved' and trust != 'none'
    linux = os == 'linux'
    state = {
        'targetType': 'vm', 'targetId': vmid, 'authorization': {'source': 'management', 'state': 'authorized'}, 'running': running,
        'address': {'state': 'resolved', 'value': address, 'source': 'guest-agent', 'candidates': [{'value': address, 'source': 'guest-agent'}], 'discovery': 'available', 'observedAt': NOW}
        if running else {'state': 'not-running', 'value': None, 'source': None, 'candidates': [], 'discovery': 'not-running'},
        'os': {'value': os, 'source': os_source},
        'signIn': {'state': signin, 'updatedAt': NOW if signin == 'saved' else None},
        'trust': {'mode': trust, 'fingerprint': 'AB12' * 16 if trust != 'none' else None, 'confirmedAt': NOW if trust != 'none' else None,
                  **({'ssh': 'SHA256:Zt8mXq1pV0a3Yw5nLr9eKd2Cb7HfUo4JgTsAi6Nx8Pk'} if linux and trust != 'none' else {})},
        'lastCheck': {'at': NOW, 'address': address, 'connection': {'state': 'trusted', 'at': NOW}, 'signIn': {'state': 'accepted' if verified else 'not-checked'}}
        if running and trust != 'none' and signin == 'saved' else None,
        'winrmSetupRunning': False, 'reviewToken': 't' * 16,
        'endpoint': {'address': address, 'port': 22 if linux else 5986, 'protocol': 'ssh' if linux else 'winrm-https'} if running else None,
        'canEnableWinrm': False, 'ready': ready, 'softwareAvailable': ready and not linux, 'canReadAccounts': ready and verified,
    }
    if not linux:
        state.update({'verification': {'state': 'verified' if verified else 'unchecked', 'at': NOW if verified else None, 'reason': None}, 'machineIdentified': True, 'accounts': None})
    return state


ITEMS = [
    {'id': 'wireshark-44', 'name': 'Wireshark 4.4', 'os': 'windows', 'artifactUrl': 'https://example.org/wireshark.exe', 'sha256': 'a' * 64,
     'addedAt': '2026-12-02T15:00:00Z', 'installKind': 'exe', 'useAs': None, 'source': 'browser'},
    {'id': 'nmap-linux', 'name': 'nmap (Linux)', 'os': 'linux', 'artifactUrl': 'https://example.org/nmap.deb', 'sha256': 'c' * 64,
     'addedAt': '2026-12-02T15:10:00Z', 'installKind': 'deb', 'useAs': None, 'source': 'browser'},
]


class Manage092Tests(MediaBrowserTests):
    def test_add_media_from_the_catalog_and_a_url_in_preview(self):
        pass  # Covered by MediaBrowserTests; this class checks the 0.9.2 Manage tab.

    def open(self, playwright, vmid=201, connected=True, recorded=None, **guest):
        browser = playwright.chromium.launch(headless=True)
        page = browser.new_page(viewport={'width': 1440, 'height': 1000})
        self.errors, self.calls = [], []
        page.on('pageerror', lambda error: self.errors.append(str(error)))
        state = guest_setup(vmid, **guest)

        def guest_route(route):
            if route.request.method == 'GET':
                return route.fulfill(status=200, content_type='application/json', body=json.dumps(state))
            self.calls.append((route.request.method, route.request.url.split('/api')[-1], route.request.post_data))
            if route.request.method == 'PUT' and str(route.request.url).endswith('/guest-setup/os'):
                state['os'] = {'value': json.loads(route.request.post_data)['os'], 'source': 'chosen'}
            route.fulfill(status=200, content_type='application/json', body=json.dumps(state))

        def bench_route(route):
            data = route.fetch().json()
            for group in data['groups']:
                for option in group['options']:
                    if connected and option['state'] in ('credential-required', 'disabled', 'target-denied'):
                        option['state'], option['selectable'] = 'available', True
                    if option['id'] == 'signed-in' and recorded is not None:
                        option['applied'], option['recorded'] = recorded, True
            if connected:
                data['deployment'].update(available=True, state='ready', label='Review & deploy')
            route.fulfill(status=200, content_type='application/json', body=json.dumps(data))

        def installers_route(route):
            data = route.fetch().json()
            data['items'] = ITEMS
            route.fulfill(status=200, content_type='application/json', body=json.dumps(data))
        page.route(f'**/vms/{vmid}/guest-setup**', guest_route)
        page.route('**/lab-bench/options*', bench_route)
        page.route('**/settings/installers', installers_route)
        page.goto(self.origin)
        page.locator('#username').fill(self.username)
        page.locator('#password').fill(self.password)
        page.locator('#loginButton').click()
        page.locator('#loginButton').wait_for(state='hidden')
        page.locator('.nav-link[data-view="library"]').wait_for(state='visible')
        page.wait_for_load_state('networkidle')
        page.goto(f'{self.origin}/#/lab/vm/{vmid}/guest')
        page.locator('#guestSetupSteps').wait_for()
        # Settings (or the Linux note) arrive after the lab-bench options load; wait for them, then let renders settle.
        page.wait_for_function("document.querySelector('#guestSettings .setting, #guestSettings .setting-note')", timeout=20000)
        page.wait_for_timeout(800)
        return browser, page

    def test_a_ready_machine_is_one_calm_card_then_settings_software_accounts(self):
        folder = shots()
        with sync_playwright() as playwright:
            browser, page = self.open(playwright)
            card = page.locator('#guestSetupSteps')
            self.assertEqual(card.get_attribute('data-state'), 'ready')
            self.assertIn('Ready to manage', card.locator('h3').inner_text())
            self.assertIn('Windows · reached over WinRM · 192.0.2.21', card.locator('.status-line').inner_text().replace('\u00a0', ' '))
            # No wall of checks: no step rows, no check marks, details closed.
            self.assertEqual(page.locator('#sheet .row.step').count(), 0)
            self.assertNotIn('✓', page.locator('#sheet').inner_text())
            self.assertFalse(page.locator('#guestConnectionDetails').evaluate('el => el.open'))
            self.assertNotIn('be able to change', page.locator('#sheet').inner_text())
            # Order: status, Settings, Software, Accounts.
            tops = [page.locator(sel).bounding_box()['y'] for sel in ('#guestSetupSteps', '#guestSettings', '#targetSoftware', '#vmAccounts')]
            self.assertEqual(tops, sorted(tops))
            # The server's four groups, named as sections.
            titles = page.locator('details[data-bench-group] > summary h4').all_inner_texts()
            self.assertEqual(titles, ['Setup', 'OS settings', 'Attack readiness', 'Demo polish'])
            self.assertEqual(page.locator('details[data-bench-group][open]').count(), 2)
            # Rows say what they know instead of promising a list.
            self.assertGreaterEqual(page.locator('.setting [data-setting-state]').count(), 10)
            self.assertEqual(page.locator('[data-setting-state="rdp"]').inner_text(), 'Not checked yet')
            self.assertTrue(page.locator('#labBenchDeploy').is_disabled())
            self.assertIn('Nothing selected', page.locator('#labBenchReviewDetail').inner_text())
            page.screenshot(path=str(folder / 'manage-092-ready.png'))
            self.assertEqual(self.errors, [])
            browser.close()

    def test_connection_details_keep_the_secondary_actions_reachable(self):
        with sync_playwright() as playwright:
            browser, page = self.open(playwright)
            page.locator('#guestConnectionDetails > summary').click()
            details = page.locator('#guestConnectionDetails').inner_text()
            for text in ('Management', 'Covers this instance', 'Windows, reported by Proxmox', 'WinRM (HTTPS, port 5986)', '192.0.2.21', 'Certificate', 'Confirmed', 'Sign-in', 'accepted by Windows'):
                self.assertIn(text, details)
            for label in ('Forget certificate', 'Edit sign-in', 'Check connection', 'Verify again'):
                self.assertTrue(page.locator('#guestConnectionDetails').get_by_role('button', name=label).is_visible(), label)
            self.assertEqual(page.locator('#guestConnectionDetails [data-guest-os]').count(), 0)
            self.assertEqual(self.errors, [])
            browser.close()

    def test_linux_is_stated_plainly_and_never_mentions_winrm(self):
        with sync_playwright() as playwright:
            browser, page = self.open(playwright, os='linux', trust='ssh-host-key')
            status = page.locator('#guestSetupSteps')
            text = status.inner_text().replace('\u00a0', ' ')
            self.assertIn('Linux · reached over SSH · 192.0.2.21', text)
            self.assertNotIn('WinRM', text)
            self.assertNotIn('Windows guest', page.locator('#sheet').inner_text())
            self.assertEqual(status.locator('button[data-guest-os]').count(), 0)
            page.locator('#guestConnectionDetails > summary').click()
            details = page.locator('#guestConnectionDetails').inner_text()
            self.assertIn('Host key', details)
            self.assertIn('SSH (port 22)', details)
            self.assertIn('Forget host key', details)
            self.assertNotIn('WinRM', details)
            self.assertNotIn('Certificate', details)
            # Windows-only settings are not offered; software is limited to what runs on Linux.
            self.assertEqual(page.locator('details[data-bench-group]').count(), 0)
            self.assertIn("don’t apply to a Linux machine", page.locator('#guestSettings').inner_text())
            software = page.locator('#targetSoftware').inner_text()
            self.assertIn('nmap (Linux)', software)
            self.assertNotIn('Wireshark', software)
            self.assertNotIn('Chrome', software)
            self.assertEqual(self.errors, [])
            browser.close()

    def test_wrong_os_override_sets_the_other_system(self):
        with sync_playwright() as playwright:
            browser, page = self.open(playwright, os_source='default')
            seen = []
            page.on('request', lambda request: seen.append((request.method, request.url.split('/api')[-1], request.post_data)))
            button = page.locator('#guestSetupSteps .status-line button[data-guest-os]')
            self.assertEqual(button.count(), 1)
            self.assertEqual(button.get_attribute('data-guest-os'), 'linux')
            self.assertIn('This isn’t Windows?', button.inner_text())
            self.assertIn('Windows (assumed)', page.locator('#guestSetupSteps .status-line').inner_text().replace('\u00a0', ' '))
            def os_puts():
                return [row for row in seen + self.calls if row[0] == 'PUT' and str(row[1]).endswith('/guest-setup/os')]
            button.click()
            dialog = page.locator('#actionDialog')
            dialog.wait_for()
            text = dialog.inner_text()
            self.assertIn('build-runner', text)
            self.assertIn('VM 201', text)
            self.assertIn('Linux', text)
            self.assertFalse(os_puts())
            dialog.get_by_role('button', name='Use Linux').click()
            for _ in range(50):
                if os_puts():
                    break
                page.wait_for_timeout(100)
            self.assertTrue(any(body and json.loads(body) == {'os': 'linux'} for _, _, body in os_puts()), (seen, self.calls))
            # The PUT result is applied to the sheet immediately; wait for the dialog to close
            # and for the switched control (data-guest-os becomes the way back to Windows).
            dialog.wait_for(state='hidden')
            page.locator('#guestSetupSteps .status-line button[data-guest-os="windows"]').wait_for()
            line = page.locator('#guestSetupSteps .status-line').inner_text().replace('\u00a0', ' ')
            self.assertTrue(line.startswith('Linux'), line)
            self.assertIn('This isn’t Linux?', line)
            self.assertEqual(self.errors, [])
            browser.close()

    def test_a_stopped_machine_locks_settings_with_one_banner_and_the_next_action(self):
        with sync_playwright() as playwright:
            browser, page = self.open(playwright, vmid=202, running=False, address=None, verified=False, connected=False)
            card = page.locator('#guestSetupSteps')
            self.assertEqual(card.get_attribute('data-state'), 'needs')
            self.assertIn('Machine is stopped', card.locator('h3').inner_text())
            self.assertTrue(card.get_by_role('button', name='Start').is_visible())
            self.assertEqual(page.locator('.status-lock').count(), 1)
            self.assertIn('unlock once this machine is connected', card.inner_text())
            self.assertEqual(page.locator('#labBenchDeploy').count(), 0)
            switches = page.locator('#guestSettings .setting input[type=checkbox]')
            self.assertGreater(switches.count(), 5)
            self.assertTrue(all(switches.nth(i).is_disabled() for i in range(switches.count())))
            self.assertEqual(page.locator('#guestSettings [aria-disabled="true"]').count(), 1)
            self.assertEqual(self.errors, [])
            browser.close()

    def test_a_missing_sign_in_names_the_one_thing_to_do(self):
        with sync_playwright() as playwright:
            browser, page = self.open(playwright, signin='missing', verified=False, connected=False)
            card = page.locator('#guestSetupSteps')
            self.assertIn('No sign-in saved', card.locator('h3').inner_text())
            self.assertTrue(card.get_by_role('button', name='Choose sign-in').is_visible())
            self.assertEqual(card.locator('.row.step').count(), 1)
            self.assertTrue(all(page.locator('#guestSettings input[type=checkbox]').nth(i).is_disabled() for i in range(page.locator('#guestSettings input[type=checkbox]').count())))
            self.assertEqual(self.errors, [])
            browser.close()

    def test_unverified_windows_sign_in_asks_for_a_check_but_settings_stay_available(self):
        with sync_playwright() as playwright:
            browser, page = self.open(playwright, verified=False)
            card = page.locator('#guestSetupSteps')
            self.assertIn('Sign-in not verified', card.locator('h3').inner_text())
            self.assertTrue(card.get_by_role('button', name='Verify Windows sign-in').is_visible())
            self.assertTrue(page.locator('[data-bench-outcome="rdp"]').is_enabled())
            browser.close()

    def test_selecting_settings_counts_them_and_clear_resets(self):
        with sync_playwright() as playwright:
            browser, page = self.open(playwright)
            page.locator('[data-bench-group="os"] .switch', has=page.locator('[data-bench-outcome="rdp"]')).click()
            page.locator('[data-bench-group="os"] .switch', has=page.locator('[data-bench-outcome="firewall"]')).click()
            self.assertEqual(page.locator('#labBenchDeploy').inner_text(), 'Apply selected (2)')
            self.assertEqual(page.locator('#labBenchDeploy').is_enabled(), True)
            self.assertIn('2 settings selected', page.locator('#labBenchReviewDetail').inner_text())
            self.assertEqual(page.locator('[data-bench-group="os"] .fold-count').inner_text(), '2 selected')
            page.locator('[data-bench-clear]').click()
            self.assertEqual(page.locator('#labBenchDeploy').inner_text(), 'Apply selected')
            self.assertTrue(page.locator('#labBenchDeploy').is_disabled())
            page.locator('[data-bench-group="os"] .switch', has=page.locator('[data-bench-outcome="rdp"]')).click()
            page.locator('#labBenchDeploy').click()
            self.assertIn('Apply 1 change to', page.locator('#actionDialog').inner_text())
            self.assertEqual(self.errors, [])
            browser.close()

    def test_apply_bar_stays_in_settings_and_does_not_cover_software(self):
        with sync_playwright() as playwright:
            browser, page = self.open(playwright)
            bar = page.locator('#guestSettings .apply-bar')
            self.assertTrue(bar.is_visible())
            self.assertEqual(page.evaluate("getComputedStyle(document.querySelector('#guestSettings .apply-bar')).position"), 'static')
            software = page.locator('#targetSoftware')
            software.scroll_into_view_if_needed()
            overlap = page.evaluate("""() => {
              const bar = document.querySelector('#guestSettings .apply-bar').getBoundingClientRect();
              const soft = document.querySelector('#targetSoftware').getBoundingClientRect();
              const x = Math.min(bar.right, soft.right) - Math.max(bar.left, soft.left);
              const y = Math.min(bar.bottom, soft.bottom) - Math.max(bar.top, soft.top);
              return x > 1 && y > 1;
            }""")
            self.assertFalse(overlap)
            # Selecting settings must not bring a floating bar back.
            page.locator('[data-bench-group="os"] .switch', has=page.locator('[data-bench-outcome="rdp"]')).click()
            self.assertEqual(page.evaluate("getComputedStyle(document.querySelector('#guestSettings .apply-bar')).position"), 'static')
            self.assertEqual(self.errors, [])
            browser.close()

    def test_setting_state_comes_from_what_labops_recorded_not_a_guess(self):
        with sync_playwright() as playwright:
            browser, page = self.open(playwright, recorded=True)
            page.locator('[data-bench-group="demo"] > summary').click()
            self.assertEqual(page.locator('[data-setting-state="signed-in"]').inner_text(), 'On')
            states = page.evaluate("""() => {
              const opt = (id) => state.labBench.groups.flatMap(g => g.options).find(o => o.id === id);
              const task = (outcome, ids) => ({ operation: 'lab-bench-configure', vmid: 201, state: 'complete', outcome, selectedOptions: ids, createdAt: '2026-12-03T10:00:00Z', updatedAt: new Date().toISOString() });
              state.tasks = [task('ok', ['rdp']), task('failed', ['firewall'])];
              return [benchOptionState(opt('rdp'), 201), benchOptionState(opt('firewall'), 201), benchOptionState(opt('uac'), 201), benchOptionState({ offAction: 'x', applied: false, recorded: true }, 201), benchOptionState({ offAction: 'x', applied: false }, 201)];
            }""")
            self.assertEqual(states[0]['text'], 'Applied just now')
            self.assertEqual(states[1], {'tone': 'failed', 'text': 'Last run failed'})
            self.assertEqual(states[2]['text'], 'Not checked yet')
            self.assertEqual(states[3]['text'], 'Off')
            self.assertEqual(states[4]['text'], 'Not checked yet')
            browser.close()

    def test_your_own_installers_run_from_here_with_this_machine_chosen(self):
        with sync_playwright() as playwright:
            browser, page = self.open(playwright)
            software = page.locator('#targetSoftware')
            self.assertIn('Wireshark 4.4', software.inner_text())
            self.assertNotIn('nmap', software.inner_text())
            software.get_by_role('button', name='Install…').last.click()
            page.locator('#installMachine').wait_for()
            self.assertEqual(page.locator('#installMachine').input_value(), '201')
            self.assertEqual(self.errors, [])
            browser.close()


class Manage092SourceTests(unittest.TestCase):
    def test_new_styles_only_use_focus_visible(self):
        css = (ROOT / 'nginx/html/shared.css').read_text()
        block = css[css.index('Manage tab (0.9.2)'):]
        self.assertIsNone(re.search(r':focus(?!-visible)', block))

    def test_the_old_prose_list_and_check_marks_are_gone(self):
        script = (ROOT / 'nginx/html/shared.js').read_text()
        self.assertNotIn('What you’ll be able to change', script)
        self.assertNotIn('class="mark ${done', script)
        self.assertNotIn('`${osName} guest`', script)
        self.assertIn('This isn’t', script)
        self.assertIn('confirmGuestOs', script)
        self.assertNotIn('Wrong OS? Use', script)


if __name__ == '__main__':
    unittest.main()
