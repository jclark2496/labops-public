"""Activity: the owner clears finished items one at a time or all at once. Running and unresolved
items have no clear button and Clear all leaves them in place, and cleared items stay cleared."""
import tempfile
import unittest
from pathlib import Path

from playwright.sync_api import sync_playwright

from test_distribution import FakeProxmox, RealApiProcess, free_port
from test_setup_connect_browser import Frontend

PASSWORD = 'Synthetic-Wizard-Password-42'  # gitleaks:allow (synthetic test fixture)


class ActivityClearBrowserTests(unittest.TestCase):
    def setUp(self):
        self.fake = FakeProxmox()
        self.temp = tempfile.TemporaryDirectory(prefix='labops-activity-clear-')
        port = free_port()
        self.origin = f'http://127.0.0.1:{port}'
        self.api = RealApiProcess(self.fake, state_file=Path(self.temp.name) / 'state.json')
        self.api.create_browser_admin()
        self.api.browser_request('/onboarding', 'POST', {'wizardDone': True, 'checklistDismissed': True})
        self.frontend = Frontend(port, self.api.port)

    def tearDown(self):
        self.frontend.close()
        self.api.close()
        self.fake.close()
        self.temp.cleanup()

    def start_201(self, wait=True):
        status, result = self.api.request('/vms/201/actions', 'POST', {'action': 'start', 'confirmation': 'START 201'})
        self.assertEqual(status, 202)
        return self.api.wait_task(result['task']['id'])['id'] if wait else result['task']['id']

    def test_clear_one_and_clear_all_keep_running_items(self):
        finished = [self.start_201() for _ in range(3)]
        self.fake.server.state['hold_tasks'] = True
        running = self.start_201(wait=False)
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(headless=True)
            page = browser.new_page(viewport={'width': 1280, 'height': 900})
            errors = []
            page.on('pageerror', lambda error: errors.append(str(error)))
            page.goto(self.origin)
            page.locator('#username').fill('wizard-admin')
            page.locator('#password').fill(PASSWORD)
            page.locator('#loginButton').click()
            page.locator('.nav-link[data-view="activity"]').click()
            row = lambda task_id: page.locator(f'#taskList [data-task-id="{task_id}"]')
            row(running).wait_for()
            # Finished items have a clear button with a tooltip; the running one has none.
            self.assertEqual(page.locator('#taskList .activity-clear').count(), 3)
            self.assertEqual(row(running).locator('.activity-clear').count(), 0)
            clear = row(finished[0]).locator('.activity-clear')
            self.assertEqual(clear.get_attribute('data-tip'), 'Clear from Activity')
            self.assertIn('200', page.locator('#activityTools .help-trigger').get_attribute('data-tip'))
            row(finished[0]).hover()
            clear.click()
            row(finished[0]).wait_for(state='detached')
            self.assertIn('Cleared from Activity', page.locator('#notice').inner_text())
            # Clear all asks first, says what stays, and can be cancelled with Escape.
            page.locator('#activityClearAll').click()
            confirm = page.locator('#activityClearConfirm')
            confirm.wait_for()
            self.assertEqual(confirm.locator('#activityClearText').inner_text(),
                             'Clear 2 finished items? 1 still running or needing you will stay.')
            page.keyboard.press('Escape')
            confirm.wait_for(state='hidden')
            self.assertEqual(page.locator('#taskList .activity-clear').count(), 2)
            page.locator('#activityClearAll').click()
            confirm.locator('[data-activity-clear-all]').click()
            page.wait_for_function("document.querySelectorAll('#taskList [data-task-id]').length === 1")
            self.assertIn('Kept 1 still running or needing you', page.locator('#notice').inner_text())
            self.assertTrue(page.locator('#activityClearAll').is_disabled())
            # Cleared items do not come back on reload.
            page.reload()
            page.locator('.nav-link[data-view="activity"]').click()
            row(running).wait_for()
            self.assertEqual(page.locator('#taskList [data-task-id]').count(), 1)
            self.assertEqual(errors, [])
            browser.close()


if __name__ == '__main__':
    unittest.main()
