"""0.9.1 Library: every row opens a panel, duplicate drivers are one row, deleting is guarded, and Software has real rows."""
import json
import os
import unittest

from playwright.sync_api import sync_playwright

from tests.test_library_media import MediaBrowserTests
from tests.shots import shots

TENANT = '00000000-0000-4000-8000-0000000000aa'
CATALOG = {
    'connected': True, 'tenantId': TENANT, 'status': 'ready', 'checkedAt': '2026-12-03T10:30:00Z', 'problem': None,
    'installers': [{'platform': 'windows', 'type': 'computer', 'supportedProducts': ['coreAgent', 'interceptX']},
                   {'platform': 'windows', 'type': 'server', 'supportedProducts': ['coreAgent', 'mtr']},
                   {'platform': 'linux', 'type': 'server', 'supportedProducts': ['coreAgent', 'xdr']}],
    'licensedProducts': ['coreAgent'],
    'licenses': {'status': 'ready', 'products': [{'name': 'Intercept X Advanced with XDR'}, {'name': 'Sophos NDR'}]},
}


class Library091Tests(MediaBrowserTests):
    def setUp(self):
        # The synthetic Sophos tenant is what the Settings page shows; the catalog itself is answered below.
        os.environ['LABOPS_PREVIEW_SYNTHETIC'] = 'true'
        self.addCleanup(os.environ.pop, 'LABOPS_PREVIEW_SYNTHETIC', None)
        super().setUp()

    def test_add_media_from_the_catalog_and_a_url_in_preview(self):
        pass  # Covered by MediaBrowserTests; this class checks the 0.9.1 panels.

    def open(self, playwright, route_sophos=False):
        browser = playwright.chromium.launch(headless=True)
        page = browser.new_page(viewport={'width': 1440, 'height': 1000})
        self.errors = []
        page.on('pageerror', lambda error: self.errors.append(str(error)))
        if route_sophos:
            page.route('**/sophos/installers*', lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps(CATALOG)))
        page.goto(self.origin)
        page.locator('#username').fill(self.username)
        page.locator('#password').fill(self.password)
        page.locator('#loginButton').click()
        page.locator('#loginButton').wait_for(state='hidden')
        page.locator('.nav-link[data-view="library"]').wait_for(state='visible')
        page.wait_for_load_state('networkidle')
        return browser, page

    def test_media_usage_and_delete_are_guarded_by_the_server(self):
        with sync_playwright() as playwright:
            browser, page = self.open(playwright)
            usage = page.evaluate("api('/media/usage')")
            users = usage['usage']['iso-library:iso/virtio-win-0.1.262.iso']
            self.assertEqual([u['vmid'] for u in users], [9001])
            self.assertEqual(usage['unreadable'], [])
            # A file something uses is refused, even when the request is crafted by hand.
            blocked = page.evaluate("""api('/media/delete', {method: 'POST', body: JSON.stringify({node: 'lab-a',
                volid: 'iso-library:iso/virtio-win-0.1.262.iso', confirmation: 'DELETE MEDIA iso-library:iso/virtio-win-0.1.262.iso'})}).then(() => 'deleted', e => e.message)""")
            self.assertIn('in use by windows-2025-template', blocked)
            wrong = page.evaluate("""api('/media/delete', {method: 'POST', body: JSON.stringify({node: 'lab-a',
                volid: 'iso-library:iso/virtio-win.iso', confirmation: 'yes'})}).then(() => 'deleted', e => e.message)""")
            self.assertNotEqual(wrong, 'deleted')
            container = page.evaluate("""api('/media/delete', {method: 'POST', body: JSON.stringify({node: 'lab-a',
                volid: 'iso-library:vztmpl/debian-12-standard.tar.zst', confirmation: 'DELETE MEDIA iso-library:vztmpl/debian-12-standard.tar.zst'})}).then(() => 'deleted', e => e.message)""")
            self.assertIn('installer ISO or a disk image', container)
            still = page.evaluate("api('/storage').then(s => s.images.map(i => i.volid))")
            self.assertIn('iso-library:iso/virtio-win-0.1.262.iso', still)
            browser.close()

    def test_every_row_opens_a_panel_and_duplicates_are_one_row(self):
        with sync_playwright() as playwright:
            browser, page = self.open(playwright)
            page.goto(f'{self.origin}/#/library/os')
            page.locator('#imageList .media-row').first.wait_for()
            rows = page.locator('#imageList .library-row')
            self.assertGreaterEqual(rows.count(), 4)
            for i in range(rows.count()):
                self.assertEqual(rows.nth(i).locator('.row-link').count(), 1)
                self.assertEqual(rows.nth(i).locator('.row-chevron').count(), 1)
            # Three VirtIO ISOs on the storage, one row with the version.
            virtio = page.locator('#imageList .library-row', has_text='VirtIO')
            self.assertEqual(virtio.count(), 1)
            self.assertIn('0.1.262', virtio.inner_text())
            self.assertIn('3 copies', virtio.inner_text())
            self.assertIn('Windows unattended setup', page.locator('#imageList').inner_text())
            self.assertIn('Sophos NDR seed', page.locator('#imageList').inner_text())
            # Keyboard: Tab reaches the row once, the focus ring shows, Enter opens the panel.
            page.locator('#addMediaBtn').focus()
            for _ in range(12):
                page.keyboard.press('Tab')
                if page.evaluate("document.activeElement.classList.contains('row-link') && document.activeElement.textContent.includes('VirtIO')"):
                    break
            self.assertTrue(page.evaluate("document.activeElement.classList.contains('row-link')"))
            ring = page.evaluate("getComputedStyle(document.activeElement.closest('.library-row')).outlineStyle")
            self.assertNotEqual(ring, 'none')
            page.keyboard.press('Enter')
            page.locator('#sheet').wait_for(state='visible')
            panel = page.locator('#sheet')
            page.wait_for_function("document.querySelector('#sheet').textContent.includes('Used by')")
            page.locator('#sheet [data-media-delete-ask]').wait_for()
            text = panel.inner_text()
            self.assertIn('second CD drive', text)
            self.assertIn('692 MB', text)
            self.assertIn('iso-library on lab-a', text)
            self.assertIn('windows-2025-template', text)
            self.assertIn('Other copies', text)
            # In use, so Delete is off and the reason is on the page.
            self.assertTrue(page.locator('#sheet [data-media-delete-ask]').is_disabled())
            self.assertIn('In use by windows-2025-template', page.locator('#sheet [data-delete-blocked]').inner_text())
            # A mouse click anywhere on another row opens that row's panel too.
            page.keyboard.press('Escape')
            page.locator('#imageList .library-row', has_text='unattended').click(position={'x': 600, 'y': 20})
            page.wait_for_function("document.querySelector('#sheetTitle')?.textContent.includes('unattended')")
            self.assertIn('Windows installs without asking questions', panel.inner_text())
            self.assertEqual(self.errors, [])
            browser.close()

    def test_an_unused_copy_is_deleted_after_a_confirm_step(self):
        with sync_playwright() as playwright:
            browser, page = self.open(playwright)
            page.goto(f'{self.origin}/#/library/os')
            page.locator('#imageList .library-row', has_text='VirtIO').locator('.row-link').click()
            page.locator('#sheet [data-media-delete-open]').first.wait_for()
            self.assertEqual(page.locator('#sheet .copy-row').count(), 2)
            page.locator('#sheet .copy-row', has_text='virtio-win.iso').locator('[data-media-delete-open]').click()
            confirm = page.locator('#sheet .confirm-box')
            confirm.wait_for()
            self.assertIn('Delete virtio-win.iso?', confirm.inner_text())
            self.assertIn('can’t be undone', confirm.inner_text())
            # Nothing happens until the second click; Keep it goes back.
            page.locator('#sheet [data-media-delete-cancel]').click()
            self.assertEqual(page.locator('#sheet .confirm-box').count(), 0)
            self.assertTrue(page.evaluate("api('/storage').then(s => s.images.some(i => i.volid === 'iso-library:iso/virtio-win.iso'))"))
            # The panel is now that copy's own; deleting from here asks again.
            self.assertIn('virtio-win.iso', page.locator('#sheet').inner_text())
            page.locator('#sheet [data-media-delete-ask]').click()
            page.locator('#sheet .confirm-box [data-media-delete]').click()
            page.locator('#sheet').wait_for(state='hidden')
            page.wait_for_function("api('/storage').then(s => !s.images.some(i => i.volid === 'iso-library:iso/virtio-win.iso'))")
            page.wait_for_function("document.querySelector('#imageList').textContent.includes('2 copies')")
            self.assertTrue(page.evaluate("api('/storage').then(s => s.images.some(i => i.volid === 'iso-library:iso/virtio-win-0.1.262.iso'))"))
            browser.close()

    def test_software_has_real_rows_licences_moved_and_installers_are_added_by_the_user(self):
        folder = shots()
        with sync_playwright() as playwright:
            browser, page = self.open(playwright, route_sophos=True)
            page.goto(f'{self.origin}/#/library/software')
            page.locator('#librarySophos .library-row').first.wait_for()
            software = page.locator('#softwareCatalog').inner_text()
            for gone in ('Licensed products', 'Tenant ID', 'Install protection from a VM', 'Security-test agent', 'Custom endpoint software', 'Custom browser'):
                self.assertNotIn(gone, software)
            self.assertEqual(page.locator('[data-installer-row]').count(), 0)
            # From Sophos and Built in: rows that open a panel.
            self.assertEqual(page.locator('#librarySophos .library-row .row-link').count(), 3)
            page.locator('#librarySophos .row-link', has_text='Windows server').click()
            page.wait_for_function("document.querySelector('#sheetTitle')?.textContent === 'Windows server'")
            self.assertIn('MTR', page.locator('#sheet .chips').inner_text())
            self.assertEqual(page.locator('#sheet #softwareTarget').count(), 1)
            page.locator('#softwareTarget').select_option(index=1)
            page.locator('#softwareTargetForm button').click()
            page.wait_for_function("location.hash.startsWith('#/lab/vm/') && location.hash.endsWith('/protection')")
            page.goto(f'{self.origin}/#/library/software')
            page.locator('#chromeCatalog .row-link').click()
            page.wait_for_function("document.querySelector('#sheetTitle')?.textContent === 'Google Chrome'")
            self.assertIn('Install on a machine', page.locator('#sheet').inner_text())
            self.assertEqual(page.locator('#softwareTarget').count(), 1)
            page.keyboard.press('Escape')
            self.assertEqual(page.locator('#chromeCatalog #softwareTarget').count(), 0)
            # Your own: an empty state with one button, not three placeholders.
            empty = page.locator('#installerList .lib-empty')
            empty.wait_for()
            self.assertEqual(page.locator('[data-add-installer]:visible').count(), 1)
            page.locator('#installerList [data-add-installer]').click()
            page.locator('#installerName').wait_for()
            page.locator('[data-installer-source="url"]').click()
            page.fill('#installerName', 'Wireshark 4.4')
            page.select_option('#installerOs', 'windows')
            page.fill('#installerAddUrl', 'https://downloads.example.org/Wireshark-4.4.2-x64.exe')
            page.fill('#installerAddSha', 'a' * 64)
            page.select_option('#installerAddUseAs', 'browser')
            page.fill('#installerAddPassword', self.password)
            page.locator('#installerAddSubmit').click()
            row = page.locator('#installerList [data-installer-item]')
            row.wait_for()
            self.assertEqual(row.get_attribute('data-use-as'), 'browser')
            self.assertEqual(page.locator('#installerList .lib-empty').count(), 0)
            # The role it was given is the one guest jobs read.
            status = page.evaluate("api('/settings/installers')")
            browser_slot = [i for i in status['installers'] if i['kind'] == 'browser'][0]
            self.assertTrue(browser_slot['configured'])
            row.locator('.row-link').click()
            page.locator('#installerUseForm').wait_for()
            self.assertIn('Wireshark 4.4', page.locator('#sheet').inner_text())
            self.assertIn('a' * 64, page.locator('#sheet').inner_text())
            page.screenshot(path=str(folder / '091-installer-panel.png'))
            # Remove asks first, then forgets the item and frees the role.
            page.locator('#sheet [data-installer-item-remove-ask]').click()
            self.assertTrue(page.evaluate("api('/settings/installers').then(s => s.items.length === 1)"))
            page.locator('#sheet [data-installer-item-remove]').click()
            page.locator('#installerList .lib-empty').wait_for()
            status = page.evaluate("api('/settings/installers')")
            self.assertEqual(status['items'], [])
            self.assertFalse([i for i in status['installers'] if i['kind'] == 'browser'][0]['configured'])
            self.assertEqual(self.errors, [])
            browser.close()

    def test_add_installer_uploads_a_file_by_default_and_the_checksum_is_optional_for_an_address(self):
        import tempfile
        from pathlib import Path
        out = shots()
        with sync_playwright() as playwright:
            browser, page = self.open(playwright)
            page.goto(f'{self.origin}/#/library/software')
            page.locator('#installerList [data-add-installer]').click()
            page.locator('#installerName').wait_for()
            # Upload is the default: a drop zone, no address, no checksum, no Use as.
            self.assertEqual(page.locator('[data-installer-source="upload"]').get_attribute('aria-pressed'), 'true')
            self.assertTrue(page.locator('#installerDrop').is_visible())
            for hidden in ('#installerAddUrl', '#installerAddSha', '#installerAddUseAs'):
                self.assertFalse(page.locator(hidden).is_visible(), hidden)
            sheet = page.locator('#sheet').inner_text()
            self.assertNotIn('Have the file', sheet)
            self.assertNotIn('LabOps keeps the web address', sheet)
            self.assertEqual(page.locator('#installerFile').get_attribute('accept'), '.msi,.exe,.ps1,.deb,.rpm,.sh')
            # A file of the wrong type is refused in the form.
            folder = Path(tempfile.mkdtemp(prefix='installer-ui-'))
            (folder / 'notes.txt').write_text('hello')
            page.set_input_files('#installerFile', str(folder / 'notes.txt'))
            self.assertIn('.msi, .exe', page.locator('#installerAddError').inner_text())
            data = b'MZ synthetic installer ' * 40000
            (folder / 'Wireshark_4.4.2-x64.exe').write_bytes(data)
            page.set_input_files('#installerFile', str(folder / 'Wireshark_4.4.2-x64.exe'))
            # The name and the system come from the file name.
            self.assertEqual(page.input_value('#installerName'), 'Wireshark 4.4.2-x64')
            self.assertEqual(page.input_value('#installerOs'), 'windows')
            self.assertIn('Wireshark_4.4.2-x64.exe', page.locator('#installerDropCopy').inner_text())
            page.fill('#installerAddPassword', self.password)
            page.wait_for_timeout(500)
            page.screenshot(path=str(out / '121-installer-upload-light.png'))
            page.locator('#installerAddSubmit').click()
            row = page.locator('#installerList [data-installer-item]')
            row.wait_for()
            self.assertIn('Uploaded', row.inner_text())
            self.assertIn('Wireshark_4.4.2-x64.exe', row.inner_text())
            item = page.evaluate("api('/settings/installers').then(s => s.items[0])")
            import hashlib
            self.assertEqual((item['sha256'], item['verified'], item['upload']['size']), (hashlib.sha256(data).hexdigest(), True, len(data)))
            row.locator('.row-link').click()
            page.locator('#sheet .facts').wait_for()
            panel = page.locator('#sheet').inner_text()
            self.assertIn('Wireshark_4.4.2-x64.exe', panel)
            self.assertIn(item['sha256'], panel)
            self.assertNotIn('Web address', panel)
            self.assertEqual(page.locator('#installerUseForm').count(), 0)       # an upload can't replace LabOps' own installer
            page.wait_for_timeout(500)
            page.screenshot(path=str(out / '121-installer-uploaded-panel-light.png'))
            page.keyboard.press('Escape')
            # From a web address: the checksum is optional, and the form says what that means.
            page.locator('#addInstallerBtn').click()
            page.locator('[data-installer-source="url"]').click()
            self.assertTrue(page.locator('#installerAddUrl').is_visible())
            self.assertTrue(page.locator('#installerAddUseAs').is_visible())
            self.assertIn('optional', page.locator('#installerSrcUrl').inner_text())
            self.assertIn('isn’t verified', page.locator('#installerShaNote').inner_text())
            page.fill('#installerAddUrl', 'https://downloads.example.org/tool-1.0.msi')
            self.assertEqual(page.input_value('#installerName'), 'tool-1.0')
            page.fill('#installerAddPassword', self.password)
            page.wait_for_timeout(500)
            page.screenshot(path=str(out / '121-installer-url-light.png'))
            page.locator('#installerAddSubmit').click()
            page.locator('#installerList [data-installer-item]:has-text("tool-1.0")').wait_for()
            self.assertIn('Not verified', page.locator('#installerList [data-installer-item]:has-text("tool-1.0")').inner_text())
            self.assertEqual(self.errors, [])
            browser.close()
        # The same two modes in the dark theme, for the screenshots.
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(headless=True)
            page = browser.new_page(viewport={'width': 1440, 'height': 1000}, color_scheme='dark')
            page.goto(self.origin)
            page.locator('#username').fill(self.username)
            page.locator('#password').fill(self.password)
            page.locator('#loginButton').click()
            page.locator('#loginButton').wait_for(state='hidden')
            page.goto(f'{self.origin}/#/library/software')
            page.locator('#addInstallerBtn').click()
            page.locator('#installerName').wait_for()
            page.set_input_files('#installerFile', str(folder / 'Wireshark_4.4.2-x64.exe'))
            page.fill('#installerAddPassword', self.password)
            page.wait_for_timeout(500)
            page.screenshot(path=str(out / '121-installer-upload-dark.png'))
            page.locator('[data-installer-source="url"]').click()
            page.fill('#installerAddUrl', 'https://downloads.example.org/Wireshark-4.4.2-x64.exe')
            page.wait_for_timeout(300)
            page.screenshot(path=str(out / '121-installer-url-dark.png'))
            browser.close()

    def test_installer_form_checks_what_it_is_given(self):
        with sync_playwright() as playwright:
            browser, page = self.open(playwright)
            call = """body => api('/settings/installer-items', {method: 'POST', body: JSON.stringify(body)}).then(() => 'ok', e => e.message)"""
            good = {'name': 'Tool', 'os': 'any', 'artifactUrl': 'https://downloads.example.org/tool.msi', 'sha256': 'b' * 64, 'useAs': '', 'password': self.password}
            self.assertNotEqual(page.evaluate(call, {**good, 'artifactUrl': 'http://downloads.example.org/tool.msi'}), 'ok')
            self.assertNotEqual(page.evaluate(call, {**good, 'sha256': 'xyz'}), 'ok')
            self.assertNotEqual(page.evaluate(call, {**good, 'password': 'not-the-password'}), 'ok')
            self.assertNotEqual(page.evaluate(call, {**good, 'useAs': 'agent'}), 'ok')  # an agent needs its server address
            self.assertEqual(page.evaluate(call, good), 'ok')
            self.assertEqual(page.evaluate("api('/settings/installers').then(s => s.items.length)"), 1)
            browser.close()

    def test_an_installer_saved_the_old_way_shows_up_as_a_row_and_stays_in_sync(self):
        with sync_playwright() as playwright:
            browser, page = self.open(playwright)
            page.evaluate("""password => api('/settings/installers/browser', {method: 'PUT', body: JSON.stringify({
                artifactUrl: 'https://downloads.example.org/browser.msi', sha256: 'c'.repeat(64), password})})""", self.password)
            items = page.evaluate("api('/settings/installers').then(s => s.items)")
            self.assertEqual([(i['name'], i['useAs']) for i in items], [('Browser installer', 'browser')])
            page.goto(f'{self.origin}/#/library/software')
            page.reload()
            page.locator('#installerList [data-installer-item][data-use-as="browser"]').wait_for()
            # A role has one installer. Giving it to a second is refused until the first lets go.
            add = """([password, useAs]) => api('/settings/installer-items', {method: 'POST', body: JSON.stringify({name: 'Edge', os: 'windows',
                artifactUrl: 'https://downloads.example.org/edge.msi', sha256: 'd'.repeat(64), useAs, password})}).then(s => s.items.map(i => [i.name, i.useAs]), e => e.message)"""
            self.assertIn('already used as the browser installer', page.evaluate(add, [self.password, 'browser']))
            first = items[0]['id']
            page.evaluate("""([id, password]) => api('/settings/installer-items/' + id, {method: 'PUT', body: JSON.stringify({useAs: '', password})})""", [first, self.password])
            slot = page.evaluate("api('/settings/installers').then(s => s.installers.find(i => i.kind === 'browser'))")
            self.assertFalse(slot['configured'])
            added = page.evaluate(add, [self.password, 'browser'])
            self.assertEqual(sorted(added), [['Browser installer', ''], ['Edge', 'browser']])
            slot = page.evaluate("api('/settings/installers').then(s => s.installers.find(i => i.kind === 'browser'))")
            self.assertTrue(slot['configured'])
            browser.close()

    def test_any_installer_runs_from_its_panel_in_preview(self):
        """No role needed: choose a machine and a type, confirm, and follow the result. The preview simulates the guest."""
        with sync_playwright() as playwright:
            browser, page = self.open(playwright)
            add = """([name, file, sha, args, password]) => api('/settings/installer-items', {method: 'POST', body: JSON.stringify({name, os: 'windows', useAs: '',
                artifactUrl: 'https://downloads.example.org/' + file, sha256: sha, ...(args ? {args} : {}), password})})"""
            for entry in (['Plain', 'plain-setup.exe', 'a' * 64, ''], ['Corrupt', 'corrupt.msi', 'dd' + 'b' * 62, ''],
                          ['Restarts', 'restarts.msi', 'ee' + 'b' * 62, ''], ['Fails', 'fails.exe', 'ff' + 'c' * 62, '/quiet'], ['Mystery', 'download', 'a3' * 32, '']):
                page.evaluate(add, [*entry, self.password])
            def open_panel(name):
                page.goto(f'{self.origin}/#/library/software')
                page.reload()
                page.locator('#installerList .row-link', has_text=name).first.click()
                page.locator('#installRunForm').wait_for()
            def run(name, kind=None, args=None, wait='.install-status .pill'):
                open_panel(name)
                page.select_option('#installMachine', index=1)
                if kind:
                    page.select_option('#installKind', kind)
                if args is not None:
                    page.fill('#installArgs', args)
                page.locator('#installRunForm button.btn-primary').click()
                page.locator('[data-install-go]').wait_for()
                page.locator('[data-install-go]').click()
                page.locator(wait).wait_for(timeout=10000)
                return page.locator('#installStatus').inner_text()
            # The panel never calls an installer "unused"; a role is optional and says so.
            open_panel('Plain')
            panel = page.locator('#sheet').inner_text()
            self.assertIn('Ready to install', panel)
            self.assertIn('you don’t need a role', panel)
            self.assertIn('Use as (optional)', panel)
            self.assertEqual(page.locator('#installKind').input_value(), 'exe')
            self.assertEqual(page.locator('#installArgs').input_value(), '/S')           # the sensible default for an .exe
            page.select_option('#installPreset', 'inno')
            self.assertEqual(page.locator('#installArgs').input_value(), '/VERYSILENT /SUPPRESSMSGBOXES /NORESTART /SP-')
            page.select_option('#installKind', 'msi')                                      # an .msi takes no arguments
            self.assertTrue(page.locator('#installArgsWrap').is_hidden())
            self.assertIn('/qn /norestart', page.locator('#installPlainHelp').inner_text())
            page.select_option('#installKind', 'ps1')
            self.assertEqual(page.locator('#installArgs').input_value(), '')
            self.assertEqual(page.locator('#installKind option').all_inner_texts().count('.deb · Debian or Ubuntu package'), 0)  # a Windows installer offers Windows types
            # Only a running machine can be chosen, and the confirm step names what will happen.
            self.assertGreaterEqual(page.locator('#installMachine option[disabled]').count(), 1)
            page.select_option('#installMachine', index=1)
            page.select_option('#installKind', 'exe')
            page.locator('#installRunForm button.btn-primary').click()
            confirm = page.locator('[aria-label="Confirm install"]').inner_text()
            self.assertIn('SHA-256', confirm)
            self.assertIn('3010', confirm)
            page.locator('[data-install-cancel]').click()
            self.assertEqual(page.locator('[data-install-go]').count(), 0)
            # success, restart needed, checksum, exit code, and the Activity wording for each
            self.assertIn('Installed', run('Plain', args='/S', wait='.install-status .pill.ok'))
            self.assertIn('exited with code 0', page.locator('#installStatus').inner_text())
            self.assertIn('restart', run('Restarts', wait='.install-status .pill.warn').lower())
            self.assertIn('Exit code 3010', page.locator('#installStatus').inner_text())
            self.assertIn('SHA-256 didn’t match', run('Corrupt', wait='.install-status .pill.bad'))
            self.assertEqual(page.locator('[data-install-retry]').count(), 1)
            page.locator('[data-install-retry]').click()
            self.assertEqual(page.locator('[data-install-go]').count(), 1)               # Try again asks once, then runs
            page.locator('[data-install-cancel]').click()
            self.assertIn('code 1603', run('Fails', wait='.install-status .pill.bad'))
            page.goto(f'{self.origin}/#/activity')
            page.locator('.activity-row, .task-row, article', has_text='Install Fails on').first.wait_for()
            text = page.locator('main').inner_text()
            for line in ('Installer exited with code 1603', 'Checksum didn’t match, nothing was run', 'Installed · restart needed'):
                self.assertIn(line, text)
            # A type is required when the web address doesn't say.
            open_panel('Mystery')
            self.assertEqual(page.locator('#installKind').input_value(), '')
            self.assertIn('doesn’t end in a known type', page.locator('#installRunForm').inner_text())
            browser.close()

    def test_licences_and_tenant_live_on_the_sophos_page(self):
        with sync_playwright() as playwright:
            browser, page = self.open(playwright, route_sophos=True)
            page.goto(f'{self.origin}/#/system/sophos')
            page.locator('.sophos-licensing .chip').first.wait_for()
            chips = page.locator('.sophos-licensing .chips .chip').all_inner_texts()
            self.assertEqual(chips, ['Intercept X Advanced with XDR', 'Sophos NDR'])
            self.assertIn('Checked', page.locator('.sophos-licensing').inner_text())
            self.assertEqual(page.locator('.sophos-licensing [data-sophos-installers-refresh]').count(), 1)
            page.locator('.sophos-licensing details summary').click()
            self.assertIn(TENANT, page.locator('.sophos-licensing details code').inner_text())
            browser.close()

    def test_template_and_sign_in_rows_open_panels(self):
        with sync_playwright() as playwright:
            browser, page = self.open(playwright)
            page.goto(f'{self.origin}/#/library/signins')
            page.locator('#newGuestProfile').click()
            page.fill('#profileLabel', 'Lab admin')
            page.fill('#profileUsername', 'labadmin')
            page.fill('#profilePassword', 'guest-secret-1234')
            page.locator('#saveGuestProfile').click()
            row = page.locator('#guestProfileList .library-row')
            row.wait_for()
            self.assertEqual(row.locator('.row-link').count(), 1)
            row.locator('.row-link').click()
            page.wait_for_function("document.querySelector('#sheetTitle')?.textContent === 'Lab admin'")
            text = page.locator('#sheet').inner_text()
            self.assertIn('never shown again', text)
            self.assertNotIn('guest-secret-1234', page.content())
            page.locator('#sheet [data-signin-remove-ask]').click()
            self.assertEqual(page.locator('#sheet .confirm-box').count(), 1)
            page.locator('#sheet [data-signin-remove-cancel]').click()
            self.assertEqual(page.locator('#sheet .confirm-box').count(), 0)
            page.goto(f'{self.origin}/#/library/templates')
            page.locator('#library-templates .library-row, [data-lib-pane="templates"] .library-row').first.wait_for()
            rows = page.locator('[data-lib-pane="templates"] .library-row')
            for i in range(rows.count()):
                self.assertEqual(rows.nth(i).locator('.row-link').count(), 1, rows.nth(i).inner_text())
            self.assertEqual(self.errors, [])
            browser.close()


if __name__ == '__main__':
    unittest.main()
